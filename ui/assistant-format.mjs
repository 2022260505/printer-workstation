function inline(line, target) {
  for (const token of line.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g)) {
    if (token.startsWith('**') && token.endsWith('**')) {
      const bold = document.createElement('strong');
      bold.textContent = token.slice(2, -2);
      target.append(bold);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      const code = document.createElement('code');
      code.textContent = token.slice(1, -1);
      target.append(code);
    } else target.append(token);
  }
}

export function renderAssistantText(content) {
  const body = document.createElement('div');
  body.className = 'assistant-answer';
  let list;
  let paragraph;
  let code;
  for (const line of content.split(/\r?\n/)) {
    if (/^```/.test(line)) {
      if (code) code = null;
      else {
        code = document.createElement('pre');
        body.append(code);
      }
      list = paragraph = undefined;
      continue;
    }
    if (code) { code.append(line + '\n'); continue; }
    if (!line.trim()) { list = paragraph = undefined; continue; }
    const heading = line.match(/^#{1,4}\s+(.+)/);
    const item = line.match(/^\s*(?:([-*•])|(\d+)[.)、])\s+(.+)/);
    if (heading) {
      const title = document.createElement('h3');
      inline(heading[1], title);
      body.append(title);
      list = paragraph = undefined;
    } else if (item) {
      const type = item[2] ? 'OL' : 'UL';
      if (list?.tagName !== type) {
        list = document.createElement(type);
        if (item[2]) list.start = Number(item[2]);
        body.append(list);
      }
      paragraph = undefined;
      const entry = document.createElement('li');
      inline(item[3], entry);
      list.append(entry);
    } else {
      list = undefined;
      if (!paragraph) {
        paragraph = document.createElement('p');
        body.append(paragraph);
      } else paragraph.append(document.createElement('br'));
      inline(line, paragraph);
    }
  }
  return body;
}
