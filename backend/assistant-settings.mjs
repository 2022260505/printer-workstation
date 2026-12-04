import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export const loopback = new Set(['127.0.0.1', '[::1]', 'localhost']);

export function modelEndpoint(value, allowRemote = false) {
  const url = new URL(value);
  const local = loopback.has(url.hostname);
  if ((!local && (!allowRemote || url.protocol !== 'https:')) ||
      !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('本地 API 可用 HTTP。远程 API 必须用 HTTPS，地址中不能包含凭据、查询参数或片段。');
  }
  url.pathname = url.pathname.replace(/\/$/, '').replace(/\/chat\/completions$/, '');
  return url;
}

export function openAssistantSettings(path, encryption) {
  return {
    read() {
      try {
        const data = JSON.parse(encryption.decryptString(readFileSync(path)));
        return { ...data, base: modelEndpoint(data.base, true).href };
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw new Error('无法解密或读取本机 API 设置。');
      }
    },
    write(input, existing) {
      const base = typeof input?.base === 'string' ? input.base.trim() : '';
      const model = typeof input?.model === 'string' ? input.model.trim() : '';
      const newKey = typeof input?.apiKey === 'string' ? input.apiKey.trim() : '';
      if (!base || base.length > 500 || !model || model.length > 200 || newKey.length > 2048 || /[^\x21-\x7e]/.test(newKey)) {
        throw new Error('请输入有效的 API 地址、模型名称和可选的 API 密钥。');
      }
      if (!encryption.isEncryptionAvailable() ||
          (process.platform === 'linux' && encryption.getSelectedStorageBackend() === 'basic_text')) {
        throw new Error('系统加密不可用，无法保存本机 API 设置。');
      }
      let endpoint;
      try { endpoint = modelEndpoint(base, true); }
      catch (error) {
        if (error.code === 'ERR_INVALID_URL') throw new Error('请输入完整的 API 地址，例如 http://127.0.0.1:11434/v1。');
        throw error;
      }
      const data = {
        base: endpoint.href, model,
        apiKey: newKey || (!input.removeKey && existing?.base === endpoint.href ? existing.apiKey : '') || '',
      };
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temporary, encryption.encryptString(JSON.stringify(data)), { flag: 'wx' });
        renameSync(temporary, path);
      } finally {
        rmSync(temporary, { force: true });
      }
      return data;
    },
  };
}
