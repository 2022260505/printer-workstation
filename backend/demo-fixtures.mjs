const members = new Set(['owner', 'astronomy', 'newcomer', 'experienced', 'trainee', 'review']);
const visitors = new Set(['visitor-one', 'visitor-two']);

// This only feeds the demo renderer. Live identity is never derived from these selections.
export function fixtureScene({ selection, portraits }) {
  if (!Array.isArray(selection) || selection.length < 1 || selection.length > 2 ||
      new Set(selection).size !== selection.length || !Array.isArray(portraits) || portraits.length > 60) {
    throw new Error('无效的演示场景。');
  }
  if (selection.length === 1 && selection[0] === 'empty') return { state: 'empty', people: 0, members: [], elapsed: 0 };
  const roster = new Map(portraits.filter((member) => typeof member?.id === 'string' &&
    /^[a-z0-9-]{3,36}$/.test(member.id)).map((member) => [member.id, member]));
  if (!selection.every((id) => members.has(id) || visitors.has(id) ||
      (selection.length === 1 && roster.get(id)?.avatar))) throw new Error('无效的演示场景。');
  const matched = selection.filter((id) => !visitors.has(id) && roster.get(id)?.active === true);
  return { state: selection.length === 2 ? 'multiple' : matched.length ? 'single' : 'unknown',
    people: selection.length, members: matched, elapsed: 0 };
}
