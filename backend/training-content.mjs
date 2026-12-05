export const trainingPoints = [
  '确认切片的机型、喷嘴、耗材及打印板与设备上实际配置一致。',
  '开始前确认打印板正确就位、表面干净，机内没有残料或异物。',
  '观察首层。发现翘边、粘附异常或设备报警，按照现场流程暂停并报告。',
  '不要在设备运行中伸手接触运动部件，也不要触碰尚未冷却的喷嘴和热床。',
];

export const trainingDetails = {
  setup: {
    why: '切片里的参数决定设备如何执行任务。文件名称无法说明实际使用的喷嘴、耗材或打印板，配置不匹配可能造成出料异常或首层失败。',
    checks: ['在切片端确认机型、喷嘴尺寸、耗材和打印板预设。', '逐项对照设备上的实际配置，有不一致时先确认原因，再按现场流程修正配置或重新切片。'],
  },
  plate: {
    why: '打印板的位置和表面状态会直接影响首层。残料会占用打印空间，板面污染会降低粘附，偏位也会改变可打印区域。',
    checks: ['确认设备已停止运动，相关部件冷却后再处理。', '确认打印板就位、表面干净，机内没有残料或异物，然后再启动。'],
  },
  firstLayer: {
    why: '后续层依赖首层附着。继续打印可能扩大翘边或脱落，也可能让松动的材料与喷头发生碰撞。',
    checks: ['发现翘边、脱落或报警后，按现场流程暂停并报告。', '待状态允许时核对板面、耗材、切片预设和报警信息，确认原因处理后再决定是否重试。'],
  },
  hotParts: {
    why: '运动部件可能在打印或暂停相关流程中再次移动。喷嘴和热床在任务结束后也可能仍处于高温，存在碰撞和烫伤风险。',
    checks: ['按现场流程停机或报告，确认设备不再运动。', '确认喷嘴和热床已经冷却，再按规定处理机内异物。'],
  },
};

const reasonable = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit;

export function reviewTrainingAnswer(question, selected) {
  const { topic, text, choices, correct, explanation, choiceReasons } = question;
  const detail = Object.hasOwn(trainingDetails, topic) ? trainingDetails[topic] : null;
  const pickedReason = Array.isArray(choiceReasons) && choiceReasons.length === choices.length && choiceReasons[selected];
  const reason = selected !== correct && reasonable(pickedReason, 220) ? pickedReason.trim() : '';
  return { correct: selected === correct, topic, text, selected: choices[selected], expected: choices[correct],
    reason, explanation, why: detail?.why, checks: detail?.checks ?? [] };
}
