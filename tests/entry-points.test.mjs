// 只许有一个入口的两件事：模型调用都经 T3 Code（workflows/ 里的 agent），不直接调各家接口、不引各家 SDK；
// 工作台读 T3 的历史库只在 workbench/t3-db.mjs 一处（docs/接口约定.md 第 1 节），别处不自己开库。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// 按字面扫：直接写的接口域名（拆成两截但域名还完整的也算）、静态和动态引入的各家 SDK。把域名拆碎了再拼的静态查不到，这条不保证。
const DIRECT = /anthropic\.com|openai\.com|generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com|(from |import\(|require\()\s*['"](@anthropic-ai\/|openai['"/]|@google\/(generative-ai|genai))/;
const SQLITE = /node:sqlite|DatabaseSync|better-sqlite3|bun:sqlite|['"]sqlite3?['"]/;
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : /\.(mjs|js|ts|sh|html)$/.test(e.name) ? [path.join(dir, e.name)] : []);
const hits = files => files.flatMap(f => fs.readFileSync(f, 'utf8').split('\n').flatMap((l, i) => DIRECT.test(l) ? [`${f}:${i + 1} ${l.trim().slice(0, 80)}`] : []));

test('代码里不直接调各家模型接口、不引各家 SDK（都经 T3 Code）', () => {
  const files = ['workflows', 'workbench', 'scripts', 'verify'].flatMap(walk);
  assert.ok(files.length > 20, `只扫到 ${files.length} 个文件，扫描范围失效了`);
  assert.deepEqual(hits(files), []);
});

test('反例：直接请求接口、引 SDK 的写法认得出来', () => {
  for (const l of ["await fetch('https://api.anthropic.com/v1/messages')", 'import OpenAI from "openai";', "import Anthropic from '@anthropic-ai/sdk';", 'const u = "https://generativelanguage.googleapis.com/v1beta";',
    'const sdk = await import("@anthropic-ai/sdk");', "const { default: OpenAI } = await import('openai');", 'const host = "api." + "anthropic.com";']) assert.match(l, DIRECT, l);
  for (const l of ["import Database from 'better-sqlite3';", 'const { Database } = await import("bun:sqlite");', "const sqlite3 = require('sqlite3');", "new DatabaseSync(p)"]) assert.match(l, SQLITE, l);
  for (const l of ["path.join(homeDir, '.t3/userdata/statev2.sqlite')", "[/statev2\\.sqlite/, () => '查 T3 的运行记录']"]) assert.doesNotMatch(l, SQLITE, l);
  for (const l of ["model: 'claude-opus-5-5'", "sh('gh', ['api', 'repos/x/y'])", 'const openaiLabel = "Codex";']) assert.doesNotMatch(l, DIRECT, l);
});

test('工作台打开 T3 历史库只有 workbench/t3-db.mjs 一个入口（别处只传路径）', () => {
  const opens = walk('workbench').filter(f => SQLITE.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(opens, ['workbench/t3-db.mjs']);
});
