/* 自检入口：node scripts/run-check.mjs（或 npm run check:templates）
 *
 * check-templates.mjs 是 TS 写的（要 import 项目里的 templates.ts），
 * Node 不认无扩展名的 TS import，所以先用 esbuild 打成一个包再执行 ——
 * 和应用里浏览器内编译走的是同一个编译器，等于顺带验了那条链。
 *
 * 模板里用 `?raw` 引了真实的 .co 源文件（Vite 语法），所以这里补一个同样的 loader，
 * 免得 Node 侧的检查因为认不出 .co 而误报。 */

import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'node_modules', '.cache', 'tempus-check-templates.mjs');

/* `x.co?raw` → 文件内容字符串（对齐 Vite 的 ?raw 语义） */
const rawPlugin = {
  name: 'raw',
  setup(b) {
    b.onResolve({ filter: /\?raw$/ }, (args) => ({
      path: path.resolve(path.dirname(args.importer), args.path.replace(/\?raw$/, '')),
      namespace: 'raw'
    }));
    b.onLoad({ filter: /.*/, namespace: 'raw' }, async (args) => ({
      contents: `export default ${JSON.stringify(await readFile(args.path, 'utf8'))}`,
      loader: 'js'
    }));
  }
};

await build({
  entryPoints: [path.join(here, 'check-templates.mjs')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  external: ['esbuild'],
  outfile: out,
  logLevel: 'error',
  plugins: [rawPlugin]
});

await import('file://' + out.replace(/\\/g, '/'));
