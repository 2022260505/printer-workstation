export function quizFeedback(feedback, escape, heading = '错题解析') {
  const { text, selected, expected, reason, explanation, why, checks } = feedback;
  const rationale = [explanation !== expected && explanation, why !== explanation && why].filter(Boolean);
  return `<section class="quiz-feedback" aria-label="${escape(heading)}">
    <h3>${escape(heading)}</h3>
    <p class="quiz-feedback-question">${escape(text)}</p>
    <dl><div class="quiz-feedback-picked"><dt>你的选择</dt><dd>${escape(selected)}</dd></div>
      <div class="quiz-feedback-expected"><dt>正确做法</dt><dd>${escape(expected)}</dd></div></dl>
    ${reason ? `<div><h4>这个选项错在哪里</h4><p>${escape(reason)}</p></div>` : ''}
    ${rationale.length ? `<div><h4>为什么这样做</h4>${rationale.map((line) => `<p>${escape(line)}</p>`).join('')}</div>` : ''}
    ${checks.length ? `<div><h4>现场怎么检查</h4><ul>${checks.map((item) => `<li>${escape(item)}</li>`).join('')}</ul></div>` : ''}
  </section>`;
}
