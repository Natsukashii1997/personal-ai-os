import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, renameSync, existsSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createWorkbenchApi } from '../workbench/server.mjs';
import { postpaneKey } from '../workbench/postpane-key.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';
import { CHROME, openPage } from './helpers/chrome.mjs';

const fields = () => ({ id: randomUUID(), actor: 'codex', session: randomUUID(), question: '先扩展样本吗',
  facts: '只有一组记录', judgment: '先核对同类样本', condition: '提供反例' });
const lines = ['意见｜样本不同｜先对照同一条件｜缺基准', '意见｜有偏差｜补录异常｜无'];
const body = (exit = '成熟退出', conclusion = '通过', rows = lines) =>
  [...rows, '评审出口：' + exit, '', '结论：' + conclusion].join('\n');
function backText(title, text, round = 1) {
  const tail = text.split('\n').filter(Boolean).slice(-2).join('，');
  const full = `ChatGPT 对「${title}」的思维评审回信（第 ${round} 轮，${tail}）：\n\n${text}`;
  return [...full].length <= 600 ? full : [...full].slice(0, 600).join('') + '…';
}
const relay = (d, text = body()) => {
  const id = 'h1a11111111101', at = Date.parse(d.at) + 10;
  return { id, title: d.title, doer: d.actor, claudeSession: d.session, chatgptConversation: randomUUID(),
    cwd: '/不可展示的目录', status: 'closed', phase: 'ended', rounds: 1, createdAt: at, updatedAt: at + 20,
    steps: [{ kind: 'work', at }, { kind: 'ask', at: at + 1, text: d.brief, key: postpaneKey(d.brief), askedId: randomUUID() },
      { kind: 'reply', at: at + 2, key: randomUUID(), text, verdict: 'pass' },
      { kind: 'back', at: at + 3, delivery: 'started', prompt: id + '-b2', key: postpaneKey(text),
        text: backText(d.title, text) },
      { kind: 'end', at: at + 4 }] };
};
async function setup(t, prepared = true) {
  const w = await fakeWorkbench(t);
  const dir = join(w.dir, 'Library/Application Support/app.postpane.mac/chatgpt');
  const file = join(dir, 'handoffs.json'), dataDir = join(w.dir, 'data'), store = join(dataDir, 'workbench/thinking');
  mkdirSync(join(dir, 'replies'), { recursive: true });
  const write = (...all) => writeFileSync(file, JSON.stringify(all));
  write();
  const api = () => createWorkbenchApi({ homeDir: w.dir, dataDir, runT3: () => assert.fail('不得调用 T3') }).thinking;
  const form = fields(), inspect = () => api().inspect({ id: form.id });
  let item;
  if (prepared) {
    await api().prepare(form);
    item = (await inspect()).item;
  }
  return { w, dir, store, api, form, inspect, item, write };
}
const decisions = ({ source, item, revision }) => ({ id: item.id, revision, fingerprint: source.fingerprint, recommendation: '先补基准',
  choices: source.points.map(({ key }, i) => ({ key, action: i ? '不采纳' : '补证据', reason: '核对样本' + i, route: '原会话补齐' + i })) });

test('准备只落本地，回执丢失同号查重，旧窗口、日志损坏和客户端指定来源不放行', async t => {
  const { form, api, item, store, inspect } = await setup(t);
  assert.equal(item.brief.split('\n')[0], item.title);
  assert.ok(!item.brief.includes(item.session));
  await api().prepare({ ...form, title: '冒认', brief: '外来文本' });
  assert.equal((await api().list()).local.length, 1);
  await assert.rejects(api().prepare({ ...form, question: '重复号' }), { code: 'THINKING_CHANGED' });
  for (const patch of [{ actor: '其他' }, { session: '' }, { id: '../' }, { condition: '' }, { question: '换\n行' }])
    await assert.rejects(api().prepare({ ...form, ...patch }), { code: 'THINKING_INVALID' });
  assert.ok((await inspect()).source.missing);
  await assert.rejects(api().record({ id: form.id, points: lines, fingerprint: '伪造' }), { code: 'THINKING_CHANGED' });
  renameSync(join(store, '1.json'), join(store, '1.tmp'));
  await assert.rejects(inspect(), { code: 'THINKING_DAMAGED' });
});

