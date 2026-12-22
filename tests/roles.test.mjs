// 负责人页签（#161）：页面选好、保存成文件、工作流开工读到的就是它。服务是真的，T3 和执行方是假的，只能算「替身通过」。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRoles } from '../scripts/paios-lib.mjs';
import { DEFAULTS, FALLBACK, ORDER, defaultRoles, peopleOf } from '../workbench/roles.mjs';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { loadWorkflows } from './helpers/fake-t3.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';

const FILE = fileURLToPath(new URL('../workflows/paios.ts', import.meta.url));
const option = (id, levels) => ({ optionDescriptors: [{ id, options: levels.map(x => ({ id: x })) }] });
const FIVE = ['low', 'medium', 'high', 'xhigh', 'max'];
// 照 2026-12-22 本机 T3 的清单抄的形状：多出来的档位、混进 Antigravity 的 Claude 模型、没有档位的模型都在
const CACHES = {
  claudeAgent: { status: 'ready', models: [{ slug: 'claude-opus-5-6', name: 'Claude Opus 5.6', capabilities: option('effort', [...FIVE, 'ultrathink']) }, { slug: 'claude-opus-5-5', name: 'Claude Opus 5.5', capabilities: option('effort', FIVE) }, { slug: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', capabilities: option('thinking', []) }] },
  codex: { status: 'error', models: [{ slug: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', capabilities: option('reasoningEffort', [...FIVE, 'ultra']) }, { slug: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', capabilities: option('reasoningEffort', FIVE) }] },
  antigravity: { status: 'ready', models: [{ slug: 'gemini-4-neon', name: 'Gemini 4 Neon', capabilities: option('thought_level', FIVE.slice(0, 4)) }, { slug: 'gemini-4-carbon', name: 'Gemini 4 Carbon', capabilities: option('thought_level', FIVE.slice(0, 3)) }, { slug: 'claude-opus-5-5', name: 'Claude Opus 5.5', capabilities: option('thought_level', FIVE.slice(0, 3)) }] },
};
const CLAUDE = { who: 'claude', model: 'claude-opus-5-6', level: 'high' };
const CODEX = { who: 'codex', model: 'gpt-6.2-sol', level: 'high' };
const AGY = { who: 'antigravity', model: 'gemini-4-neon', level: 'xhigh' };
const ROLES = { plan: { first: CLAUDE, backup: AGY }, impl: { first: AGY, backup: null }, review: { first: CLAUDE, backup: CODEX } };

async function bench(t) {
  const w = await fakeWorkbench(t);
  const dir = join(w.dir, '.t3/caches');
  fs.mkdirSync(dir, { recursive: true });
  w.cache = (name, value) => fs.writeFileSync(join(dir, `${name}.json`), JSON.stringify(value));
  for (const [name, value] of Object.entries(CACHES)) w.cache(name, value);
  w.file = join(w.dir, 'data/workbench/roles.json');
  w.put = text => { fs.mkdirSync(dirname(w.file), { recursive: true }); fs.writeFileSync(w.file, text); };
  w.saved = () => JSON.parse(fs.readFileSync(w.file, 'utf8')).roles;
  w.get = async () => (await fetch(`${w.url}api/roles`)).json();
  w.post = async body => (await fetch(`${w.url}api/roles`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  return w;
}

test('默认分工和工作流里写死的一致：模型、替补、审查顺序逐项对账', () => {
  const src = fs.readFileSync(FILE, 'utf8');
  for (const [who, x] of Object.entries(DEFAULTS)) {
    const line = src.match(new RegExp(`^  ${who}: \\{.*\\},$`, 'm'))[0];
    assert.ok(line.includes(`model: "${x.model}"`), line);
    assert.equal(line.match(/value: "(\w+)"/)?.[1], x.level, line);
  }
  const fallback = src.match(/const IMPL_FALLBACK: .*= \{ (.*) \};/)[1];
  assert.deepEqual(Object.fromEntries(fallback.split(', ').map(x => x.replaceAll('"', '').split(': '))), FALLBACK);
  assert.deepEqual(JSON.parse(src.match(/const REVIEW_ORDER: Who\[\] = (\[.*\]);/)[1]), ORDER);
  // 写代码的不审自己：谁写都不会把他列进审查；默认值本身能通过工作流的校验
  for (const writer of ORDER) {
    const roles = defaultRoles(writer);
    assert.ok(![roles.review.first.who, roles.review.backup.who].includes(writer));
    assert.equal(parseRoles(JSON.stringify({ version: 1, roles })).why, '');
  }
});

test('模型清单：只留五种档位，Antigravity 只列 Gemini，连不上和读不到分得清', () => {
  const claude = peopleOf('claude', CACHES.claudeAgent);
  assert.deepEqual(claude.models[0], { id: 'claude-opus-5-6', name: 'Opus 5.6', levels: FIVE });
  assert.deepEqual(claude.models[2].levels, []);
  const codex = peopleOf('codex', CACHES.codex);
  assert.deepEqual([codex.ready, codex.models[0].name, codex.models[0].levels], [false, 'GPT-6.3 Astra', FIVE]);
  assert.deepEqual(peopleOf('antigravity', CACHES.antigravity).models.map(m => m.id), ['gemini-4-neon', 'gemini-4-carbon']);
  for (const broken of [null, {}, { models: 'x' }, { status: 'ready', models: [null, { name: '没有编号' }] }]) assert.deepEqual(peopleOf('codex', broken).models, []);
});

test('没设置过时给出默认分工且不写文件；保存后只有本人可读，工作流的校验认得', async t => {
  const w = await bench(t), a = await w.get();
  assert.deepEqual([a.saved, a.problem, a.revision], [false, '', 'none']);
  assert.deepEqual(a.roles, defaultRoles('claude'));
  assert.equal(fs.existsSync(w.file), false);
  const b = await w.post({ revision: a.revision, roles: ROLES });
  assert.deepEqual([b.saved, b.roles], [true, ROLES]);
  assert.equal(fs.statSync(w.file).mode & 0o777, 0o600);
  assert.deepEqual(parseRoles(fs.readFileSync(w.file, 'utf8')).roles, ROLES);
  assert.deepEqual(fs.readdirSync(dirname(w.file)).filter(x => x.includes('roles')), ['roles.json']);
});

test('两个窗口同时改：后保存的被拦下，不盖掉先保存的；拿到新版本号后可以再存', async t => {
  const w = await bench(t), { revision } = await w.get();
  const other = { ...ROLES, plan: { first: CODEX, backup: null } };
  const both = await Promise.all([w.post({ revision, roles: ROLES }), w.post({ revision, roles: other })]);
  assert.deepEqual(both.map(x => x.ok), [true, false]);
  assert.equal(both[1].error.code, 'ROLES_CHANGED');
  assert.deepEqual(w.saved(), ROLES);
  assert.equal((await w.post({ revision: both[0].revision, roles: other })).ok, true);
  assert.deepEqual(w.saved(), other);
});

test('选不成的都拦下，原文件一个字不动', async t => {
  const w = await bench(t);
  const { revision } = await w.post({ revision: 'none', roles: ROLES }), before = fs.readFileSync(w.file, 'utf8');
  const bad = [
    [undefined, /格式不认识/],
    [{ ...ROLES, review: { first: AGY, backup: null } }, /写代码的首选和审查只选了同一个型号（Antigravity gemini-4-neon），自己不能审自己/],
    [{ ...ROLES, plan: { first: CLAUDE, backup: CLAUDE } }, /首选和备用是同一家/],
    // 名字包成数组也不行：不然同一家既写又审查不出来
    [{ ...ROLES, impl: { first: { ...CLAUDE, who: ['claude'] }, backup: null }, review: { first: CLAUDE, backup: null } }, /「写代码」的首选没选好/],
    [{ ...ROLES, plan: { first: { ...CLAUDE, model: 'claude-none' }, backup: null } }, /Claude 现在没有 claude-none 这个模型/],
    [{ ...ROLES, impl: { first: { ...AGY, model: 'claude-opus-5-5' }, backup: null } }, /Antigravity 现在没有/],
    [{ ...ROLES, impl: { first: { ...AGY, model: 'gemini-4-carbon' }, backup: null } }, /Gemini 4 Carbon 没有这个档位/],
  ];
  for (const [roles, message] of bad) assert.match((await w.post({ revision, roles })).error.message, message);
  assert.equal(fs.readFileSync(w.file, 'utf8'), before);
  // 清单一时读不到：原来存着的照样留得住，只有新换的才要在清单里
  w.cache('antigravity', {});
  const next = { ...ROLES, plan: { first: CLAUDE, backup: null } };
  assert.equal((await w.post({ revision, roles: next })).ok, true);
  assert.deepEqual(w.saved(), next);
});

test('文件损坏：说明原因、显示默认分工，重新保存就好', async t => {
  const w = await bench(t);
  w.put('{"version":1,');
  const a = await w.get();
  assert.deepEqual([a.saved, a.problem], [false, '内容不完整']);
  assert.deepEqual(a.roles, defaultRoles('claude'));
  assert.equal((await w.post({ revision: 'none', roles: ROLES })).error.code, 'ROLES_CHANGED');
  assert.equal((await w.post({ revision: a.revision, roles: ROLES })).ok, true);
  assert.deepEqual((await w.get()).problem, '');
  // 坏了又赶上读不到清单：按显示的默认分工重新保存也要成
  w.put('坏的');
  for (const name of Object.keys(CACHES)) w.cache(name, {});
  const b = await w.get();
  assert.equal((await w.post({ revision: b.revision, roles: b.roles })).ok, true);
});

// 用这份文件真跑一遍工作流，返回派了谁、哪个模型、什么档位
async function dispatched(text) {
  const PR = 'https://github.com/o/r/pull/7', A = 'a'.repeat(40), sent = [];
  let state = 'OPEN';
  const ok = out => ({ code: 0, out });
  const wf = loadWorkflows(FILE, {
    exists: p => p.endsWith('/workbench/roles.json'), readFile: p => (p.endsWith('/workbench/roles.json') ? text : 'x'), writeFile() {},
    DatabaseSync: class { prepare() { return { get: () => undefined }; } close() {} },
    sh: (_cmd, args) => {
      const a = args.join(' ');
      if (a.includes('remote get-url')) return ok('https://github.com/o/r.git\n');
      if (a.startsWith('pr view') && a.includes('url,state,baseRefName')) return ok(JSON.stringify({ url: PR, state, baseRefName: 'main', headRefName: 'paios/t1', headRefOid: A, isCrossRepository: false, mergeCommit: state === 'MERGED' ? { oid: 'c'.repeat(40) } : null }));
      if (a.startsWith('pr view')) return ok(`${'c'.repeat(40)}\n`);
      if (a.startsWith('pr list')) return ok('[]');
      if (a.includes('/compare/main...')) return ok('diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-1\n+2\n');
      if (a.includes('check-runs')) return ok('{"s":"completed","c":"success"}\n');
      if (a.includes('/status')) return ok('{"state":"success","total":0}');
      if (a.includes('merge_act.py auto')) { state = 'MERGED'; return ok('merged'); }
      return { code: 1, out: a };
    },
    agent: async (name, { model }) => {
      sent.push([name, model.instanceId, model.model, model.options?.[0]?.id, model.options?.[0]?.value]);
      return { outcome: 'done', value: name.startsWith('impl') ? { prUrl: PR, summary: '做完了', blocked: '' } : { verdict: 'pass', issues: [], summary: '通过' } };
    },
    prWait: async () => ({ state: 'open', checks: 'passing' }),
  }, new Map());
  await wf.run('paios-dev', { project: '/p', task: '修一处', id: 't1', implementer: 'claude' });
  return sent;
}

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
for (const [width, height] of [[1440, 900], [1280, 800]]) test(`浏览器 ${width}：换人、换模型档位、保存，工作流开工用的就是新设置`, { skip }, async t => {
  const w = await bench(t), p = await openPage(t, { width, height });
  const role = x => p.click(`#standards [data-role="${x}"]`);
  const act = x => p.click(`#standards [data-do="${x}"]`);
  const pick = (id, v) => p.run(`(() => { const e = document.querySelector('#standards [data-pick="${id}"]'); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const has = text => p.until(text, async () => (await p.text('#standards')).includes(text));
  const off = () => p.run(`document.querySelector('#standards [data-do="save-roles"]').disabled`);
  // 弹窗、正文、每一行都不许横向溢出；底栏要整条露在弹窗里
  const fits = () => p.run(`(() => { const d = document.querySelector('#standards'), box = d.getBoundingClientRect(), foot = d.querySelector('footer').getBoundingClientRect();
    return [d, ...d.querySelectorAll('.std-main,.role-row,.role-row>div,.role-who,header')].every(e => e.scrollWidth <= e.clientWidth) && foot.bottom <= box.bottom + 1 && box.left >= 0 && box.right <= innerWidth; })()`);
  await p.go(w.url);
  await p.mouse('mouseMoved', { x: 50, y: 450 });
  await p.click('#navSettings');
  await p.until('打开设置', () => p.has('#standards[open]'));
  await act('roles');
  await has('还没设置过');
  await has('连不上');
  assert.deepEqual(await p.run(`[...document.querySelectorAll('#standards .std-tabs button')].map(b => b.textContent)`), ['一次做完', '分步推进', '负责人', '思维评审', '日夜接力']);
  assert.ok(await fits());

  await role('impl-first-antigravity');
  await has('Antigravity');
  assert.equal(await p.value('[data-pick="impl-first-model"]'), 'gemini-4-neon');
  // 备用原来是 Antigravity，被提成首选后备用清空，也不能再选他当备用
  assert.equal(await p.run(`document.querySelector('[data-role="impl-backup-antigravity"]').disabled`), true);
  await role('review-first-antigravity');
  await role('review-backup-');
  await has('Antigravity Gemini 4 Neon 写的代码不能自己审');
  assert.equal(await off(), true);
  // 同一家换个型号就能审，能保存
  await pick('review-first-model', 'gemini-4-carbon');
  await p.until('不再提示', async () => !(await p.text('#standards')).includes('不能自己审'));
  assert.equal(await off(), false);
  await pick('review-first-model', 'gemini-4-neon');
  await role('review-backup-codex');
  await has('平时会直接由备用 Codex 来审');
  await role('review-first-codex');
  await role('impl-backup-codex');
  await has('没人能审，会停下等你');
  assert.equal(await off(), false);
  assert.ok(await fits());
  await role('impl-backup-');
  await role('review-first-claude');
  await role('review-backup-codex');
  await pick('impl-first-level', 'xhigh');
  // 换成没有「很高」的模型，档位落到有的那一档；换成没有档位的模型就不显示档位
  await pick('impl-first-model', 'gemini-4-carbon');
  assert.equal(await p.value('[data-pick="impl-first-level"]'), 'high');
  await pick('review-first-model', 'claude-haiku-4-5');
  assert.equal(await p.has('[data-pick="review-first-level"]'), false);
  await pick('review-first-model', 'claude-opus-5-6');
  assert.equal(fs.existsSync(w.file), false, '没点保存就不能写文件');

  // 切到别的页签再回来，没保存的选法还在
  await act('thinking');
  await act('roles');
  await has('每个环节交给谁');
  assert.equal(await p.value('[data-pick="impl-first-model"]'), 'gemini-4-carbon');
  await act('save-roles');
  await has('已保存，下一次派活按这个来');
  assert.ok(await fits());
  assert.deepEqual(w.saved().impl, { first: { who: 'antigravity', model: 'gemini-4-carbon', level: 'high' }, backup: null });
  assert.deepEqual(await dispatched(fs.readFileSync(w.file, 'utf8')), [
    ['impl-0', 'antigravity', 'gemini-4-carbon', 'thought_level', 'high'],
    ['review-0-0', 'claudeAgent', 'claude-opus-5-6', 'effort', 'high'],
  ]);

  // 别的窗口先存了一份：这次不写，说清楚，由他选
  const mine = w.saved(), { revision } = await w.get();
  await w.post({ revision, roles: ROLES });
  await role('plan-first-codex');
  await act('save-roles');
  await has('别的窗口刚改过，这次没有保存');
  assert.ok(await fits());
  assert.deepEqual(w.saved(), ROLES);
  await act('undo');
  assert.equal(await p.value('[data-pick="impl-first-level"]'), 'xhigh');
  await role('plan-first-codex');
  await act('undo');
  assert.equal(await p.has('[data-do="undo"]'), false);
  assert.notDeepEqual(w.saved(), mine);

  // 切走期间别处存了一份：回来时没保存的选法还在，并说一声
  await role('plan-first-codex');
  await act('thinking');
  await w.post({ revision: (await w.get()).revision, roles: mine });
  await act('roles');
  await has('这里没保存的还在');
  assert.equal(await p.run(`document.querySelector('[data-role="plan-first-codex"]').getAttribute('aria-pressed')`), 'true');
  await act('undo');
  assert.equal(await p.value('[data-pick="impl-first-model"]'), mine.impl.first.model);

  // 保存途中又改了档位：存进去的是点保存那一刻的，后改的留在页面上等下次保存
  await role('plan-first-codex');
  await p.run(`(() => { const real = window.fetch; window.fetch = async (...a) => { await new Promise(r => { window.letGo = r; }); window.fetch = real; return real(...a); }; })()`);
  await act('save-roles');
  await p.until('保存在途', () => p.run('Boolean(window.letGo)'));
  await pick('plan-first-level', 'low');
  await p.run('window.letGo()');
  await has('已保存');
  assert.equal(await p.value('[data-pick="plan-first-level"]'), 'low');
  assert.equal(w.saved().plan.first.level, 'high');
  assert.equal(await p.has('[data-do="undo"]'), true);

  // 文件坏了：写明原因，保存一次就恢复
  w.put('坏的');
  await act('close');
  await p.mouse('mouseMoved', { x: 50, y: 450 });
  await p.click('#navSettings');
  await act('roles');
  await has('负责人设置用不了（内容不完整）');
  assert.ok(await fits());
  await act('save-roles');
  await has('已保存');
  assert.deepEqual(w.saved(), defaultRoles('claude'));
  assert.deepEqual(p.errors, []);
});

// #166：两件事撞在一起时，损坏原因不能被「别的窗口刚改过」盖住；只有一件时文案一个字不变
for (const [width, height] of [[1440, 900], [1280, 800]]) test(`浏览器 ${width}：有没保存的改动时设置文件坏了，原因和「没保存的还在」一起写出来`, { skip }, async t => {
  const w = await bench(t), p = await openPage(t, { width, height });
  const act = x => p.click(`#standards [data-do="${x}"]`);
  const pickCodex = () => p.click('#standards [data-role="plan-first-codex"]');
  const planned = who => p.run(`document.querySelector('[data-role="plan-first-${who}"]').getAttribute('aria-pressed') === 'true'`);
  const notice = () => p.text('#standards .std-message');
  const shows = text => p.until(text, async () => (await notice()) === text);
  // 整条露在弹窗里、没有哪一层横向溢出，颜色是出错的那种
  const whole = () => p.run(`(() => { const d = document.querySelector('#standards'), m = d.querySelector('.std-message'), box = d.getBoundingClientRect(), r = m.getBoundingClientRect();
    return [document.documentElement, d, m, m.parentElement].every(e => e.scrollWidth <= e.clientWidth) && m.scrollHeight <= m.clientHeight && r.height > 0 && r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom && m.classList.contains('error'); })()`);
  const away = async change => { await act('thinking'); await change(); await act('roles'); };
  const BOTH = '负责人设置用不了（内容不完整），派活会停下。这里没保存的还在，点「保存」用这里选的，点「撤销改动」回到默认分工。';
  const BROKEN = '负责人设置用不了（内容不完整），派活会停下。下面是默认分工，选好后重新保存。';
  await w.post({ revision: 'none', roles: ROLES });
  await p.go(w.url);
  await p.mouse('mouseMoved', { x: 50, y: 450 });
  await p.click('#navSettings');
  await p.until('打开设置', () => p.has('#standards[open]'));
  await act('roles');

  // 切走期间文件坏了，没保存的选法还在
  await pickCodex();
  await away(() => w.put('坏的'));
  await shows(BOTH);
  assert.ok(await whole());
  assert.equal(await planned('codex'), true);
  // 撤销回到默认分工，只剩损坏这一件事，照原来的说法
  await act('undo');
  await shows(BROKEN);
  assert.equal(await planned('claude'), true);
  assert.ok(await whole());

  // 点保存时才发现文件又变了而且是坏的：同样两句都写；再点一次就存进去
  await pickCodex();
  w.put('又坏了');
  await act('save-roles');
  await shows(BOTH);
  assert.ok(await whole());
  await act('save-roles');
  await shows('已保存，下一次派活按这个来。');
  assert.equal(w.saved().plan.first.who, 'codex');

  // 只是别处存过、文件没坏：照原来的说法
  await p.click('#standards [data-role="plan-first-claude"]');
  await away(async () => w.post({ revision: (await w.get()).revision, roles: ROLES }));
  await shows('别的窗口刚改过，这里没保存的还在。点「保存」用这里选的，点「撤销改动」用那一份。');
  assert.deepEqual(p.errors, []);
});
