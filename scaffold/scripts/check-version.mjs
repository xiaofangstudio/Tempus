/* 版本号一致性自检：版本散在前端常量、npm、Tauri、Cargo、README 五处，
 * 以前出现过 0.1.0 / 0.2.0 混用。改版本只改 src/core/version.ts，其余必须跟上。
 * 运行：npm run check:version */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(fileURLToPath(new URL(p, root)), 'utf8');
let fail = 0;
const ck = (ok, msg) => { console.log((ok ? '✓ ' : '✗ ') + msg); if (!ok) fail++; };

const src = read('src/core/version.ts');
const m = src.match(/APP_VERSION\s*=\s*'([^']+)'/);
if (!m) { ck(false, '找不到 APP_VERSION'); process.exit(1); }
const v = m[1];
console.log(`当前版本：${v}`);
ck(/^\d+\.\d+\.\d+$/.test(v), '版本号是 x.y.z 格式');

const checks = [
  ['package.json', new RegExp(`"version"\\s*:\\s*"${v.replace(/\./g, '\\.')}"`)],
  ['src-tauri/tauri.conf.json', new RegExp(`"version"\\s*:\\s*"${v.replace(/\./g, '\\.')}"`)],
  ['src-tauri/Cargo.toml', new RegExp(`^version\\s*=\\s*"${v.replace(/\./g, '\\.')}"`, 'm')],
];
for (const [p, re] of checks) ck(re.test(read(p)), `${p} 与 version.ts 一致`);

// README 在项目根，跳一级
const readme = fs.readFileSync(fileURLToPath(new URL('../../README.md', import.meta.url)), 'utf8');
ck(readme.includes(`当前版本 ${v}`), `README 标注当前版本 ${v}`);
ck(!/当前版本 0\./.test(readme), 'README 没有残留旧版本号');

// 界面必须读常量，不能留硬编码字符串
const welcome = read('src/ui/Welcome.tsx');
const settings = read('src/ide/SettingsPanel.tsx');
ck(welcome.includes('APP_VERSION') && settings.includes('APP_VERSION'), '欢迎页与设置「关于」都读同一常量');
ck(!/v0\.\d/.test(welcome) && !/v0\.\d/.test(settings), '界面里没有写死旧版本');

console.log(fail === 0 ? `\n✓ 版本号全部统一为 ${v}` : `\n✗ 共 ${fail} 处不一致`);
process.exit(fail === 0 ? 0 : 1);