test('逐条保存、重开、改判，旧去向可见但不沿用，两个窗口同时落笔只写一次', async t => {
  const { api, write, inspect, item, store } = await setup(t);
  const h = relay(item);
  write(h);
  const draft = decisions(await inspect());
  for (const choices of [[], draft.choices.slice(1), draft.choices.toReversed(), ...['key', 'reason', 'action', 'route'].map(k =>
    [{ ...draft.choices[0], [k]: '' }, draft.choices[1]])])
    await assert.rejects(api().record({ ...draft, choices }), { code: 'THINKING_INVALID' });
  const results = await Promise.allSettled([api().record(draft), api().record(draft)]);
  assert.deepEqual(results.map(r => r.reason?.code).filter(Boolean), ['THINKING_CHANGED']);
  assert.equal((await inspect()).last.decisions[0].argument, '样本不同');
  assert.equal(existsSync(join(store, '3.json')), false);
  const next = decisions(await inspect());
  next.choices[0].action = '采纳';
  await api().record(next);
  const changed = await inspect();
  assert.equal(changed.item.notes[0].decisions[0].action, '补证据');
  assert.equal(changed.last.decisions[0].action, '采纳');
  write(relay(item, body('成熟退出', '通过', ['意见｜新反证｜建议｜无'])));
  await assert.rejects(api().record(decisions(changed)), { code: 'THINKING_CHANGED' });
  assert.equal((await inspect()).last, undefined);
  write();
  assert.equal((await inspect()).item.notes.length, 2);
  assert.equal((await inspect()).last, undefined);
});

test('会话、发送、回信、转回、轮次和时间须同属一件，缺证据不外露未匹配的回信', async t => {
  const { item, inspect, write } = await setup(t);
  for (const alter of [h => h.doer = 'claude', h => h.claudeSession = randomUUID(), h => h.chatgptConversation = null,
    h => h.createdAt = 1, h => h.steps[1].text += '改成执行', h => h.steps[1].key = '0'.repeat(16),
    h => h.steps[1].askedId = '', h => h.steps[2].key = h.steps[1].askedId, h => h.steps[2].at -= 2,
    h => h.steps[3].prompt = '别的接力-b2', h => h.steps[3].delivery = 'failed', h => h.steps[3].text = '另一份回信',
    h => h.rounds = 2, h => h.steps.pop(), h => h.steps[2].verdict = 'revise', h => h.pending = {},
    h => h.steps[2].text = body('继续深化'), h => h.steps[2].text += '\n其余内容', h => h.steps.splice(2, 1)]) {
    const h = relay(item);
    alter(h); write(h);
    const r = await inspect();
    assert.ok(r.source.message && !r.source.points && !r.source.replies, alter.toString());
  }
  const h = relay(item);
  write(h, h);
  assert.equal((await inspect()).source.fingerprint, undefined);
  write(h, { ...h, title: '另一项' });
  assert.equal((await inspect()).source.fingerprint, undefined);
});

test('实际未发出、原卡重试、送达待回信、回传未确认与明确开始区分，不重开或修改驿窗', async t => {
  const { item, inspect, write, dir, w } = await setup(t);
  const h = relay(item);
  h.steps.splice(1, 0, { at: h.createdAt, kind: 'fail', cause: 'notOpened' });
  h.steps[4].prompt = h.id + '-b3';
  write({ ...h, steps: h.steps.slice(0, 2), status: 'failed', phase: 'failed' });
  assert.match((await inspect()).source.message, /打开失败/);
  write({ ...h, steps: h.steps.slice(0, 3), status: 'open', phase: 'working' });
  assert.ok((await inspect()).source.sent);
  h.steps[4].delivery = 'waiting';
  write(h);
  const pending = await inspect();
  assert.equal(pending.source.returned, false);
  assert.match(pending.source.message, /待核对/);
  h.steps[4].delivery = 'started';
  write(h);
  assert.equal((await inspect()).source.returned, true);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'handoffs.json'))), [h]);
  assert.deepEqual(w.log, []);
});

