import { trainingPoints } from './training-content.mjs';

export const quickQuizTopics = Object.freeze({
  setup: { label: '耗材与切片设置', guidance: trainingPoints[0] },
  plate: { label: '打印平台检查', guidance: trainingPoints[1] },
  firstLayer: { label: '首层异常处理', guidance: trainingPoints[2] },
  hotParts: { label: '运动部件与高温安全', guidance: trainingPoints[3] },
});

export function quickQuizContext(progress = {}) {
  const latest = progress.latest ?? {};
  const topics = Object.keys(quickQuizTopics);
  const needsReview = topics.filter((id) => latest[id] === false);
  const repeated = topics.flatMap((topic) => {
    const evidence = progress.topicEvidence?.[topic];
    return evidence?.wrongRounds?.length >= 2 ? [{ topic, wrongRounds: evidence.wrongRounds.length,
      errors: evidence.errors, correctRun: evidence.correctRun }] : [];
  }).sort((a, b) => b.wrongRounds - a.wrongRounds || b.errors - a.errors);
  const recorded = progress.training;
  const training = recorded && Object.hasOwn(quickQuizTopics, recorded.topic) ? recorded : null;
  return {
    answered: progress.answered ?? 0,
    correct: progress.correct ?? 0,
    needsReview,
    recent: (progress.recent ?? []).slice(-6),
    repeated,
    training,
    lastTraining: progress.lastTraining ?? null,
  };
}

export function recordQuickQuizAnswer(previous, event, round) {
  const { topic, correct } = event;
  const evidence = previous.topicEvidence?.[topic] ?? { wrongRounds: [], errors: 0, correctRun: 0 };
  const correctRun = correct ? Math.min(evidence.correctRun + 1, 2) : 0;
  const topicProgress = correct ? { ...evidence, correctRun,
    ...(correctRun >= 2 && { wrongRounds: [], errors: 0 }) } : {
    correctRun, wrongRounds: [...new Set([...evidence.wrongRounds, round])].slice(-4), errors: evidence.errors + 1,
  };
  return {
    ...previous, latest: { ...previous.latest, [topic]: correct },
    answered: (previous.answered ?? 0) + 1, correct: (previous.correct ?? 0) + Number(correct),
    recent: [...(previous.recent ?? []), event].slice(-6),
    topicEvidence: { ...previous.topicEvidence, [topic]: topicProgress },
  };
}
