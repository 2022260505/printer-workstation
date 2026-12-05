import { randomUUID } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute } from 'node:path';
import { unzipSync } from 'fflate';
import { DOMParser } from '@xmldom/xmldom';

const MiB = 1024 * 1024;
const imageTypes = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const documentTypes = new Set(['.txt', '.md', '.csv', '.tsv', '.json', '.log', '.pdf', '.docx', '.xlsx']);
const maxFiles = 5;
const maxText = 18000;
const entries = (node, tag) => Array.from(node.getElementsByTagNameNS('*', tag));

function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
}

function officeDocument(bytes, ext) {
  let totalSize = 0;
  const data = unzipSync(bytes, { filter: ({ name, originalSize, size }) => {
    if (ext === '.docx' ? name !== 'word/document.xml' :
      !/^xl\/(?:sharedStrings\.xml|workbook\.xml|worksheets\/sheet\d{1,3}\.xml)$/.test(name)) return false;
    totalSize += Math.max(size, originalSize);
    if (totalSize > 6 * MiB) throw new Error('文档解压后内容太大。');
    return true;
  } });
  function parse(name) {
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(data[name]);
    if (!xml || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('文档结构无效。');
    return new DOMParser().parseFromString(xml, 'application/xml');
  }
  if (ext === '.docx') return entries(parse('word/document.xml'), 'p').map((node) => entries(node, 't').map((text) => text.textContent).join('')).join('\n');
  const strings = data['xl/sharedStrings.xml'] ? entries(parse('xl/sharedStrings.xml'), 'si')
    .map((node) => entries(node, 't').map((text) => text.textContent).join('')) : [];
  return Object.keys(data).filter((name) => name.startsWith('xl/worksheets/')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .map((name) => {
      const rows = entries(parse(name), 'row').map((row) => {
        const values = [];
        for (const cell of entries(row, 'c')) {
          const address = /^[A-Z]{1,3}/.exec(cell.getAttribute('r'))?.[0];
          const index = address ? [...address].reduce((column, letter) => column * 26 + letter.charCodeAt(0) - 64, 0) - 1 : values.length;
          const value = entries(cell, 'v')[0]?.textContent ?? '';
          const type = cell.getAttribute('t');
          values[index] = type === 's' ? strings[Number(value)] ?? '' : type === 'inlineStr' ?
            entries(cell, 't').map((text) => text.textContent).join('') : value;
        }
        return values.join('\t');
      });
      return [basename(name, '.xml'), ...rows].join('\n');
    }).join('\n\n');
}

export async function readDocumentText(bytes, ext) {
  let text;
  if (ext === '.pdf') {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(bytes), { isEvalSupported: false, maxImageSize: 16777216 });
    try {
      if (pdf.numPages > 40) throw new Error('PDF 超过 40 页，请截取要讨论的部分。');
      ({ text } = await extractText(pdf, { mergePages: true }));
    } finally { await pdf.loadingTask.destroy(); }
  } else if (ext === '.docx' || ext === '.xlsx') text = officeDocument(bytes, ext);
  else text = decodeText(bytes);
  if (typeof text !== 'string' || !text.trim() || text.includes('\x00')) {
    throw new Error('文件没有可读取的文字。扫描版 PDF 请先转成可搜索的 PDF。');
  }
  return { text: text.trim().slice(0, maxText), truncated: text.trim().length > maxText };
}

function matchesImage(bytes, mime) {
  if (mime === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
}

export function createChatFiles({ encodeImage, now = Date.now } = {}) {
  const files = new Map();
  function clearExpired() {
    for (const [id, file] of files) if (file.expires < now()) files.delete(id);
  }
  function select(key, ids) {
    clearExpired();
    if (!Array.isArray(ids) || ids.length > maxFiles || new Set(ids).size !== ids.length) throw new Error('一次最多使用 5 个附件。');
    return ids.map((id) => {
      const file = files.get(id);
      if (!file || file.key !== key) throw new Error('附件已失效，请重新拖入或选择。');
      return file;
    });
  }

  async function bytesFor(file) {
    const handle = await open(file.path, 'r');
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size !== file.size || info.mtimeMs !== file.mtime) throw new Error('附件已变化，请重新选择。');
      const bytes = Buffer.alloc(info.size);
      let offset = 0;
      while (offset < info.size) {
        const { bytesRead } = await handle.read(bytes, offset, info.size - offset, offset);
        if (!bytesRead) throw new Error('附件未能完整读取，请重新选择。');
        offset += bytesRead;
      }
      if (file.mime && !matchesImage(bytes, file.mime)) throw new Error('图片格式与文件扩展名不一致。');
      return bytes;
    } finally { await handle.close(); }
  }

  return {
    async stage(key, paths) {
      clearExpired();
      if (!Array.isArray(paths) || paths.length > maxFiles) throw new Error('一次最多选择 5 个附件。');
      const attachments = [];
      const errors = [];
      for (const [index, path] of paths.entries()) {
        const name = typeof path === 'string' ? basename(path).slice(0, 180) : '附件';
        try {
          if (typeof path !== 'string' || !isAbsolute(path) || /^\\\\/.test(path) || path.includes('\x00')) throw new Error('请选择本机文件。');
          const extension = extname(name).toLowerCase();
          const mime = Object.hasOwn(imageTypes, extension) ? imageTypes[extension] : null;
          if (!mime && !documentTypes.has(extension)) throw new Error('支持 JPG、PNG、WebP、PDF、DOCX、XLSX 和文本文件。');
          const info = await stat(path);
          if (!info.isFile() || !info.size || info.size > (mime ? 20 : 10) * MiB) throw new Error('请选择非空文件，图片最多 20 MB，文档最多 10 MB。');
          const id = randomUUID();
          const kind = mime ? 'image' : 'document';
          files.set(id, { key, name, path, mime, kind, ext: extension, size: info.size, mtime: info.mtimeMs, expires: now() + 60 * 60000 });
          attachments.push({ id, name, kind, size: info.size, index });
        } catch (error) {
          errors.push(`${name} · ${error.code ? '无法读取文件。' : error.message}`);
        }
      }
      while (files.size > 150) files.delete(files.keys().next().value);
      return { attachments, errors };
    },
    async photoPaths(key, ids) {
      const selected = select(key, ids);
      if (!selected.length || selected.some(({ mime }) => !mime)) throw new Error('请选择 1–5 张人脸照片。');
      for (const file of selected) await bytesFor(file);
      return selected.map(({ path }) => path);
    },
    async read(key, ids, { keepImagesLocal = false } = {}) {
      const documents = [];
      const images = [];
      let localPhotoCount = 0;
      for (const file of select(key, ids)) {
        if (file.mime && keepImagesLocal) { localPhotoCount++; continue; }
        const bytes = await bytesFor(file);
        if (file.mime) images.push({ name: file.name, url: await encodeImage(bytes, file.mime) });
        else {
          try { documents.push({ name: file.name, ...await readDocumentText(bytes, file.ext) }); }
          catch (error) { throw new Error(`${file.name}：${error.message.includes('PDF') || error.message.includes('文档') || error.message.includes('文件') ? error.message : '无法提取文字，请检查文件格式。'}`); }
        }
      }
      return { documents, images, ...(localPhotoCount && { localPhotoCount }) };
    },
  };
}
