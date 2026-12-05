import { parseModelJSON } from './risk-coach.mjs';
import { trainingDetails, trainingPoints } from './training-content.mjs';

export async function generateQuiz(chat) {
  const raw = await chat([
    { role: 'system', content: '根据给定培训要点生成恰好三道中文单选题。每题三个不同选项，只有一个正确答案。填写考查主题、正确做法理由和按选项顺序排列的 choiceReasons。错误项要说明做法具体遗漏什么、可能导致什么。只输出 JSON，格式 {"questions":[{"topic":"主题键","text":"题干","choices":["选项","选项","选项"],"correct":0,"explanation":"为什么正确","choiceReasons":["第一个选项原因","第二个选项原因","第三个选项原因"]}]}，下标从 0 开始。每段理由最多 180 字，只考所给内容，避免歧义。' },
    { role: 'user', content: JSON.stringify(Object.fromEntries(Object.keys(trainingDetails).map((topic, index) => [topic, trainingPoints[index]]))) },
  ], 1700, 30000);
  const { questions } = parseModelJSON(raw);
  if (!Array.isArray(questions) || questions.length !== 3 || questions.some((question) =>
    typeof question?.text !== 'string' || !question.text.trim() || question.text.length > 160 ||
    typeof question.explanation !== 'string' || !question.explanation.trim() || question.explanation.length > 200 ||
    !Array.isArray(question.choices) || question.choices.length !== 3 ||
    question.choices.some((choice) => typeof choice !== 'string' || !choice.trim() || choice.length > 120) ||
    new Set(question.choices.map((choice) => choice.trim())).size !== 3 ||
    !Number.isInteger(question.correct) || question.correct < 0 || question.correct > 2)) {
    throw new Error('模型生成的题目格式无效，请重新出题。');
  }
  if (new Set(questions.map(({ text }) => text.trim())).size !== 3) throw new Error('模型生成了重复题目，请重新出题。');
  return questions;
}
