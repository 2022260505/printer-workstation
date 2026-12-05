import { app, dialog } from 'electron';
import { Blob } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';
import { ReadableStream, TransformStream, WritableStream } from 'node:stream/web';
import { deserialize, serialize } from 'node:v8';
import initializeSqlJs from 'sql.js';
import 'core-js/stable';
import { initializeDatabase } from './sqlite.mjs';

globalThis.structuredClone ??= (data) => deserialize(serialize(data));
globalThis.Blob ??= Blob;
globalThis.ReadableStream ??= ReadableStream;
globalThis.TransformStream ??= TransformStream;
globalThis.WritableStream ??= WritableStream;
Promise.withResolvers ??= function withResolvers() {
  let resolve, reject;
  const promise = new this((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
process.getBuiltinModule ??= (name) => {
  const moduleName = name.replace(/^node:/, '');
  return builtinModules.includes(moduleName) ? require(name) : undefined;
};
process.env.WORKSTATION_VISION_ENGINE = 'opencv';

async function launch() {
  try {
    globalThis.fetch ??= (await import('undici')).fetch;
    const wasm = readFileSync(join(process.resourcesPath, 'sql-wasm.wasm'));
    initializeDatabase(await initializeSqlJs({ wasmBinary: wasm }));
    await import('../../main.mjs');
  } catch (error) {
    dialog.showErrorBox('Lab Manager', `Win7 兼容版无法启动。\n${error.message}`);
    app.exit(1);
  }
}

void launch();