test('五种出口按末两行成对核对，接力结束不等于采纳，正文格式不完整只读', async t => {
  const { item, inspect, write } = await setup(t);
  for (const [exit, conclusion, verdict] of [['成熟退出', '通过', 'pass'], ['继续深化', '需修改', 'revise'],
    ['证据不足暂停', '需修改', 'revise'], ['转其他路径', '通过', 'pass'], ['决策升级', '交常浩裁决', null]]) {
    const h = relay(item, body(exit, conclusion));
    h.steps[2].verdict = verdict;
    write(h);
    const result = await inspect();
    assert.equal(result.source.exit, exit);
    assert.equal(result.source.points.length, 2);
    assert.equal(result.last, undefined);
  }
  write(relay(item, body('成熟退出', '通过', [...lines, '另有一条未分栏的反例'])));
  const r = await inspect();
  assert.deepEqual(r.source.points, []);
  assert.match(r.source.replies[0].text, /未分栏/);
});

test('历史只按唯一编号和轮次对账，长回信查真实归档及后缀，不接受同前缀、歧义或链接', async t => {
  const { w, dir, item, api, write } = await setup(t);
  // 从 Rust DefaultHasher 独立计算，覆盖末块刚好填满、跨块和 Unicode。
  assert.equal(postpaneKey('1234567'), 'b9a4f30e757fe044');
  assert.equal(postpaneKey('12345678'), '40cc4e544a5af2cd');
  assert.equal(postpaneKey('意见｜反例🧭'), 'cfcf43bab2ad11da');
  const ledger = join(w.dir, 'Documents/ChatGPT/个人/work/agent-kit/协同');
  mkdirSync(ledger, { recursive: true });
  const text = body('继续深化', '需修改', ['长意见'.repeat(210)]);
  const h = relay(item, text);
  h.steps[2].text = [...text].slice(0, 600).join('') + '…';
  h.steps[2].verdict = 'revise';
  write(h);
  const id = 'R-20260501-01', entry = { run_id: id, mode: 'MA-01', kind: '真实', title: item.title, exit: '继续深化', rounds: 1, handoffs: [h.id], baseline: '/不可展示的目录' };
  const log = join(ledger, 'runs.jsonl');
  const save = (...rows) => writeFileSync(log, rows.map(x => JSON.stringify(x)).join('\n'));
  save(entry, { ...entry, kind: '演练', title: '演练不能展示' }, { ...entry, mode: 'MA-02' });
  assert.equal((await api().list()).past.length, 1);
  const inspect = () => api().inspect({ id });
  const file = join(dir, 'replies', h.id + '-01-' + postpaneKey(text).slice(0, 8) + '.md');
  assert.ok((await inspect()).source.message);
  writeFileSync(file, text);
  const ok = await inspect();
  assert.equal(ok.source.exit, '继续深化');
  assert.ok(!JSON.stringify(ok).includes('不可展示的目录'));
  await assert.rejects(api().record({ id }), { code: 'THINKING_CHANGED' });
  writeFileSync(file, text.replace('评审出口', '新\n评审出口'));
  assert.ok((await inspect()).source.message);
  writeFileSync(file, text);
  const other = join(dir, 'replies', h.id + '-01-11111111.md');
  symlinkSync(file, other);
  assert.ok((await inspect()).source.message);
  renameSync(file, file + '.bak');
  assert.ok((await inspect()).source.message);
  writeFileSync(file, text);
  save({ ...entry, exit: '成熟退出' });
  assert.ok((await inspect()).source.message);
  save(entry, entry);
  assert.ok((await inspect()).warning);
});

