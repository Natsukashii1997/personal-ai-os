// AI 接入：本项目所有模型调用都经 T3 Code（workflows/ 里的 agent），代码里不直接调各家接口、不引各家 SDK。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const DIRECT = /api\.anthropic\.com|api\.openai\.com|generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com|from ['"](@anthropic-ai\/|openai['"/]|@google\/(generative-ai|genai))|require\(['"](@anthropic-ai\/|openai['"/])/;
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : /\.(mjs|js|ts|sh|html)$/.test(e.name) ? [path.join(dir, e.name)] : []);
const hits = files => files.flatMap(f => fs.readFileSync(f, 'utf8').split('\n').flatMap((l, i) => DIRECT.test(l) ? [`${f}:${i + 1} ${l.trim().slice(0, 80)}`] : []));

test('代码里不直接调各家模型接口、不引各家 SDK（都经 T3 Code）', () => {
  const files = ['workflows', 'workbench', 'scripts', 'verify'].flatMap(walk);
  assert.ok(files.length > 20, `只扫到 ${files.length} 个文件，扫描范围失效了`);
  assert.deepEqual(hits(files), []);
});

test('反例：直接请求接口、引 SDK 的写法认得出来', () => {
  for (const l of ["await fetch('https://api.anthropic.com/v1/messages')", 'import OpenAI from "openai";', "import Anthropic from '@anthropic-ai/sdk';", 'const u = "https://generativelanguage.googleapis.com/v1beta";']) assert.match(l, DIRECT, l);
  for (const l of ["model: 'claude-opus-5-5'", "sh('gh', ['api', 'repos/x/y'])", 'const openaiLabel = "Codex";']) assert.doesNotMatch(l, DIRECT, l);
});
