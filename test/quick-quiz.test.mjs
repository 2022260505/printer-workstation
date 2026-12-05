import assert from 'node:assert/strict';
import test from 'node:test';
import { createQuickQuiz } from '../backend/quick-quiz.mjs';
import { quickQuizContext } from '../backend/quick-quiz-content.mjs';
import { createUserRisk } from '../backend/user-risk.mjs';
import { arrivalGuidance } from '../ui/arrival-assistant.mjs';

const question = (text, topic = 'setup') => ({ decision: 'followup', question: {
  topic, text, choices: ['先核对配置', '忽略差异', '直接尝试'], correct: 0, explanation: '应先核对切片与实际配置。',
  choiceReasons: ['确认配置一致后才适合启动。', '忽略差异会漏查旧的预设。', '直接尝试会错过启动前检查。'],
} });

test('each decision calls the model, retains mistakes as context and sends no answer key to the UI', async () => {
  const answers = [question('换耗材后要做什么？'), question('换喷嘴后应先做什么？'), { decision: 'pass' }, question('沿用别人切片时先做什么？')];
  const prompts = [];
  let progress = {};
  const actor = { key: 'live:member-1', isCurrent: () => true,
    profile: () => ({ progress, experience: { trained: false } }), save: (value) => { progress = value; } };
  const service = createQuickQuiz({ model: () => async (messages) => {
    prompts.push(JSON.parse(messages.at(-1).content));
    return JSON.stringify(answers.shift());
  } });
  const initial = await service.start(actor, 'one', 'setup');
  assert.equal(initial.source, 'model');
  assert.equal(initial.question.correct, undefined);
  assert.equal(initial.question.choiceReasons, undefined);
  assert.equal(initial.question.explanation, undefined);
  const retry = await service.submit(actor.key, 'one', initial.question.id, 1);
  assert.equal(retry.feedback.correct, false);
  assert.equal(retry.feedback.selected, '忽略差异');
  assert.equal(retry.feedback.expected, '先核对配置');
  assert.equal(retry.feedback.reason, '忽略差异会漏查旧的预设。');
  assert.match(retry.feedback.why, /配置不匹配/);
  assert.match(retry.feedback.checks[0], /确认机型/);
  assert.equal(retry.question.number, 2);
  assert.notEqual(retry.question.text, initial.question.text);
  assert.deepEqual(prompts[1].context.needsReview, ['setup']);
  assert.deepEqual(prompts[1].pending, ['setup']);
  await assert.rejects(service.submit(actor.key, 'one', initial.question.id, 0), /已经作答/);
  const result = await service.submit(actor.key, 'one', retry.question.id, 0);
  assert.equal(result.outcome, 'passed');
  assert.deepEqual(result.context.needsReview, []);
  assert.equal(result.context.answered, 2);
  const later = await service.start(actor, 'two', 'setup');
  assert.notEqual(later.question.text, retry.question.text);
  assert.ok(prompts[3].recentQuestions.includes(initial.question.text));
  assert.equal(prompts[3].context.recent[0].correct, false);
  assert.equal(prompts.length, 4);
});

test('review ends the round and invalid passes cannot clear an incorrect answer', async () => {
  let progress;
  const actor = { key: 'virtual:sample', isCurrent: () => true,
    profile: () => ({ progress }), save: (value) => { progress = value; } };
  const responses = [question('打印前换耗材怎么处理？'), { decision: 'pass' }, { decision: 'review' }];
  const service = createQuickQuiz({ model: () => async () => JSON.stringify(responses.shift()) });
  const first = await service.start(actor, 'demo', 'setup');
  const next = await service.submit(actor.key, 'demo', first.question.id, 2);
  assert.equal(next.source, 'offline');
  assert.equal(next.question.topic, 'setup');
  assert.equal(next.outcome, undefined);
  const wrong = next.question.choices.findIndex((choice) => choice.startsWith('只') || choice.startsWith('跳过'));
  const last = await service.submit(actor.key, 'demo', next.question.id, wrong);
  assert.equal(last.outcome, 'review');
  assert.match(last.feedback.reason, /任务名称|启动前/);
  assert.match(last.feedback.expected, /确认切片/);
  assert.deepEqual(quickQuizContext(progress).needsReview, ['setup']);
});

