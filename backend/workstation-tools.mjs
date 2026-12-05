import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod/v4';

const label = (limit) => z.string().trim().min(1).max(limit);
const field = z.strictObject({
  label: label(75),
  options: z.array(label(85)).min(2).max(6).optional().describe('留空表示用输入框回答。需要单选时明确列出不同选项。'),
});
const sensitive = /密码|口令|验证码|银行卡|身份证号|身份证号码|密钥|令牌|助记词|\b(?:pin|password|api[ -]?key|token|secret|otp)\b/i;

export function guidedForm({ title, fields }) {
  if (sensitive.test(title) || fields.some(({ label, options }) => sensitive.test(label) || options?.some((item) => sensitive.test(item)))) {
    throw new Error('引导表单不能收集密码、密钥或身份凭据。');
  }
  if (new Set(fields.map(({ label }) => label)).size !== fields.length ||
      fields.some(({ options }) => options && new Set(options).size !== options.length)) {
    throw new Error('表单字段和单选选项不能重复。');
  }
  return { guidedForm: { title, fields } };
}

// Each turn gets the tools allowed for its current identity and workflow stage.
export async function openWorkstationTools({ consult, topics, collect, directory, draftImport, guidance = true }) {
  const server = new McpServer({ name: 'lab-manager', version: '1.0.0' });
  const client = new Client({ name: 'lab-manager-chat', version: '1.0.0' });
  function register(name, description, inputSchema, handler, readOnlyHint = true) {
    server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint } }, async (args) => {
      const value = await handler(args);
      return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
    });
  }
  if (guidance) register('ask_user', '缺少会影响下一步的关键信息时，在聊天中向用户提问。简短文字问题用输入框，有少量明确选项时用单选。一次最多四项，禁止要求密码、PIN、验证码或密钥。',
    { title: label(110), fields: z.array(field).min(1).max(4) }, guidedForm);
  if (consult) register('consult_bambu', '在需要厂商官方步骤、机型差异或故障代码时，查阅拓竹官方客服。',
    { topic: z.enum(topics) }, ({ topic }) => consult(topic));
  if (directory) register('list_member_directory', '按当前管理员权限查询成员或组织列表。',
    { kind: z.enum(['members', 'organizations']) }, ({ kind }) => directory(kind));
  if (draftImport) register('draft_member_import', '管理员要求批量新增成员并提供了名单时，整理聊天中的原始名单为待核对草稿。',
    z.strictObject({}), draftImport, false);
  if (collect) register('collect_member_details', '管理员希望录入一位新成员时打开可编辑的录入表。只预填用户明说的实名。收集资料后由管理员输入密码完成录入。',
    { name: label(40).optional() }, collect, false);

  const [hostTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(hostTransport);
    const { tools } = await client.listTools();
    return {
      definitions: tools.map(({ name, description, inputSchema }) => ({
        type: 'function', function: { name, description, parameters: inputSchema },
      })),
      async call(name, args) {
        if (!tools.some((tool) => tool.name === name)) return { error: '当前会话没有这个工具。' };
        try {
          const result = await client.callTool({ name, arguments: args });
          return result.isError ? { error: '工具输入无效或当前权限不允许。' } : result.structuredContent;
        } catch { return { error: '工具调用未完成。' }; }
      },
      close: () => client.close(),
    };
  } catch (error) {
    await client.close();
    await server.close();
    throw error;
  }
}
