export const memberScoreRanges = ['0-24', '25-49', '50-74', '75-100'];
export const memberNoteLimit = 240;

export function memberProfile(input, previous) {
  const note = input?.operatorNote === undefined ? previous?.note ?? '' : input.operatorNote;
  const risk = input?.initialRisk === undefined ? previous?.initialRisk ?? '' : input.initialRisk;
  const proficiency = input?.initialProficiency === undefined ? previous?.initialProficiency ?? '' : input.initialProficiency;
  if (typeof note !== 'string' || note.trim().length > memberNoteLimit ||
      ![risk, proficiency].every((range) => range === '' || memberScoreRanges.includes(range))) {
    throw new Error(`请选择有效的初始区间，并将操作备注控制在 ${memberNoteLimit} 字以内。`);
  }
  return { note: note.trim(), initialRisk: risk, initialProficiency: proficiency };
}
