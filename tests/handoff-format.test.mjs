import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';

// CURRENT.md 顶部一节必须按 docs/templates/handoff.md 的骨架写：标题带日期，有「开工时刻」「测试」「验证环境」「外部前提与实测」「本轮新坑」五行
// （验证环境两行：复盘 P5，常浩 2026-11-20 批），
// 新坑编号在 docs/LESSONS.md 里存在（AGENTS.md「交接格式」「报告与验收」）。
const topSection = text => text.split(/^(?=## )/m)[1] ?? '';
export function checkHandoff(section, lessons) {
  const problems = [];
  const title = section.split('\n')[0];
  if (!/^## .*\d{4}-\d{2}-\d{2}/.test(title)) problems.push('标题没有日期');
  if (!/^- 时间：开工 `?\d{4}-\d{2}-\d{2} \d{2}:\d{2}/m.test(section)) problems.push('缺「- 时间：开工 YYYY-MM-DD HH:mm」');
  if (!/^- 测试：/m.test(section)) problems.push('缺「- 测试：」');
  const env = section.match(/^- 验证环境：(.*)$/m);
  if (!env) problems.push('缺「- 验证环境：真实 / 替身 / 无需」');
  else if (!/^(真实|替身|无需|未在真实环境验证)/.test(env[1])) problems.push(`「验证环境」须以真实、替身、无需或「未在真实环境验证」开头：${env[1]}`);
  if (!/^- 外部前提与实测：/m.test(section)) problems.push('缺「- 外部前提与实测：」');
  const pit = section.match(/^- 本轮新坑：(.*)$/m);
  if (!pit) problems.push('缺「- 本轮新坑：无 / L-xx」');
  else if (!/^(无|L-\d{2}(、L-\d{2})*)/.test(pit[1])) problems.push(`「本轮新坑」须写「无」或 L-xx：${pit[1]}`);
  else for (const id of pit[1].match(/L-\d{2}/g) ?? []) if (!lessons.includes(`## ${id} `)) problems.push(`本轮新坑 ${id} 在 docs/LESSONS.md 里不存在`);
  return problems;
}

test('CURRENT.md 顶部一节符合交接骨架', () => {
  assert.deepEqual(checkHandoff(topSection(readFileSync('CURRENT.md', 'utf8')), readFileSync('docs/LESSONS.md', 'utf8')), []);
});

test('交接检查能抓到缺项与不存在的坑编号，合规样本不误报', () => {
  const lessons = '## L-01 甲（2026-10-18）\n## L-07 乙（2026-10-23）\n';
  const good = '## 某事（2026-10-24，Claude，用户同意；未提交）\n\n- 时间：开工 `2026-10-24 00:02`（`date` 记录）。\n- 测试：`npm test` 原样结果 `ℹ pass 1` / `ℹ fail 0`。\n- 验证环境：替身（无头 Chromium）；未在真实环境验证：没在用户的 Chrome 里试。\n- 外部前提与实测：无。\n- 本轮新坑：L-01、L-07。\n';
  assert.deepEqual(checkHandoff(good, lessons), []);
  assert.deepEqual(checkHandoff(good.replace('L-01、L-07。', '无（预览名额被占属 L-07）'), lessons), []);
  const bad = '## 某事（Claude）\n\n- 改了哪些文件：x\n- 本轮新坑：L-09。\n';
  assert.deepEqual(checkHandoff(bad, lessons), ['标题没有日期', '缺「- 时间：开工 YYYY-MM-DD HH:mm」', '缺「- 测试：」', '缺「- 验证环境：真实 / 替身 / 无需」', '缺「- 外部前提与实测：」', '本轮新坑 L-09 在 docs/LESSONS.md 里不存在']);
  assert.deepEqual(checkHandoff(good.replace('- 本轮新坑：L-01、L-07。', '- 本轮新坑：没有'), lessons), ['「本轮新坑」须写「无」或 L-xx：没有']);
  assert.deepEqual(checkHandoff(good.replace('替身（无头 Chromium）', '已验收'), lessons), ['「验证环境」须以真实、替身、无需或「未在真实环境验证」开头：已验收；未在真实环境验证：没在用户的 Chrome 里试。']);
});

// 必读文档的两条机检（2026-12-11 文字审计）：原来只写在 AGENTS.md 里、没人执行。
// CURRENT.md 每次进场都要读：超过上限就把旧交接原样挪到 docs/history/，只留最近几节和「主线」。
const CURRENT_MAX_BYTES = 20_000;
test('CURRENT.md 不超过篇幅上限（旧交接挪到 docs/history/）', () => {
  const size = statSync('CURRENT.md').size;
  assert.ok(size <= CURRENT_MAX_BYTES, `CURRENT.md 现在 ${size} 字节，上限 ${CURRENT_MAX_BYTES}：把最旧的几节原样挪到 docs/history/`);
});

// AGENTS.md 里指到本仓库的路径都得真的存在（链接，和反引号里以仓库顶层目录或根目录文档开头的路径）。
export function missingRepoPaths(md, exists) {
  const found = new Set();
  for (const m of md.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) if (!/^[a-z]+:|^\/|^~/.test(m[1])) found.add(m[1]);
  // 写着「agent-kit `docs/…`」的是别的仓库的路径，不查
  for (const m of md.matchAll(/(?<!agent-kit )`((?:docs|scripts|tests|workflows|workbench|verify|ops|\.github)\/[^`\s*<>{}]+|[A-Z]+\.md)`/g)) found.add(m[1]);
  return [...found].filter(p => !exists(p.replace(/\/$/, ''))).sort();
}
test('AGENTS.md 指到的仓库路径都存在', () => {
  assert.deepEqual(missingRepoPaths(readFileSync('AGENTS.md', 'utf8'), existsSync), []);
});
test('路径检查能抓到不存在的文件，不误报外部路径、通配和占位', () => {
  const md = '[a](docs/没有.md) [b](AGENTS.md#x) [c](https://x.y/z.md) `scripts/没有.sh` `tests/*.test.mjs` `docs/history/` `~/x/docs/y.md` `GONE.md`';
  assert.deepEqual(missingRepoPaths(md, p => ['AGENTS.md', 'docs/history'].includes(p)), ['GONE.md', 'docs/没有.md', 'scripts/没有.sh']);
});
