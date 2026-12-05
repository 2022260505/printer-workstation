import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const READ_JOB = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$windows = @(Get-Process -Name bambu-studio -ErrorAction SilentlyContinue | Where-Object MainWindowHandle)
if ($windows.Count -ne 1) {
  $reason = if ($windows.Count -eq 0) { 'studio_closed' } else { 'studio_multiple_windows' }
  @{ reason = $reason } | ConvertTo-Json -Compress
  return
}

$root = [System.Windows.Automation.AutomationElement]::FromHandle($windows[0].MainWindowHandle)
$scope = [System.Windows.Automation.TreeScope]::Descendants
$nameProperty = [System.Windows.Automation.AutomationElement]::NameProperty
$conditions = [System.Windows.Automation.Condition[]] @(
  'Printing Progress', '打印进度', '列印進度' | ForEach-Object {
    [System.Windows.Automation.PropertyCondition]::new($nameProperty, $_)
  }
)
$heading = $root.FindFirst($scope, [System.Windows.Automation.OrCondition]::new($conditions))
if (!$heading -or $heading.Current.IsOffscreen) {
  @{ reason = 'studio_page_unavailable' } | ConvertTo-Json -Compress
  return
}

# Studio places the heading in a child panel of the printing task panel.
$walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
$panel = $walker.GetParent($walker.GetParent($heading))
$isStatic = [System.Windows.Automation.PropertyCondition]::new(
  [System.Windows.Automation.AutomationElement]::ClassNameProperty, 'Static'
)
$elements = $panel.FindAll($scope, $isStatic)
$labels = @(for ($i = 0; $i -lt [Math]::Min($elements.Count, 48); $i++) {
  $current = $elements.Item($i).Current
  if (!$current.IsOffscreen -and $current.Name) { $current.Name.Trim() }
})
# Studio enables Printer Parts when its device monitor is connected.
$parts = [System.Windows.Automation.Condition[]] @(
  'Printer Parts', '打印机零件', '印表機零件' | ForEach-Object {
    [System.Windows.Automation.PropertyCondition]::new($nameProperty, $_)
  }
)
$statusPanel = $walker.GetParent($panel)
$partsButton = $statusPanel.FindFirst($scope, [System.Windows.Automation.OrCondition]::new($parts))
$deviceConnected = [bool]($partsButton -and !$partsButton.Current.IsOffscreen -and $partsButton.Current.IsEnabled)
@{ labels = $labels; deviceConnected = $deviceConnected } | ConvertTo-Json -Compress
`;

const encodedReadJob = Buffer.from(READ_JOB, 'utf16le').toString('base64');
const headingPattern = /^(Printing Progress|打印进度|列印進度)$/i;
const noJob = /^(?:N\/A|--?|—|无任务|無任務|没有任务|沒有任務|No task)$/i;
const layerPattern = /^(?:Layer|层数?|層數?)\s*[:：]?\s*(\d+)\s*\/\s*(\d+)$/i;
const durationPattern = /^[-−]\s*(?=\d)(?:(\d+)\s*(?:d|天)\s*)?(?:(\d+)\s*(?:h|小时|小時)\s*)?(?:(\d+)\s*(?:min|m|分钟|分鐘|分)\s*)?(?:(\d+)\s*(?:s|秒))?$/i;
const statusPatterns = [
  [/^(Printing|打印中|列印中|Almost complete|即将完成|即將完成)$/i, 'busy', 'printing'],
  [/^(Paused|Printing paused|暂停|暫停|已暂停|已暫停)$/i, 'busy', 'paused'],
  [/^(Preparing|Downloading|Slicing|准备中|準備中|下载中|下載中|正在切片)$/i, 'busy', 'preparing'],
  [/^(?:Print(?:ing)? )?(Finished|Completed|完成|已完成)$/i, 'idle', 'completed'],
  [/^(?:Print(?:ing)? )?(Failed|失败|失敗|打印失败|列印失敗)$/i, 'unknown', 'failed'],
  [/^(?:Print(?:ing)? )?(Canceled|Cancelled|已取消)$/i, 'idle', 'cancelled'],
  [/^(Idle|Standby|空闲|空閒)$/i, 'idle', null],
];

function unavailable(reason) {
  return {
    source: 'bambu-studio', connection: 'offline', reason, state: 'unknown',
    rawState: null, currentJob: null, temperatures: null, observedAt: null, expiresAt: null,
  };
}

export function parseStudioJob(labels, { deviceConnected = false } = {}) {
  if (!Array.isArray(labels)) return unavailable('studio_read_failed');
  const text = labels.filter((label) => typeof label === 'string')
    .map((label) => label.replaceAll('\0', '').trim()).filter(Boolean);
  const heading = text.findIndex((label) => headingPattern.test(label));
  if (heading === -1) return unavailable('studio_page_unavailable');
  const [title, ...details] = text.slice(heading + 1);
  const rawState = details.find((label) => statusPatterns.some(([pattern]) => pattern.test(label))) ?? null;
  const [, state = 'unknown', status = null] = statusPatterns.find(([pattern]) => pattern.test(rawState ?? '')) ?? [];
  const layer = details.find((label) => layerPattern.test(label))?.match(layerPattern);
  const remaining = details.find((label) => durationPattern.test(label))?.match(durationPattern);
  const progressIndex = details.findIndex((label) => /^[%％]$/.test(label));
  const progressText = details.find((label) => /^\d{1,3}\s*[%％]$/.test(label))?.replace(/[%％]$/, '').trim()
    ?? details[progressIndex - 1];
  const progress = /^\d{1,3}$/.test(progressText ?? '') && Number(progressText) <= 100 ? Number(progressText) : null;
  const name = title && !noJob.test(title) ? title.slice(0, 500) : null;
  const noTaskReported = !name && !rawState && progress === null && !layer && !remaining;
  const observedAt = new Date().toISOString();

  return {
    source: 'bambu-studio', connection: 'online',
    reason: noTaskReported ? (deviceConnected ? 'studio_connected_no_task' : 'studio_no_task_data') : null,
    state, rawState,
    observedAt, expiresAt: null, temperatures: null,
    currentJob: name || status ? {
      id: null, name, status: status ?? 'unknown', progress,
      layer: layer ? Number(layer[1]) : null,
      totalLayers: layer ? Number(layer[2]) : null,
      remainingSeconds: remaining
        ? Number(remaining[1] ?? 0) * 86400 + Number(remaining[2] ?? 0) * 3600 +
          Number(remaining[3] ?? 0) * 60 + Number(remaining[4] ?? 0)
        : null,
    } : null,
  };
}

export function createStudioMonitor() {
  const controller = new AbortController();
  let pending;

  async function read() {
    if (process.platform !== 'win32') return unavailable('studio_unsupported_platform');
    const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    try {
      const { stdout } = await execFileAsync(powershell,
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedReadJob], {
          windowsHide: true, signal: controller.signal, timeout: 2500, maxBuffer: 16_384,
        });
      const result = JSON.parse(stdout);
      return result.reason ? unavailable(result.reason) : parseStudioJob(result.labels, result);
    } catch {
      return unavailable('studio_read_failed');
    }
  }

  return {
    getStatus() {
      pending ??= read().finally(() => { pending = undefined; });
      return pending;
    },
    close() {
      controller.abort();
    },
  };
}
