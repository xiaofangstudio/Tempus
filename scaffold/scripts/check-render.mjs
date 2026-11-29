/* 渲染管线静态自检：这些都是 tsc / cargo 检查不到、但一坏就「渲染极慢或白屏」的地方。
 * 运行：npm run check:render */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(fileURLToPath(new URL(p, root)), 'utf8');
let fail = 0;
const ck = (ok, msg) => {
  console.log((ok ? '✓ ' : '✗ ') + msg);
  if (!ok) fail++;
};

const rs = read('src-tauri/src/commands/render.rs');
const mcp = read('src-tauri/src/commands/mcp.rs');
const lib = read('src-tauri/src/lib.rs');
const compile = read('src/core/compile.ts');
const settings = read('src/core/settings.ts');
const tauri = read('src/core/tauri.ts');
const ws = read('src/workspace/Workspace.tsx');
const exp = read('src/workspace/ExportDialog.tsx');
const seq = read('src/workspace/Sequencer.tsx');

/* ① 并行各段必须用独立临时目录，否则互相 remove_dir_all 删掉对方的 page.html / profile */
const sessionDecl = rs.match(/tempus-render-[^"'`\n]*/g) || [];
ck(sessionDecl.length > 0 && sessionDecl.every((s) => s.includes('route') || s.includes('}')),
  '并行各段使用唯一 session 目录（含 route 标识）');
ck(/next_seq\(\)/.test(rs), '临时目录带全局递增序号，多次导出不会撞');
ck(!/free_port\(\)/.test(rs) && /next_port\(\)/.test(rs), '调试端口唯一化，不再 bind(0) 后互相抢');

/* ② 并行必须是默认路径 */
ck(/fn auto_routes\(/.test(rs) && /auto_routes\(total, req\.parallel\)/.test(rs),
  '未指定路数时后端按 CPU 核数自动并行');
ck(/available_parallelism/.test(rs), '自动路数取自真实 CPU 核数');
ck(/parallelRender: true/.test(settings), '偏好设置默认开启并行');
ck(/loadSettings\(\)\.parallelRender/.test(exp), '导出对话框默认跟随设置');
ck(/parallel: routes/.test(seq), '序列器每段内部也走并行');

/* ③ 逐帧开销 */
ck(/fast_frames\.unwrap_or\(true\)/.test(rs) && /"jpeg"/.test(rs), '默认走 JPEG 高速截图');
ck(/"-preset"[\s\S]{0,90}"veryfast"/.test(rs), 'ffmpeg 使用 veryfast 预设');
ck(!/"medium"/.test(rs), '没有残留 medium 慢预设');
ck(/fn pick_encoder/.test(rs) && /libopenh264/.test(rs) && /h264_mf/.test(rs),
  '编码器按本机实际能力自动挑选（内置 LGPL ffmpeg 只有 libopenh264）');
ck(/enc_threads/.test(rs) && /"-threads"/.test(rs), '并行时限制每路编码线程，避免 CPU 超订');

/* ⑦ MP4 出片链路的「真能出片」红线 */
ck(/stderr\(Stdio::piped\(\)\)/.test(rs) && /fn error_tail/.test(rs),
  'ffmpeg stderr 被读走并带进错误，失败时能看到真实原因');
ck(/setDeviceMetricsOverride[\s\S]{0,400}Page\.navigate/.test(rs), '视口在页面导航前设定，首帧布局不跑偏');
ck(/"-t"\./.test(rs) && /"-shortest"/.test(rs) && /apad/.test(rs),
  '输出时长钉死、音频补静音，音画不会多出一截或互相截断');
ck(/文件为 0 字节/.test(rs), '渲染 / 拼接完成后校验产物非 0 字节');
ck(/pub fn doctor/.test(rs) && /试渲 3 帧并编出 MP4/.test(rs) && read('src/ide/SettingsPanel.tsx').includes('runDoctor'),
  '一键出片自检（真渲 3 帧出 MP4）已接入设置面板');

/* ④ 全局聚合进度 */
ck(/struct Tracker/.test(rs) && /set_route\(route, (?:progress_base \+ )?done_frames\)/.test(rs),
  '各路进度由 Tracker 汇总，百分比不会乱跳');
ck(/app\.emit\("render-progress"/.test(rs), '进度事件仍发到 render-progress');
ck(/eta_sec/.test(rs) && /speed/.test(rs), '进度带实测速度与剩余时间');
ck([ws, exp, seq].every((s) => s.includes('RenderBar')), '顶栏 / 导出 / 序列器都挂了进度条');

/* ⑤ 编译 IO */
ck(/fs_read_sources/.test(lib) && /fsReadSources/.test(tauri) && /fsReadSources\(root\)/.test(compile),
  '工程源码一次批量预读，已注册并接入 esbuild onLoad');
ck(/requestCompile/.test(ws), '自动保存的连续重编译被合并');

/* ⑤.1 1.4.0 新能力：断点续渲 / 工程密码 / 一次装载 / 并行导入 */
const sec = read('src-tauri/src/commands/security.rs');
const proj = read('src-tauri/src/commands/project.rs');
ck(/struct JobManifest/.test(rs) && /fn render_probe/.test(rs) && /resume: resumeOn/.test(exp),
  '断点续渲：检查点落盘 + 导出弹窗可续渲');
ck(/fn sha256/.test(sec) && /lock_verify/.test(lib) && /lockVerify/.test(tauri) && /UnlockDialog/.test(read('src/App.tsx')),
  '工程密码：本地摘要 + 打开工程验密');
ck(/project_bundle/.test(lib) && /projectBundle/.test(tauri) && /primeProjectSources/.test(ws),
  '打开工程一次装载（meta + 源码 + 索引）');
ck(/project-import-progress/.test(proj) && /step_by\(workers\)/.test(proj) && /pickOpenFile/.test(read('src/ui/Welcome.tsx')),
  '工程包并行解压 + 导入进度 + 打开文件对话框');

/* ⑤.1 1.5.0：素材库 / 导出素材表 / 单帧 PNG / MCP 扩能 */
const media = read('src/core/media.ts');
const asset = read('src/workspace/AssetPanel.tsx');
ck(/inject_media_table/.test(rs) && /--allow-file-access-from-files/.test(rs) && /export_media_table/.test(rs),
  '导出前统一注入 file:/// 素材表，UI / 序列器 / MCP 共用');
ck(/WAIT_MEDIA_JS/.test(rs) && /document\.images/.test(rs) && /document\.fonts\.ready/.test(rs),
  '逐帧截图前等图片解码与字体就绪');
ck(/fn render_still/.test(rs) && /render_still/.test(lib) && /renderStill/.test(tauri) && /onStill/.test(read('src/workspace/PreviewPane.tsx')),
  '当前帧 PNG：后端 + IPC + 预览工具栏已接通');
ck(/listMediaEntries/.test(media) && /importMediaFiles/.test(media) && /pickOpenFiles/.test(asset) && /AssetPanel/.test(read('src/workspace/RightPanels.tsx')),
  '素材库：扫描 / 批量导入 / 右侧面板已接入');
ck(/list_assets/.test(mcp) && /import_asset/.test(mcp) && /export_still/.test(mcp) && /delete_file/.test(mcp) && /rename_file/.test(mcp),
  'MCP 已扩到素材、删改文件与单帧导出');
ck(/install_panic_hook/.test(read('src-tauri/src/commands/logs.rs')) && /pub fn app_log/.test(read('src-tauri/src/commands/logs.rs')) &&
  /logs_info/.test(read('src-tauri/src/lib.rs')) && /logs_info/.test(read('src/core/tauri.ts')),
  '崩溃日志：panic hook、日志命令与前端入口已接通');
ck(/fn token_ok/.test(mcp) && /mcp_token/.test(read('src-tauri/src/lib.rs')) && /Bearer/.test(mcp),
  'MCP 已加本地口令校验（Bearer / X-API-Key / query）');
ck(/aiFollow: true/.test(settings) && /app_focus/.test(lib) && /appFocus/.test(tauri) &&
  /showAiChange/.test(read('src/ide/EditorPane.tsx')) && /"old": old/.test(mcp),
  'AI 实况跟随：开关、前台聚焦、切文件与 transient diff 回放已接通');
ck(/onDraftChange/.test(read('src/ide/EditorPane.tsx')) && /handleDraftChange/.test(read('src/workspace/Workspace.tsx')) &&
  /autoFitKey/.test(read('src/workspace/PreviewPane.tsx')) && /previewFitKey/.test(read('src/workspace/Workspace.tsx')) &&
  /ResizeObserver loop/.test(read('src/App.tsx')),
  '实时预览：草稿直接进编译缓存，AI 改完预览自动回适应窗口');
ck(/analyze_audio/.test(mcp) && /analyzeAudio/.test(read('src/workspace/Workspace.tsx')) &&
  /FFT_SIZE/.test(read('src/core/audioAnalysis.ts')) && /beatFrames/.test(read('src/core/audioAnalysis.ts')) &&
  /音乐卡点/.test(read('../skills/tempus-api.md')) && /提供 18 个工具/.test(read('src/workspace/RightPanels.tsx')),
  'AI 音频卡点：analyze_audio 全链路 + 帧号输出 + 技能纪律');

/* ⑥ MCP 工具表是手写原始字符串，JSON 写错 = AI 一连上就报错 */
const m = mcp.match(/const TOOLS: &str = r#"([\s\S]*?)"#;/);
let tools = [];
if (!m) ck(false, '找到 TOOLS 常量');
else {
  try { tools = JSON.parse(m[1]); ck(true, `TOOLS JSON 合法（${tools.length} 个工具）`); }
  catch (e) { ck(false, 'TOOLS JSON 解析失败：' + e.message); }
}
if (tools.length) {
  const names = tools.map((t) => t.name);
  ck(new Set(names).size === names.length, '工具名无重复');
  let bad = 0;
  for (const t of tools) {
    if (!t.name || !t.description || !t.inputSchema) { bad++; continue; }
    const props = t.inputSchema.properties || {};
    for (const r of t.inputSchema.required || []) if (!props[r]) bad++;
    for (const v of Object.values(props)) if (!v || !v.type) bad++;
  }
  ck(bad === 0, '所有工具 schema 结构完整');
  const impl = [...mcp.matchAll(/^\s{8}"([a-z_]+)" =>/gm)].map((x) => x[1]);
  const missing = names.filter((n) => !impl.includes(n));
  ck(missing.length === 0, missing.length ? '声明了但没实现：' + missing.join(', ') : `${names.length} 个工具全部有实现分支`);
}

/* ⑦ 内置技能库：索引是对象、文件必须存在、Remotion 外部 Skill 已落地 */
const skills = JSON.parse(read('src-tauri/skills/skills.json'));
const skillList = skills.skills || [];
ck(Array.isArray(skillList) && skillList.length >= 20, `技能索引可解析（${skillList.length} 个）`);
ck(/struct SkillIndex/.test(read('src-tauri/src/commands/skills.rs')), '技能加载器支持对象格式的 skills.json');
const missingSkill = skillList.filter((s) => !fs.existsSync(fileURLToPath(new URL(`src-tauri/skills/${s.file}`, root))));
ck(missingSkill.length === 0, missingSkill.length ? '索引指向不存在的文件：' + missingSkill.map((s) => s.file).join(', ') : '所有技能文件都存在');
for (const f of ['remotion-official.md', 'remotion-markup.md', 'remotion-sequencing.md', 'remotion-captions.md', 'remotion-motion.md', 'remotion-performance.md', 'remotion-delivery.md']) {
  ck(skillList.some((s) => s.file === f), `Remotion 外部 Skill 已收录：${f}`);
}
ck(/remotion-dev\/skills/.test(read('src-tauri/skills/CREDITS.md')), '外部 Skill 保留了来源与许可说明');

ck(/lastUiTsRef/.test(ws) && /ts - lastUiTsRef\.current >= 60/.test(ws), '播放时 React 帧状态节流到约 15fps，预览 iframe 仍逐帧走');
ck(/handleEditorSaved/.test(ws) && /onSaved=\{handleEditorSaved\}/.test(ws) && /handleNewFile/.test(ws),
  'EditorPane 的 memo 不再被内联回调击穿');
ck(/handleAssetsChanged/.test(ws) && /onAssetsChanged=\{handleAssetsChanged\}/.test(ws),
  'RightPanels 的 memo 不再被内联素材回调击穿');
ck(/contain: layout paint/.test(read('src/styles.css')) && /animation-play-state: paused/.test(read('src/styles.css')),
  '工作台暂停环境光动画并隔离重绘区域');

console.log(fail === 0 ? '\n✓ 渲染管线自检全部通过' : `\n✗ 共 ${fail} 处问题`);
process.exit(fail === 0 ? 0 : 1);
