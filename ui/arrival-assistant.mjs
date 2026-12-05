import { quickQuizTopics } from '../backend/quick-quiz-content.mjs';

export function arrivalGuidance(user, rating, context) {
  if (!user) return null;
  const risk = rating?.latest?.risk?.score ?? user.demoScores?.risk ??
    Number.parseInt(rating?.initialRisk || user.operatorProfile?.initialRisk, 10);
  const proficiency = rating?.latest?.proficiency?.score ?? user.demoScores?.proficiency ??
    Number.parseInt(rating?.initialProficiency || user.operatorProfile?.initialProficiency, 10);
  const manager = ['owner', 'admin'].includes(user.role);
  const latest = rating?.latest?.summary;
  const training = context?.training?.topic;
  if (!manager && Object.hasOwn(quickQuizTopics, training)) {
    return { hint: `已安排「${quickQuizTopics[training].label}」专项复训。`, quiz: training, retraining: true };
  }
  const recurring = context?.repeated?.[0];
  if (!manager && recurring && Object.hasOwn(quickQuizTopics, recurring.topic)) {
    const label = quickQuizTopics[recurring.topic].label;
    return { hint: recurring.correctRun ? `「${label}」上一题已答对，换个场景再确认一次。` :
      `「${label}」在 ${recurring.wrongRounds} 轮答题中出现过错误。${quickQuizTopics[recurring.topic].guidance}`, quiz: recurring.topic };
  }
  const review = context?.needsReview?.[0];
  if (!manager && review && Object.hasOwn(quickQuizTopics, review)) {
    return { hint: `建议先复习${quickQuizTopics[review].label}。`, quiz: review };
  }
  if (!manager && (risk >= 50 || user.id === 'review')) {
    return { hint: latest || '开始前先复核近期失败原因和打印机当前状态。', quiz: 'firstLayer' };
  }
  if (!manager && (!user.trained || (Number.isFinite(proficiency) && proficiency < 50))) {
    return { hint: `${latest ? latest + ' ' : ''}开始前核对耗材与切片设置、检查打印平台，并留意首层。`, quiz: 'setup' };
  }
  return { hint: latest || (manager ? '请留意现场成员和打印机状态。' : '开始前核对这次任务的耗材和设备状态，首层完成后再离开。') };
}
