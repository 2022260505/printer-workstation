import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { zipSync, strToU8 } from 'fflate';
import { createChatFiles, readDocumentText } from '../backend/chat-files.mjs';

test('attached files are limited to their chat and changed files must be attached again', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'lab-file-test-'));
  const source = join(folder, '名单.csv');
  t.after(async () => { await rm(source, { force: true }); await rmdir(folder); });
  await writeFile(source, '名字,实验室\n小云,制造部');
  const files = createChatFiles();
  const { attachments } = await files.stage('first', [source]);
  const [{ id, name, kind }] = attachments;
  assert.equal(name, '名单.csv');
  assert.equal(kind, 'document');
  assert.equal(attachments[0].path, undefined);
  await assert.rejects(files.read('other', [id]), /失效/);
  await assert.rejects(files.photoPaths('first', [id]), /人脸照片/);
  assert.equal((await files.read('first', [id])).documents[0].text, '名字,实验室\n小云,制造部');
  await writeFile(source, 'changed');
  await assert.rejects(files.read('first', [id]), /变化/);
});

test('Word and Excel attachments preserve Chinese text and blank spreadsheet columns', async () => {
  const doc = zipSync({ 'word/document.xml': strToU8('<w:document xmlns:w="urn:word"><w:p><w:t>测试说明</w:t></w:p></w:document>') });
  const sheet = zipSync({ 'xl/worksheets/sheet1.xml': strToU8('<worksheet xmlns="urn:xlsx"><row><c r="A1" t="inlineStr"><is><t>小云</t></is></c><c r="C1"><v>215</v></c></row></worksheet>') });
  assert.equal((await readDocumentText(doc, '.docx')).text, '测试说明');
  assert.equal((await readDocumentText(sheet, '.xlsx')).text, 'sheet1\n小云\t\t215');
});

test('candidate enrollment photos never enter the model payload', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'lab-local-photo-'));
  const photo = join(folder, 'local.jpg');
  t.after(async () => { await rm(photo, { force: true }); await rmdir(folder); });
  await writeFile(photo, Buffer.from([255, 216, 255, 217]));
  const files = createChatFiles({ encodeImage: () => assert.fail('Do not encode a local enrollment photo') });
  const { attachments: [{ id }] } = await files.stage('chat', [photo]);
  assert.deepEqual(await files.read('chat', [id], { keepImagesLocal: true }), { documents: [], images: [], localPhotoCount: 1 });
  assert.deepEqual(await files.photoPaths('chat', [id]), [photo]);
});

test('a PDF attachment yields its embedded text', async () => {
  const listing = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const text = 'BT /F1 16 Tf 20 120 Td (Printer 215) Tj ET';
  listing.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  let pdf = '%PDF-1.4\n';
  const offsets = listing.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  assert.equal((await readDocumentText(Buffer.from(pdf), '.pdf')).text, 'Printer 215');
});
