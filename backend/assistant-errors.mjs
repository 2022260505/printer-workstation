export function modelFailureMessage(error) {
  switch (error?.status) {
    case 400: return '模型接口拒绝了请求（HTTP 400）。请确认模型名称和 Chat Completions 兼容性。';
    case 401:
    case 403: return '模型接口鉴权失败。请检查 API 密钥及模型权限。';
    case 404: return '模型接口或模型名称未找到。请检查 API 地址及模型名称。';
    case 429: return '模型接口暂时限流或配额不足（HTTP 429）。';
  }
  if (error?.name === 'TimeoutError') return '模型请求超时，可以重试。';
  if (error?.code === 'tools-unavailable') return '当前模型接口不支持工具调用，未执行任何操作。请换用支持工具调用的模型，或从管理中心手动办理。';
  if (error?.code === 'invalid-response') return '模型返回的回复不完整或协议不兼容。';
  if (error?.status) return `模型接口暂不可用（HTTP ${error.status}）。`;
  return '无法连接模型接口。请检查网络和 API 地址。';
}
