// 单件换人（#195）：这一件临时换谁做、用哪个型号，真的传进工作流；每个型号的成绩从运行记录算。
// 服务是真的，T3 是假的，只能算「替身通过」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';
import { mergePicks } from '../workbench/roles.mjs';
import { scoresOf } from '../workbench/scores.mjs';

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
const SIZES = [[1440, 900], [1280, 800]];
const option = (id, levels) => ({ optionDescriptors: [{ id, options: levels.map(x => ({ id: x })) }] });
const FIVE = ['low', 'medium', 'high', 'xhigh', 'max'];
const CACHES = {
  claudeAgent: { status: 'ready', models: [{ slug: 'claude-opus-5-6', name: 'Claude Opus 5.6', capabilities: option('effort', FIVE) }, { slug: 'claude-opus-5-5', name: 'Claude Opus 5.5', capabilities: option('effort', FIVE) }] },
  codex: { status: 'ready', models: [{ slug: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', capabilities: option('reasoningEffort', FIVE) }] },
  antigravity: { status: 'ready', models: [{ slug: 'gemini-4-neon', name: 'Gemini 4 Neon', capabilities: option('thought_level', FIVE.slice(0, 4)) }] },
};
const OPUS = { who: 'claude', model: 'claude-opus-5-6', level: 'high' }, OLD = { who: 'claude', model: 'claude-opus-5-5', level: 'max' };
const SOL = { who: 'codex', model: 'gpt-6.2-sol', level: 'high' }, NEON = { who: 'antigravity', model: 'gemini-4-neon', level: 'xhigh' };
const ROLES = { plan: { first: OPUS, backup: null }, impl: { first: NEON, backup: OPUS }, review: { first: OPUS, backup: SOL } };
const call = async (w, url, body, method = 'POST') => { const r = await fetch(`${w.url}${url}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) }); return { status: r.status, ...await r.json() }; };
const inputs = w => w.sent('start').filter(x => /^paios-(dev|task)/.test(x[1])).map(x => x[2]);

async function bench(t, options) {
  const w = await fakeWorkbench(t, options), caches = path.join(w.dir, '.t3/caches');
  fs.mkdirSync(caches, { recursive: true });
  for (const [name, value] of Object.entries(CACHES)) fs.writeFileSync(path.join(caches, `${name}.json`), JSON.stringify(value));
  w.file = path.join(w.dir, 'data/workbench/roles.json');
  fs.mkdirSync(path.dirname(w.file), { recursive: true });
  fs.writeFileSync(w.file, JSON.stringify({ version: 1, roles: ROLES }));
  w.job = (id, over = {}) => ({ id, task: '改一处', project: '/repo/p1', workflow: 'dev', standard: 'builtin', ...over });
  return w;
}

test('只换首选：备用照设置；备用和新首选是同一家，就由原来的首选当备用', () => {
  const r = mergePicks(ROLES, { impl: SOL });
  assert.deepEqual(r, { ...ROLES, impl: { first: SOL, backup: OPUS } });
  assert.deepEqual(mergePicks(ROLES, { impl: OLD }).impl, { first: OLD, backup: NEON });
  assert.deepEqual(mergePicks(ROLES, null), ROLES);
});

test('换了人的派单：两条工作流都把整份分工锁着带进去，设置文件一个字不动；没换的照旧不带', async t => {
  const w = await bench(t), before = fs.readFileSync(w.file, 'utf8');
  for (const workflow of ['dev', 'task']) assert.equal((await call(w, 'api/dispatch', w.job(`own-${workflow}`, { workflow, task: `改一处 ${workflow}`, picks: { impl: SOL } }))).status, 201);
  for (const x of inputs(w)) {
    assert.equal(x.rolesLocked, true);
    assert.deepEqual(x.roles, { ...ROLES, impl: { first: SOL, backup: OPUS } });
  }
  assert.equal(inputs(w).length, 2);
  await call(w, 'api/dispatch', w.job('plain', { task: '改另一处' }));
  assert.equal('roles' in inputs(w)[2] || 'rolesLocked' in inputs(w)[2], false);
  assert.equal(fs.readFileSync(w.file, 'utf8'), before);
});

test('选错当场拦下，什么都不派：自己审自己、型号不在清单、档位不对、环节不认识、设置坏了', async t => {
  const w = await bench(t);
  const bad = [
    [{ impl: OPUS, review: OPUS }, null], // 审查还有备用 Codex，能审，不拦
    [{ impl: { who: 'claude', model: 'claude-none' } }, /没有 claude-none/],
    [{ impl: { ...NEON, level: 'max' } }, /没有这个档位/],
    [{ impl: { who: 'nobody', model: 'x' } }, /首选没选好/],
    [{ merge: OPUS }, /没看懂/],
    ['claude', /没看懂/],
  ];
  for (const [picks, want] of bad) {
    const got = await call(w, 'api/roles/one', { picks });
    if (!want) { assert.equal(got.status, 200); assert.equal(got.one.crew.review, 'codex'); continue; }
    assert.ok(got.status >= 400, JSON.stringify(picks));
    assert.match(got.error.message, want);
    assert.ok((await call(w, 'api/dispatch', w.job('bad', { picks }))).status >= 400);
  }
  fs.writeFileSync(w.file, JSON.stringify({ version: 1, roles: { ...ROLES, review: { first: OPUS, backup: null } } }));
  assert.match((await call(w, 'api/dispatch', w.job('self', { picks: { impl: OPUS } }))).error.message, /自己不能审自己/);
  fs.writeFileSync(w.file, '{坏的');
  assert.match((await call(w, 'api/dispatch', w.job('broken', { picks: { impl: SOL } }))).error.message, /负责人设置用不了/);
  assert.equal(inputs(w).length, 0);
});

test('同一个编号换了人再派：不当成重复派单悄悄用旧的，说清楚；原样重试才算同一件', async t => {
  const first = await bench(t);
  await call(first, 'api/dispatch', first.job('same-1', { picks: { impl: SOL } }));
  const w = await bench(t, { done: [{ id: 'ran', project: '/repo/p1', run: { input: inputs(first)[0] } }] });
  const again = await call(w, 'api/dispatch', w.job('same-1', { picks: { impl: SOL } }));
  assert.ok(again.status < 300, JSON.stringify(again.error));
  assert.equal(again.run.runId, 'ran');
  for (const picks of [{ impl: OLD }, undefined]) {
    const got = await call(w, 'api/dispatch', w.job('same-1', { picks }));
    assert.equal(got.status, 409, JSON.stringify(got));
  }
  assert.equal(inputs(w).length, 0);
});

test('约好时间的一件：换的人存着，列表照换的人画，取消时还回来，到点开工真的带上', async t => {
  const w = await bench(t), from = new Date(Date.now() + 3_600_000).toISOString();
  const { item } = await call(w, 'api/booked', w.job('later', { from, picks: { impl: SOL } }));
  const [shown] = (await w.state()).booked;
  assert.deepEqual(shown.picks, { impl: SOL });
  assert.equal(shown.crew.impl, 'codex');
  assert.deepEqual((await call(w, `api/booked/${item.id}`, undefined, 'DELETE')).picks, { impl: SOL });
  const again = await call(w, 'api/booked', w.job('later-2', { from, picks: { impl: SOL } }));
  await call(w, `api/booked/${again.item.id}/start`, {});
  assert.equal(inputs(w).length, 1);
  assert.deepEqual(inputs(w)[0].roles.impl, { first: SOL, backup: OPUS });
  assert.equal(inputs(w)[0].rolesLocked, true);
});

test('约好以后又改了设置、两边合不上：那一件写明到点开不了，别的照样列出来，都取消得掉', async t => {
  const w = await bench(t), from = new Date(Date.now() + 3_600_000).toISOString();
  await call(w, 'api/booked', w.job('swap', { from, picks: { impl: OPUS } }));
  await call(w, 'api/booked', w.job('plain', { from, task: '改另一处' }));
  fs.writeFileSync(w.file, JSON.stringify({ version: 1, roles: { ...ROLES, review: { first: OPUS, backup: null } } }));
  const s = await w.state(), at = id => s.booked.find(x => x.id === id);
  assert.equal(s.errors.booked, undefined);
  assert.equal(s.booked.length, 2);
  assert.equal(at('swap').crew, null);
  assert.ok(at('swap').clash);
  assert.equal(at('plain').clash, undefined);
  // 设置文件坏了也一样：列得出来，写明原因
  fs.writeFileSync(w.file, '{');
  const broken = (await w.state()).booked;
  assert.equal(broken.length, 2);
  assert.ok(broken.find(x => x.id === 'swap').clash);
  assert.equal((await call(w, 'api/booked/swap', undefined, 'DELETE')).status, 200);
});

test('返修带着那一件换的人，不用现在的设置', async t => {
  const roles = { ...ROLES, impl: { first: SOL, backup: OPUS } };
  const w = await bench(t, { done: [{ id: 'mine', project: '/repo/p1', run: { input: { id: 'mine-1', task: '改一处', rolesLocked: true, roles } } }] });
  const got = await call(w, 'api/works/mine', { kind: 'sign', status: 'reject' });
  assert.equal(got.status, 200, JSON.stringify(got.error));
  assert.deepEqual([inputs(w)[0].rolesLocked, inputs(w)[0].roles], [true, roles]);
});

test('排夜班队列带不了换的人：说清楚，不悄悄丢掉', async t => {
  const w = await bench(t);
  const got = await call(w, 'api/host', w.job('queue-1', { picks: { impl: SOL } }));
  assert.equal(got.status, 409);
  assert.match(got.error.message, /换的人/);
  assert.equal(w.sent('set').length, 0);
});

test('成绩：算在第一次送审那一版是谁写的头上；同一轮重审以最后的结论为准；查不到型号的单独数', () => {
  const at = m => new Date(Date.UTC(2027, 0, 1, 0, m)).toISOString();
  const step = (name, m, who, threadId, verdict, status = 'completed') => ({ name, kind: 'agent', status, startedAt: at(m), endedAt: at(m + 1), who, threadId, result: verdict ? { verdict } : {} });
  const dev = (steps, workflow = 'paios-dev') => ({ run: { workflow }, steps, children: [] });
  const trees = [
    dev([step('impl-0', 0, 'claude', 'a'), step('review-0', 2, 'codex', 'r', 'pass')]),
    dev([step('impl-0', 0, 'antigravity', 'b', null, 'failed'), step('impl-1', 2, 'claude', 'a'), step('review-0', 4, 'codex', 'r', 'fix'), step('fix-0', 6, 'antigravity', 'b'), step('review-1', 8, 'codex', 'r', 'fix'), step('review-1-quota-wait-1', 10, 'codex', 'r', 'pass')]),
    dev([step('impl-0', 0, 'claude', 'a')]),
    // 退回以后补了一次证据：那一步写的 pass 不是审查结论
    dev([step('impl-0', 0, 'claude', 'a'), step('review-0', 2, 'codex', 'r', 'fix'), step('review-0-ev-0', 4, 'codex', 'r', 'pass')]),
    dev([step('impl-0', 0, 'claude', 'gone'), step('review-0', 2, 'codex', 'r', 'pass')]),
    { run: { workflow: 'paios-task' }, steps: [], children: [dev([step('impl-0', 0, 'antigravity', 'b'), step('review-0', 2, 'claude', 'r', 'fix')])] },
  ];
  assert.deepEqual(scoresOf(trees, () => ({ a: 'claude-opus-5-6', b: 'gemini-4-neon' })), {
    models: { 'claude-opus-5-6': { who: 'claude', n: 3, first: 1, back: 2 }, 'gemini-4-neon': { who: 'antigravity', n: 1, first: 0, back: 1 } }, unknown: 1,
  });
});

for (const [width, height] of SIZES) {
  test(`页面 ${width}：给这一件换人、换型号，图跟着变，派出去的真是换的人，下一件回到设置`, { skip }, async t => {
    const w = await bench(t), p = await openPage(t, { width, height }), before = fs.readFileSync(w.file, 'utf8');
    const who = () => p.run(`[...document.querySelectorAll('#wfViz .cap')].map(e => e.dataset.a).join(' ')`);
    const choose = (s, v) => p.run(`(() => { const e = document.querySelector(${JSON.stringify(s)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const write = async text => { await p.click('#ta'); await p.type(text); await p.click('#send'); await p.until('设置页', async () => await p.has('#s2.show') && await p.run(`!document.querySelector('#start').disabled`)); };
    await p.go(w.url);
    await write('改一处说明');
    assert.equal(await who(), 'antigravity claude sys sys');
    await p.click('#crewBtn');
    await p.until('选人', () => p.has('#crewPop.show'));
    assert.equal(await p.run(`document.querySelectorAll('#crewPop .cw-row').length`), 2, '一次做完没有拆解');
    assert.match(await p.text('.cw-score'), /还没有送审过的任务/, '没有数就写没有，不编');
    assert.ok(await p.run(`(() => { const r = document.querySelector('#crewPop').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`), '弹层没有出界');
    await p.click('[data-cw="impl-claude"]');
    await choose('[data-pick="impl-first-model"]', 'claude-opus-5-5');
    await choose('[data-pick="impl-first-level"]', 'max');
    await p.click('[data-cw-go]');
    await p.until('关上', async () => !await p.has('#crewPop.show'));
    await p.until('图跟着变', async () => await who() === 'claude claude sys sys');
    assert.equal(await p.text('#crewBtn'), '已换人');
    await p.click('#start');
    await p.until('派出去', () => inputs(w).length === 1);
    assert.deepEqual(inputs(w)[0].roles.impl, { first: OLD, backup: NEON });
    assert.equal(inputs(w)[0].rolesLocked, true);
    assert.equal(fs.readFileSync(w.file, 'utf8'), before, '设置没动');
    await p.until('离开设置页', async () => !await p.has('#s2.show'));
    await p.click('#navNew');
    await p.until('回首页', () => p.has('#s1:not(.done)'));
    await write('改另一处说明');
    assert.equal(await p.text('#crewBtn'), '换人');
    assert.equal(await who(), 'antigravity claude sys sys');
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：换了人又把任务改成另一件，换的人不带过去；只改几个字的照带。约好后合不上的，那一页说得清`, { skip }, async t => {
    const w = await bench(t), p = await openPage(t, { width, height });
    const write = async text => { await p.click('#ta'); await p.run(`document.querySelector('#ta').select()`); await p.type(text); await p.click('#send'); await p.until('设置页', async () => await p.has('#s2.show') && await p.run(`!document.querySelector('#start').disabled`)); };
    const back = async () => { await p.run(`document.querySelector('#backToStep1').click()`); await p.until('回首页', () => p.has('#s1:not(.done)')); };
    await p.go(w.url);
    await write('把导出按钮的说明改清楚');
    await p.click('#crewBtn');
    await p.until('选人', () => p.has('#crewPop.show'));
    await p.click('[data-cw="impl-codex"]');
    await p.click('[data-cw-go]');
    await p.until('换了', async () => await p.text('#crewBtn') === '已换人');
    await back();
    await write('把导出按钮的说明改清楚一点');
    assert.equal(await p.text('#crewBtn'), '已换人', '只改几个字，还是这一件');
    await back();
    await write('登录页加一个忘记密码的入口');
    await p.until('不带了', async () => await p.text('#crewBtn') === '换人');
    await p.click('#start');
    await p.until('派出去', () => inputs(w).length === 1);
    assert.equal('roles' in inputs(w)[0], false);
    await call(w, 'api/booked', w.job('swap', { from: new Date(Date.now() + 3_600_000).toISOString(), picks: { impl: OPUS } }));
    fs.writeFileSync(w.file, JSON.stringify({ version: 1, roles: { ...ROLES, review: { first: OPUS, backup: null } } }));
    await p.go(`${w.url}#/queue-swap`);
    await p.until('说明白', async () => /合不上.*到点开不了/.test(await p.text('#s3')));
    assert.ok(await p.has('[data-bk="cancel"]'));
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：选了没法审的，弹层里当场说，不关；点「照设置」就不换了`, { skip }, async t => {
    const w = await bench(t), p = await openPage(t, { width, height });
    fs.writeFileSync(w.file, JSON.stringify({ version: 1, roles: { ...ROLES, review: { first: OPUS, backup: null } } }));
    await p.go(w.url);
    await p.click('#ta');
    await p.type('拆成两步改说明');
    await p.click('#send');
    await p.until('设置页', async () => await p.has('#s2.show') && await p.run(`!document.querySelector('#start').disabled`));
    await p.click('.wfr[data-wf="task"]');
    await p.click('#crewBtn');
    await p.until('三个环节', async () => await p.run(`document.querySelectorAll('#crewPop.show .cw-row').length`) === 3);
    assert.ok(await p.run(`(() => { const r = document.querySelector('[data-cw-go]').getBoundingClientRect(), b = document.querySelector('#crewPop').getBoundingClientRect(); return r.bottom <= b.bottom && r.bottom <= innerHeight; })()`), '三个环节都列出来，按钮也不用滚就看得见');
    await p.click('[data-cw="impl-claude"]');
    await p.click('[data-cw-go]');
    await p.until('说清楚', async () => /自己不能审自己/.test(await p.text('.cw-no')));
    assert.ok(await p.has('#crewPop.show'));
    await p.click('[data-cw="impl-codex"]');
    await p.click('[data-cw-go]');
    await p.until('换好了', async () => await p.text('#crewBtn') === '已换人');
    await p.click('#crewBtn');
    await p.until('再打开', () => p.has('#crewPop.show [data-cw-reset]'));
    assert.equal(await p.run(`document.querySelector('[data-cw="impl-codex"]').getAttribute('aria-pressed')`), 'true', '记着刚才选的');
    await p.click('[data-cw-reset]');
    await p.until('照设置', async () => await p.text('#crewBtn') === '换人');
    await p.click('#start');
    await p.until('派出去', () => inputs(w).length === 1);
    assert.equal('roles' in inputs(w)[0], false);
    assert.deepEqual(p.errors, []);
  });
}
