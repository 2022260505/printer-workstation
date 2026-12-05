import { cp, copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const source = fileURLToPath(new URL('../../', import.meta.url));
const tools = join(source, 'dist', 'win7-build-tools');
const args = process.argv.slice(2);
const directoryOnly = args.includes('--dir');
const output = join(source, 'dist', directoryOnly ? 'win7-check-release' : 'win7-release');
const [modelsDir, pythonDir, replayPath, ffmpegDir] = args.filter((arg) => arg !== '--dir');
const models = resolve(modelsDir || join(process.env.APPDATA, 'Lab Manager/vision/models'));
const python = resolve(pythonDir || join(source, 'dist', 'win7-python'));
const useReplay = resolve(replayPath || join(source, 'resources', 'printer-replay-sample.labdemo'));
const ffmpeg = resolve(ffmpegDir || join(tools, 'ffmpeg-6.1.1'));
const toolsRequire = createRequire(join(tools, 'package.json'));
const reposRequire = createRequire(join(source, 'package.json'));
const { build } = toolsRequire('esbuild');
const { version } = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
const stage = join(source, 'dist', `win7-app-${version}`);
const artifact = 'Lab Manager Win7.exe';

await mkdir(join(stage, 'extras', 'vision', 'models'), { recursive: true });
await cp(join(source, 'ui'), join(stage, 'ui'), { recursive: true });
await cp(join(source, 'backend'), join(stage, 'backend'), { recursive: true });
for (const file of ['preload.cjs', 'release-channel.json']) {
  await copyFile(join(source, file), join(stage, file));
}
await copyFile(join(source, 'vision', 'identity_worker.py'), join(stage, 'extras', 'vision', 'identity_worker.py'));
for (const file of ['face_detection_yunet_2023mar.onnx', 'face_recognition_sface_2021dec.onnx', 'yolox_nano.onnx']) {
  await copyFile(join(models, file), join(stage, 'extras', 'vision', 'models', file));
}
await cp(python, join(stage, 'extras', 'python'), {
  recursive: true, filter: (path) => {
    const parts = path.slice(python.length).split(/[\\/]/).filter(Boolean);
    if (!parts.length) return true;
    if (parts.some((part) => ['__pycache__', 'tests', 'test'].includes(part))) return false;
    if (parts[0] !== 'Lib' || parts.length <= 2) return true;
    return parts[1] === 'site-packages' && /^(?:cv2|opencv_python|numpy)(?:$|[._-])/.test(parts[2]);
  },
});
await mkdir(join(stage, 'extras', 'ffmpeg'), { recursive: true });
await copyFile(join(ffmpeg, 'ffmpeg.exe'), join(stage, 'extras', 'ffmpeg', 'ffmpeg.exe'));
await copyFile(join(ffmpeg, 'LICENSE'), join(stage, 'extras', 'ffmpeg', 'LICENSE.txt'));
await copyFile(useReplay, join(stage, 'extras', 'printer-replay-sample.labdemo'));
await copyFile(join(dirname(toolsRequire.resolve('sql.js')), 'sql-wasm.wasm'), join(stage, 'extras', 'sql-wasm.wasm'));
for (const file of ['portable.flag', 'win7.flag']) await writeFile(join(stage, 'extras', file), 'enabled\n');

await build({
  entryPoints: [join(source, 'scripts', 'win7', 'launch.mjs')],
  outfile: join(stage, 'main.cjs'),
  nodePaths: [join(tools, 'node_modules')],
  alias: {
    'node:sqlite': join(source, 'scripts', 'win7', 'sqlite.mjs'),
    undici: toolsRequire.resolve('undici'),
    'core-js/stable': toolsRequire.resolve('core-js/stable'),
  },
  banner: { js: 'const __labMainUrl = require("node:url").pathToFileURL(__filename).href;' },
  define: { 'import.meta.url': '__labMainUrl' },
  bundle: true, external: ['electron', 'canvas'], format: 'cjs', platform: 'node', target: 'node16.17',
});

const config = {
  appId: 'io.github.labmanager.workstation.win7',
  productName: 'Lab Manager',
  electronVersion: '22.3.27',
  electronDist: join(tools, 'electron-dist'),
  electronLanguages: ['en-US', 'zh-CN', 'zh-TW'],
  compression: 'store',
  directories: { output },
  files: ['main.cjs', 'preload.cjs', 'release-channel.json', 'ui/**/*', 'backend/**/*'],
  asarUnpack: ['ui/demo-scenes.png', 'ui/demo-members.png', 'ui/demo-visitors.png'],
  extraResources: [{ from: 'extras', to: '.' }],
  win: { target: [{ target: 'portable', arch: ['x64'] }], signAndEditExecutable: false },
  portable: { artifactName: artifact },
};
const meta = { name: 'lab-manager-win7', version, main: 'main.cjs',
  description: 'Lab Manager Windows 7 compatibility build', author: 'Lab Manager' };
await writeFile(join(stage, 'package.json'), JSON.stringify(meta, null, 2));
await writeFile(join(stage, 'electron-builder.json'), JSON.stringify(config, null, 2));

const command = join(dirname(reposRequire.resolve('electron-builder/package.json')), 'cli.js');
const target = directoryOnly ? ['--win', '--dir'] : ['--win', 'portable'];
const { stdout, stderr } = await run(process.execPath, [command, ...target, '--x64', '--publish', 'never'],
  { cwd: stage, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
process.stdout.write(stdout);
process.stderr.write(stderr);
const file = directoryOnly ? join(output, 'win-unpacked', 'Lab Manager.exe') : join(output, artifact);
console.log(`${file} (${(await stat(file)).size} bytes)`);