test('原会话补证后恢复同一题，保留全部意见和稳定身份，拒绝中途偷换问题', async t => {
  const { item, inspect, write, api } = await setup(t);
  const h = relay(item, body('证据不足暂停', '需修改'));
  h.status = 'open'; h.phase = 'returned';
  h.steps[2].verdict = 'revise';
  h.steps[3].delivery = 'waiting';
  h.steps[4] = { kind: 'stop', at: h.createdAt + 4, auto: true };
  write(h);
  const first = await inspect();
  assert.ok(first.source.paused);
  await api().record(decisions(first));
  h.steps[3].delivery = 'started';
  write(h);
  assert.equal((await inspect()).last.decisions.length, 2);
  const text = body('成熟退出', '通过', ['意见｜已复核｜保留跟进｜无']);
  const ask = item.title + '\n补充证据';
  const tag = `【驿窗送审 ${h.id}~send1234】\n`;
  const at = h.createdAt + 6;
  h.steps.push({ kind: 'resume', auto: true, at }, { kind: 'work', at },
    { kind: 'ask', at, askedId: randomUUID(), text: tag + ask, key: postpaneKey(ask) },
    { kind: 'reply', at, key: randomUUID(), text, verdict: 'pass' },
    { kind: 'back', at, delivery: 'started', prompt: h.id + '-b8', text: backText(h.title, text, 2) },
    { kind: 'end', at });
  h.rounds = 3; h.phase = 'ended'; h.status = 'closed';
  write(h);
  const second = await inspect();
  assert.deepEqual(second.source.points.map(x => x.round), [1, 1, 2]);
  assert.equal(second.source.points[0].key, first.source.points[0].key);
  assert.equal(second.last, undefined);
  assert.equal(second.item.notes.length, 1);
  const draft = decisions(second);
  await assert.rejects(api().record({ ...draft, choices: draft.choices.slice(-1) }), { code: 'THINKING_INVALID' });
  h.steps[7].text = tag + '另一题\n另附证据';
  h.steps[7].key = postpaneKey('另一题\n另附证据');
  write(h);
  assert.equal((await inspect()).source.replies, undefined);
  await assert.rejects(api().record(draft), { code: 'THINKING_CHANGED' });
});

test('只补末两行与 Claude 唤醒均不计第二轮，不把被拦下的转回认作收口', async t => {
  const { item, inspect, write, api } = await setup(t);
  const other = { ...fields(), actor: 'claude' };
  await api().prepare(other);
  const h = relay((await api().inspect(other)).item);
  delete h.doer;
  const at = h.createdAt + 3, text = lines.join('\n'), tail = '评审出口：成熟退出\n结论：通过';
  h.steps[2].text = text;
  h.steps[3].text = backText(h.title, text + '\n\n（驿窗请 ChatGPT 补写的末尾几行）\n' + tail);
  h.steps[3].prompt = h.id + '-b4';
  h.steps.splice(3, 0, { kind: 'format', at, askedId: randomUUID() },
    { kind: 'reply', at, text: tail, key: randomUUID(), verdict: 'pass' });
  h.steps.splice(6, 0, { kind: 'wake', at, auto: true });
  write(h);
  const r = (await api().inspect(other)).source;
  assert.equal(r.rounds, 1);
  assert.equal(r.points.length, 2);
  assert.equal(r.replies[0].correction, tail);
  assert.equal((await inspect()).source.replies, undefined);
  h.steps[5].text = `ChatGPT 对「${item.title}」的评审意见（第 1 轮）：\n\n${text}`;
  write(h);
  assert.equal((await api().inspect(other)).source.replies, undefined);
});