test('quiz evidence is part of the member context and sessions cannot save after switching identities', async () => {
  let saved = { version: 1, users: [], records: [] };
  const store = { read: () => structuredClone(saved), write: (next) => { saved = structuredClone(next); } };
  const risk = createUserRisk({ store });
  risk.bootstrap('training-admin', '123456');
  const { user } = await risk.request('login', { login: 'training-admin', pin: '123456' });
  const actor = risk.quickQuizActor(user.id);
  const service = createQuickQuiz({ model: () => undefined });
  const first = await service.start(actor, 'persisted', 'setup');
  assert.equal(first.source, 'offline');
  const wrong = first.question.choices.findIndex((choice) => choice.startsWith('跳过'));
  await service.submit(actor.key, 'persisted', first.question.id, wrong);
  assert.deepEqual(risk.assistantExperience().quickQuiz.needsReview, ['setup']);
  assert.equal(risk.view().user.trained, false);
  assert.equal(risk.view().quizResult, null);
  const reopened = createUserRisk({ store });
  await reopened.request('login', { login: 'training-admin', pin: '123456' });
  assert.deepEqual(reopened.view().quickQuiz.needsReview, ['setup']);
  await risk.request('logout');
  assert.throws(() => actor.save({}), /已变化/);
});

test('a model can assign targeted retraining for repeated mistakes across visits, and demonstrated improvement clears it', async () => {
  const responses = [question('第一次更换耗材'), { decision: 'review' },
    question('下一次复用切片'), { decision: 'retrain', topic: 'setup' },
    question('复训案例一'), question('复训案例二'), { decision: 'pass' }];
  const prompts = [];
  let progress;
  const actor = { key: 'live:learner', isCurrent: () => true, profile: () => ({ progress }), save: (value) => { progress = value; } };
  const model = () => async (messages) => {
    prompts.push(JSON.parse(messages.at(-1).content));
    return JSON.stringify(responses.shift());
  };
  const quiz = createQuickQuiz({ model });
  const first = await quiz.start(actor, 'visit-one', 'setup');
  const review = await quiz.submit(actor.key, 'visit-one', first.question.id, 1);
  assert.equal(review.outcome, 'review');
  assert.equal(prompts[1].retrainEligible, false);
  const next = await quiz.start(actor, 'visit-two', 'setup');
  const assignment = await quiz.submit(actor.key, 'visit-two', next.question.id, 1);
  assert.equal(assignment.outcome, 'retrain');
  assert.equal(prompts[3].retrainEligible, true);
  assert.equal(assignment.context.repeated[0].wrongRounds, 2);

  // Reopen the assistant with the persisted member's context.
  const restarted = createQuickQuiz({ model });
  const user = { role: 'operator', trained: true };
  assert.equal(arrivalGuidance(user, null, quickQuizContext(progress)).retraining, true);
  const practice = await restarted.start(actor, 'practice', 'firstLayer');
  assert.equal(prompts[4].focus, 'setup');
  const followup = await restarted.submit(actor.key, 'practice', practice.question.id, 0);
  assert.equal(prompts[5].canPass, false);
  assert.equal(followup.context.training.topic, 'setup');
  const completed = await restarted.submit(actor.key, 'practice', followup.question.id, 0);
  assert.equal(completed.outcome, 'passed');
  assert.equal(completed.context.training, null);
  assert.equal(completed.context.lastTraining.topic, 'setup');
  assert.deepEqual(completed.context.repeated, []);
  assert.equal(arrivalGuidance(user, null, completed.context).quiz, undefined);
});

test('a model cannot assign retraining after just one wrong answer', async () => {
  const responses = [question('本轮耗材检查'), { decision: 'retrain', topic: 'setup' }];
  let progress;
  const actor = { key: 'live:learner', isCurrent: () => true, profile: () => ({ progress }), save: (value) => { progress = value; } };
  const quiz = createQuickQuiz({ model: () => async () => JSON.stringify(responses.shift()) });
  const first = await quiz.start(actor, 'first', 'setup');
  const second = await quiz.submit(actor.key, 'first', first.question.id, 2);
  assert.equal(second.context.training, null);
  assert.equal(second.source, 'offline');
  assert.equal(second.question.topic, 'setup');
});
