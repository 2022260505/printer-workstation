import { readFileSync } from 'node:fs';
import { connect } from 'mqtt';

const STATUS_TTL_MS = 30_000;
const STATES = new Map([
  ['IDLE', ['idle', null]],
  ['PREPARE', ['busy', 'preparing']],
  ['SLICING', ['busy', 'preparing']],
  ['RUNNING', ['busy', 'printing']],
  ['PAUSE', ['busy', 'paused']],
  ['FINISH', ['idle', 'completed']],
  ['FAILED', ['unknown', 'failed']],
  ['CANCELLED', ['idle', 'cancelled']],
]);
const ACTIVE = new Set(['PREPARE', 'SLICING', 'RUNNING', 'PAUSE']);
const TERMINAL = new Set(['FINISH', 'FAILED', 'CANCELLED']);
const text = (value) => typeof value === 'string' ? value.trim() || null : null;
const number = (value, min = 0, max = Infinity) =>
  Number.isFinite(value) && value >= min && value <= max ? value : null;
const jobId = (report) => {
  const id = text(report.subtask_id);
  return id && id !== '0' ? id : null;
};

export function mergePrintReport(previous, update) {
  const previousId = jobId(previous);
  const nextId = jobId(update);
  const changedJob = previousId && nextId && previousId !== nextId;
  const restarted = ACTIVE.has(update.gcode_state) &&
    (previous.gcode_state === 'IDLE' || TERMINAL.has(previous.gcode_state));
  if (changedJob || restarted) {
    const { subtask_id, subtask_name, gcode_file, mc_percent, layer_num, total_layer_num,
      mc_remaining_time, gcode_state, print_error, ...deviceFields } = previous;
    return { ...deviceFields, ...update };
  }
  return { ...previous, ...update };
}

const word = (value) => Number.isInteger(value) && value >= -2147483648 && value <= 4294967295
  ? (value >>> 0).toString(16).toUpperCase().padStart(8, '0') : null;

export function reportedFaults(report) {
  const alerts = Array.isArray(report.hms) ? report.hms.slice(0, 32).flatMap((entry) => {
    const attr = word(entry?.attr);
    const code = word(entry?.code);
    return attr && code && code !== '00000000' ? [`HMS_${(attr + code).match(/.{4}/g).join('_')}`] : [];
  }) : [];
  const printError = report.gcode_state === 'FAILED' ? word(report.print_error) : null;
  if (printError && printError !== '00000000') alerts.push(`PRINT_${printError}`);
  return [...new Set(alerts)].sort();
}

export function normalizePrintReport(report, observedAt) {
  const rawState = text(report.gcode_state);
  const [state, jobState] = STATES.get(rawState) ?? ['unknown', null];
  const remainingMinutes = number(report.mc_remaining_time);
  return {
    state,
    rawState,
    faults: reportedFaults(report),
    observedAt: new Date(observedAt).toISOString(),
    expiresAt: new Date(observedAt + STATUS_TTL_MS).toISOString(),
    temperatures: Object.fromEntries(['nozzle', 'bed', 'chamber'].map((name) => [name, {
      currentCelsius: number(report[`${name}_temper`]),
      targetCelsius: number(report[`${name}_target_temper`]),
    }])),
    currentJob: jobState && {
      id: jobId(report),
      name: text(report.subtask_name) ?? text(report.gcode_file),
      status: jobState,
      progress: number(report.mc_percent, 0, 100),
      layer: number(report.layer_num),
      totalLayers: number(report.total_layer_num),
      remainingSeconds: remainingMinutes === null ? null : remainingMinutes * 60,
    },
  };
}

export function createPrinterMonitor(env = process.env) {
  const host = env.BAMBU_HOST?.trim();
  const serial = env.BAMBU_SERIAL?.trim();
  const password = env.BAMBU_ACCESS_CODE?.trim();
  const configured = Boolean(host && serial && password);
  let connection = configured ? 'connecting' : 'unconfigured';
  let reason = configured ? 'awaiting_report' : 'missing_config';
  let report = {};
  let observedAt = null;
  let client;
  let requestTimer;

  function disconnect(nextReason) {
    clearInterval(requestTimer);
    connection = 'offline';
    reason = nextReason;
    report = {};
    observedAt = null;
  }

  if (configured && /^[A-Za-z0-9]+$/.test(serial)) {
    try {
      const ca = env.BAMBU_MQTT_CA_FILE ? readFileSync(env.BAMBU_MQTT_CA_FILE) : undefined;
      client = connect({
        protocol: 'mqtts', host, port: 8883, username: 'bblp', password, ca,
        rejectUnauthorized: Boolean(ca), reconnectPeriod: 3000, connectTimeout: 8000,
        resubscribe: false, queueQoSZero: false,
      });
    } catch {
      disconnect('connection_error');
    }
  } else if (configured) {
    disconnect('invalid_config');
  }

  const reportTopic = `device/${serial}/report`;
  const requestStatus = () => client.publish(`device/${serial}/request`, JSON.stringify({
    pushing: { sequence_id: '0', command: 'pushall' },
  }));
  client?.on('connect', () => {
    connection = 'connecting';
    reason = 'awaiting_report';
    client.subscribe(reportTopic, (error, grants) => {
      if (!client.connected) return;
      if (error || !grants?.some(({ qos }) => qos < 128)) {
        disconnect('subscription_failed');
        return;
      }
      requestStatus();
      clearInterval(requestTimer);
      requestTimer = setInterval(() => {
        if (observedAt === null || Date.now() - observedAt >= STATUS_TTL_MS) requestStatus();
      }, 10_000);
    });
  });
  client?.on('message', (topic, payload, packet) => {
    if (topic !== reportTopic || packet.retain) return;
    let update;
    try {
      update = JSON.parse(payload.toString())?.print;
    } catch {
      return;
    }
    if (update?.command !== 'push_status') return;
    const now = Date.now();
    if (observedAt !== null && now - observedAt >= STATUS_TTL_MS) report = {};
    report = mergePrintReport(report, update);
    if (!text(report.gcode_state)) return;
    observedAt = now;
    connection = 'online';
    reason = null;
  });
  client?.on('error', () => disconnect('connection_error'));
  client?.on('close', () => disconnect(reason === 'connection_error' ? reason : 'disconnected'));

  return {
    getStatus() {
      const stale = observedAt !== null && Date.now() - observedAt >= STATUS_TTL_MS;
      const snapshot = normalizePrintReport(report, observedAt ?? 0);
      return {
        source: 'h2d-mqtt', connection: stale ? 'stale' : connection,
        reason: stale ? 'report_expired' : reason,
        ...snapshot,
        state: stale ? 'unknown' : snapshot.state,
        currentJob: stale ? null : snapshot.currentJob,
        faults: stale || observedAt === null || connection !== 'online' ? null : snapshot.faults,
        temperatures: stale || observedAt === null ? null : snapshot.temperatures,
        observedAt: observedAt === null ? null : snapshot.observedAt,
        expiresAt: observedAt === null ? null : snapshot.expiresAt,
      };
    },
    close() {
      clearInterval(requestTimer);
      client?.end(true);
    },
  };
}