for (const [width, height] of [[1440, 900], [1280, 800]]) test(`Chrome ${width}：由设置准备交接、核对回信、记录每项取舍与重开，开发草稿不变`, { skip: !CHROME }, async t => {
  const { w, api, write, form } = await setup(t, false);
  const p = await openPage(t, { width, height });
  const click = name => p.click(`#standards [data-do="${name}"]`);
  const fill = async (name, value) => { await p.click(`#standards [name="${name}"]`); await p.type(value); };
  const side = async () => {
    await p.go(w.url);
    await p.mouse('mouseMoved', { x: 50, y: 450 });
    await p.click('#navSettings');
    await p.until('打开版本', () => p.has('#standards[open] .std-list'));
  };
  await side();
  await click('new');
  await fill('name', '保留的版本草稿');
  await click('thinking');
  await p.until('准备评审', () => p.has('[name="judgment"]'));
  await p.click('[data-kind="dev"]');
  assert.equal(await p.value('[name="name"]'), '保留的版本草稿');
  await click('thinking');
  for (const k of ['question', 'facts', 'judgment', 'condition', 'session']) await fill(k, form[k]);
  await click('prepare');
  await p.until('没有自动派发', () => p.has('[data-do="copy"]'));
  const [{ id }] = (await api().list()).local;
  const { item } = await api().inspect({ id });
  assert.equal(item.question, form.question);
  const h = relay(item, body('成熟退出', '通过', [lines[0], '意见｜<img src=x>｜不当作界面｜无']));
  write(h);
  await click('read');
  await p.until('回信', () => p.has('[data-do="record"]'));
  assert.equal(await p.has('#standards .std-main img'), false);
  await click('record');
  await p.until('不能漏记', async () => !!await p.text('.std-message.error'));
  for (const i of [0, 1]) {
    await p.click(`[data-point="${i}"] [data-choice="${i ? '不采纳' : '采纳'}"]`);
    await fill('reason' + i, '对照证据' + i);
    await fill('route' + i, '处理去向' + i);
  }
  await fill('recommendation', '先补基准');
  await click('record');
  await p.until('保存取舍', async () => (await p.text('.std-message')).includes('已保存'));
  await click('close');
  await side();
  await click('thinking');
  await p.click('[data-case]');
  await p.until('恢复取舍', () => p.has('[name=route1]'));
  assert.equal(await p.value('[name=route1]'), '处理去向1');
  assert.ok(await p.has('[data-point="0"] [data-choice="采纳"][aria-pressed=true]'));
  assert.equal(await p.value('[name=recommendation]'), '先补基准');
  assert.ok(await p.run('Array.from(document.querySelectorAll("#standards,.std-main, .std-tabs")).every(e=>e.scrollWidth<=e.clientWidth)'));
  assert.deepEqual(w.log, []);
  assert.deepEqual(w.feishu, []);
  assert.deepEqual(p.errors, []);
});

test('原会话明确重发：仅排除草稿保护已证实未发送的一次尝试，其他同题冲突都停下', async t => {
  const { item, inspect, write, api } = await setup(t);
  const h = relay(item), at = Date.parse(item.at);
  const old = { id: 'h1a11111111100', status: 'failed', phase: 'failed', rounds: 0, attempt: 0,
    title: item.title, doer: item.actor, claudeSession: item.session, brief: item.brief, chatgptConversation: null,
    createdAt: at, updatedAt: at + 2, steps: [{ kind: 'work', at }, { kind: 'fail', cause: 'notOpened', at: at + 1 }],
    error: 'ChatGPT 输入框里有你没发出的字，驿窗没有动它，这段话没有发送。请先把那段字发出或删掉，再重试。' };
  write(h, old);
  const ok = await inspect();
  assert.equal(ok.source.handoff, h.id);
  assert.deepEqual(ok.source.unsent, [old.id]);
  assert.equal(ok.source.rounds, 1);
  assert.equal(ok.source.points.length, 2);
  for (const patch of [{ id: h.id }, { claudeSession: randomUUID() }, { doer: 'claude' }, { brief: item.brief + '改' },
    { error: '打开超时，无法确认是否已发送' }, { chatgptConversation: randomUUID() }, { attempt: 1 }, { rounds: 1 },
    { pending: {} }, { updatedAt: h.createdAt + 1 }, { steps: [...old.steps, h.steps[1]] }]) {
    write({ ...old, ...patch }, h);
    assert.equal((await inspect()).source.points, undefined, JSON.stringify(patch));
    await assert.rejects(api().record(decisions(ok)), { code: 'THINKING_CHANGED' });
  }
  write(h, { ...old, id: 'h1a11111111102' }, old);
  assert.equal((await inspect()).source.points, undefined);
  write(old, h);
  assert.equal((await api().record(decisions(ok))).last.handoff, h.id);
});

test('正在回答的阶段时间可早于宿主写入提问的时刻，不据此判完成或接受尚未发生的派发', async t => {
  const { item, write, inspect } = await setup(t);
  const h = relay(item);
  h.status = 'open'; h.phase = 'working'; h.rounds = 0;
  h.steps = h.steps.slice(0, 2);
  h.updatedAt = h.phaseAt = h.createdAt;
  h.steps[1].at = h.createdAt + 9;
  await new Promise(resolve => setTimeout(resolve, 25));
  write(h);
  const r = (await inspect()).source;
  assert.equal(r.sent, true);
  assert.equal(r.exit, undefined);
  h.steps[1].at = Date.now() + 100000;
  write(h);
  assert.equal((await inspect()).source.sent, undefined);
});
