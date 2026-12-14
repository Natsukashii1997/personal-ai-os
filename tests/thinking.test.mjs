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
      { kind: 'back', at: at + 3, delivery: 'started', prompt: id + '-b2', key: postpaneKey(backText(d.title, text)),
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
  const api = () => createWorkbenchApi({ homeDir: w.dir, dataDir, now: () => new Date(Date.now() - 1000), runT3: () => assert.fail('不得调用 T3') }).thinking;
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
  write({ ...h, rounds: 0, steps: h.steps.slice(0, 3), status: 'open', phase: 'working' });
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
    { kind: 'back', at, delivery: 'started', prompt: h.id + '-b8', key: postpaneKey(backText(h.title, text, 2)), text: backText(h.title, text, 2) },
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
  h.steps[3].key = postpaneKey(h.steps[3].text);
  h.steps[3].prompt = h.id + '-b4';
  h.steps.splice(3, 0, { kind: 'format', at, askedId: randomUUID(), text: `【驿窗送审 ${h.id}~format${at}】\n请补末两行` },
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
  await new Promise(resolve => setTimeout(resolve, 35));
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
  // 先保存 A、B，恢复 A 的证据后只把 B 放进此前记录。
  const b = relay(item, body('成熟退出', '通过', ['意见｜另一版｜继续核对｜无']));
  b.createdAt = h.createdAt;
  write(b);
  await api().record({ ...decisions(await api().inspect({ id })), recommendation: '保留第二次建议' });
  write(h);
  await click('read');
  await p.until('恢复第一版', async () => (await p.value('[name=recommendation]')) === '先补基准' &&
    await p.has('details.std-block:last-of-type'));
  await p.until('旧记录只显示第二版', () => p.run('Array.from(document.querySelectorAll(".std-main details")).some(x=>x.textContent.includes("保留第二次建议"))'));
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
  old.steps[1].text = old.error + '；已发到 Codex 会话';
  write(h, old);
  const ok = await inspect();
  assert.equal(ok.source.handoff, h.id);
  assert.deepEqual(ok.source.unsent, [old.id]);
  assert.equal(ok.source.rounds, 1);
  assert.equal(ok.source.points.length, 2);
  for (const patch of [{ steps: [old.steps[0], { ...old.steps[1], text: '打开超时，无法确认是否发送' }] },
    { id: h.id }, { claudeSession: randomUUID() }, { doer: 'claude' }, { brief: item.brief + '改' },
    { error: '打开超时，无法确认是否已发送' }, { chatgptConversation: randomUUID() }, { attempt: 1 }, { rounds: 1 },
    { pending: {} }, { updatedAt: h.createdAt + 1 }, { steps: [...old.steps, h.steps[1]] }]) {
    write({ ...old, ...patch }, h);
    assert.equal((await inspect()).source.points, undefined, JSON.stringify(patch));
    await assert.rejects(api().record(decisions(ok)), { code: 'THINKING_CHANGED' });
  }
  write(h, { ...old, id: 'h1a11111111102' }, old);
  assert.equal((await inspect()).source.points, undefined);
  write(old, h);
  const trimmed = { ...old };
  delete trimmed.brief;
  write(trimmed, h);
  assert.equal((await inspect()).source.points, undefined);
  write(old, h);
  assert.equal((await api().record(decisions(ok))).last.handoff, h.id);
  // 驿窗只保留最近三份原文，已保存的同一份回信仍须可核对。
  write(trimmed, h);
  assert.deepEqual((await inspect()).source.unsent, [old.id]);
  assert.equal((await inspect()).last.handoff, h.id);
  write(trimmed, relay(item));
  assert.equal((await inspect()).source.points, undefined);
  write({ ...old, brief: old.brief + '改' }, h);
  assert.equal((await inspect()).source.points, undefined);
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

function corrected(item, first, last) {
  const h = relay(item, first);
  const at = h.steps[3].at;
  h.steps[3].text = backText(item.title, first + '\n\n（驿窗请 ChatGPT 补写的末尾几行）\n' + last);
  h.steps[3].key = postpaneKey(h.steps[3].text);
  h.steps[3].prompt = h.id + '-b4';
  delete h.steps[2].verdict;
  h.steps.splice(3, 0, { kind: 'format', at, askedId: randomUUID(), text: `【驿窗送审 ${h.id}~format${at}】\n请补末两行` },
    { kind: 'reply', at, text: last, key: randomUUID(), verdict: 'pass' });
  return h;
}

test('格式补正仅允许两行，不吞掉新增反证，也不漏掉原来结论配错的意见', async t => {
  const { item, inspect, write, api } = await setup(t);
  const tail = '评审出口：成熟退出\n结论：通过';
  for (const extra of [lines[1], '撤回原判断，另有反例']) {
    write(corrected(item, lines[0], extra + '\n' + tail));
    const r = await inspect();
    assert.ok(r.source.replies[0].correction.includes(extra));
    assert.deepEqual(r.source.points, []);
    await assert.rejects(api().record(decisions(r)), { code: 'THINKING_CHANGED' });
  }
  write(corrected(item, body('成熟退出', '需修改'), tail));
  const r = await inspect();
  assert.equal(r.source.points.length, 2);
  assert.equal((await api().record(decisions(r))).last.decisions.length, 2);
});

test('核对明确指定的对话、补格式请求标签和跨卡消息归属', async t => {
  const { item, write, inspect, api } = await setup(t);
  const h = corrected(item, lines[0], '评审出口：成熟退出\n结论：通过');
  h.named = h.chatgptConversation;
  write(h);
  const ok = decisions(await inspect());
  const another = { ...relay(item), title: '思维评审｜另一题', claudeSession: randomUUID(), id: 'h1a11111111102',
    chatgptConversation: h.chatgptConversation };
  for (const conflict of [h.steps[1].askedId, h.steps[2].key, h.steps[3].askedId, h.steps[4].key]) {
    another.steps[2].key = conflict;
    write(h, another);
    assert.equal((await inspect()).source.points, undefined);
    await assert.rejects(api().record(ok), { code: 'THINKING_CHANGED' });
  }
  write({ ...h, named: randomUUID() });
  await assert.rejects(api().record(ok), { code: 'THINKING_CHANGED' });
  write(h, { ...another, chatgptConversation: randomUUID() });
  assert.equal((await inspect()).source.fingerprint, ok.fingerprint);
  h.steps[3].text = h.steps[3].text.replace(h.id, another.id);
  write(h);
  await assert.rejects(api().record(ok), { code: 'THINKING_CHANGED' });
});

test('转回不能自己证明轮号或已被同时改写的回信，授权周期重置后接受第 1 轮', async t => {
  const { item, inspect, write } = await setup(t);
  const h = relay(item);
  h.steps[3].text = backText(item.title, body(), 99);
  h.steps[3].key = postpaneKey(h.steps[3].text);
  write(h);
  assert.equal((await inspect()).source.exit, undefined);
  const changed = relay(item);
  for (const s of changed.steps.slice(2, 4)) s.text = s.text.replace('有偏差', '无偏差');
  write(changed);
  assert.equal((await inspect()).source.points, undefined);
  const first = relay(item, body('继续深化', '需修改'));
  first.steps[2].verdict = 'revise';
  const at = first.steps[4].at, next = relay(item).steps.slice(1);
  next.forEach(s => { s.at = at; });
  next[2].prompt = first.id + '-b5';
  first.steps.splice(4, 1, ...next);
  first.rounds = 3;
  write(first);
  assert.equal((await inspect()).source.points, undefined);
  write({ ...first, roundsFrom: 4 });
  assert.equal((await inspect()).source.rounds, 2);
  write({ ...first, roundsFrom: 40 });
  assert.equal((await inspect()).source.points, undefined);
});

test('600 和 65536 个字的归档恰好只有摘录，末两行完整也不能当全文', async t => {
  const { dir, item, inspect, write } = await setup(t);
  for (const n of [600, 65536]) {
    const empty = body('成熟退出', '通过', ['意见｜｜建议｜无']);
    const text = empty.replace('｜｜', '｜' + '中'.repeat(n - empty.length) + '｜');
    assert.equal(text.length, n);
    const h = relay(item, text);
    h.steps[2].text += '…';
    writeFileSync(join(dir, 'replies', h.id + '-01-' + postpaneKey(text).slice(0, 8) + '.md'), text);
    write(h);
    assert.equal((await inspect()).source.fingerprint, undefined);
    renameSync(join(dir, 'replies', h.id + '-01-' + postpaneKey(text).slice(0, 8) + '.md'), join(dir, 'previous-'+n));
  }
});

test('历史一张卡只能归属一条真实记录，首问可核全文必须核对校验值', async t => {
  const { w, item, api, write } = await setup(t);
  const h = relay(item);
  const ledger = join(w.dir, 'Documents/ChatGPT/个人/work/agent-kit/协同');
  mkdirSync(ledger, { recursive: true });
  const id = 'R-20261213-01', entry = { run_id: id, mode: 'MA-01', kind: '真实', title: item.title, exit: '成熟退出', rounds: 1, handoffs: [h.id] };
  const save = (...rows) => writeFileSync(join(ledger, 'runs.jsonl'), rows.map(x => JSON.stringify(x)).join('\n'));
  const matched = async () => (await api().inspect({ id })).source?.exit;
  write(h);
  save(entry, { ...entry, run_id: 'R-20261213-02' });
  assert.equal(await matched(), undefined);
  save(entry);
  assert.equal(await matched(), '成熟退出');
  h.steps[1].text += '新增结论';
  write(h);
  assert.equal(await matched(), undefined);
});

test('送达后暂停再恢复、驿窗自动补齐半截回信可读，未知过程仍拦截', async t => {
  const { item, write, inspect } = await setup(t);
  const h = relay(item);
  const at = h.steps[1].at;
  h.steps.splice(2, 0, { kind: 'stop', at }, { kind: 'resume', at });
  h.steps[5].prompt = h.id + '-b4';
  write(h);
  assert.equal((await inspect()).source.exit, '成熟退出');
  h.steps.splice(3, 1);
  h.steps[4].prompt = h.id + '-b3';
  write(h);
  assert.equal((await inspect()).source.exit, undefined);
  const m = relay(item), size = [...m.steps[2].text].length;
  m.steps.splice(3, 0, { kind: 'work', auto: true, at: m.steps[2].at,
    text: `这封回信先收到的只是前半截（12 字，ChatGPT 页面中途断过线），已换成完整的（${size} 字），仍算一轮` });
  write(m);
  assert.equal((await inspect()).source.rounds, 1);
  for (const patch of [{ auto: false }, { text: '任意过程' }, { text: m.steps[3].text.replace(`${size} 字`, '888 字') }]) {
    const altered = structuredClone(m);
    Object.assign(altered.steps[3], patch);
    write(altered);
    assert.equal((await inspect()).source.exit, undefined);
  }
});

test('原意见里的 ** 和 __ 按原文保存，只解析末尾出口与结论的标记', async t => {
  const { item, write, inspect, api } = await setup(t);
  write(relay(item, body('成熟退出', '通过', ['意见｜2**3=8｜用 __init__ 复验｜无'])));
  const result = await api().record(decisions(await inspect()));
  assert.equal(result.last.decisions[0].argument, '2**3=8');
  assert.equal(result.last.decisions[0].suggestion, '用 __init__ 复验');
});

test('首轮等待校验实际往返次数，更新时间与提问时间同时在未来也不确认', async t => {
  const { item, write, inspect } = await setup(t);
  const h = relay(item);
  h.status = 'open'; h.phase = 'working'; h.steps.length = 2;
  write({ ...h, rounds: 37 });
  assert.equal((await inspect()).source.sent, undefined);
  h.updatedAt = h.steps[1].at = Date.now() + 100000;
  write({ ...h, rounds: 0 });
  assert.equal((await inspect()).source.sent, undefined);
});

test('并发同号准备完全相同的内容两边都成功，同号换内容仍拒绝', async t => {
  const { api, form, store } = await setup(t, false);
  const a = api();
  const [first, second] = await Promise.all([a.prepare(form), a.prepare(form)]);
  assert.deepEqual(first, second);
  assert.equal(existsSync(join(store, '2.json')), false);
  await assert.rejects(a.prepare({ ...form, facts: '不同' }), { code: 'THINKING_CHANGED' });
});

test('10 轮各 5 条写满时，提示总容量并保留草稿，不提交半份记录', { skip: !CHROME }, async t => {
  const { w, write, item, api } = await setup(t);
  const h = relay(item, body('继续深化', '需修改', Array(5).fill(lines[0])));
  h.steps[2].verdict = 'revise';
  h.steps.pop();
  const at = h.updatedAt;
  for (let i = 2; i <= 10; i++) {
    const text = body('继续深化', '需修改', Array(5).fill(lines[0]));
    const sent = item.title + '\n继续补证' + i;
    const back = backText(item.title, text, i);
    h.steps.push({ kind: 'ask', text: sent, key: postpaneKey(sent), askedId: randomUUID(), at },
      { kind: 'reply', key: randomUUID(), text, verdict: 'revise', at },
      { kind: 'back', text: back, prompt: h.id + '-b' + (h.steps.length + 1), key: postpaneKey(back), delivery: 'started', at });
  }
  h.steps.push({ kind: 'end', at });
  h.rounds = 19;
  write(h);
  const p = await openPage(t, { width: 1280, height: 800 });
  await p.go(w.url);
  await p.mouse('mouseMoved', { x: 50, y: 450 });
  await p.click('#navSettings');
  await p.click('[data-do="thinking"]');
  await p.click('[data-case]');
  await p.until('全部 50 条意见', () => p.has('[name=route49]'));
  assert.match(await p.text('.std-main'), /64 KB/);
  await p.run(`Array.from(document.querySelectorAll('.std-main input')).forEach(e=>e.value='字'.repeat(e.maxLength))`);
  await p.click('[data-do="record"]');
  await p.until('给出缩短建议', async () => (await p.text('.std-message')).includes('请精简'));
  assert.equal(await p.value('[name=route49]'), '字'.repeat(200));
  assert.equal((await api().inspect(item)).item.notes.length, 0);
});

test('三轮到顶后专项续审本身恢复自动往返，有无工作摘要都不要求多一条 resume', async t => {
  const { item, inspect, write, api } = await setup(t);
  const h = relay(item, body('继续深化', '需修改', [lines[0]]));
  h.steps[2].verdict = 'revise';
  h.steps.pop();
  const next = (r, end = false) => {
    const text = end ? body() : body('继续深化', '需修改', [lines[0]]);
    const at = h.updatedAt, sent = item.title + '\n补充依据', back = backText(item.title, text, r);
    h.steps.push({ kind: 'ask', text: sent, key: postpaneKey(sent), askedId: randomUUID(), at },
      { kind: 'reply', key: randomUUID(), text, verdict: end ? 'pass' : 'revise', at },
      { kind: 'back', text: back, prompt: h.id + '-b' + (h.steps.length + 1), key: postpaneKey(back), delivery: 'started', at });
  };
  next(2); next(3);
  h.steps.push({ kind: 'stop', at: h.updatedAt, auto: true });
  Object.assign(h, { roundsFrom: 11, extra: 1, rounds: 7, limit: 3 });
  h.steps.push({ kind: 'work', text: '专项续审：常浩授权继续', at: h.updatedAt });
  next(1, true);
  h.steps.push({ kind: 'end', at: h.updatedAt });
  assert.equal(h.steps[14].prompt, h.id + '-b13');
  for (const patch of [{ extra: 0 }, { roundsFrom: 10 }, { roundsFrom: 12 }]) {
    write({ ...h, ...patch });
    assert.equal((await inspect()).source.points, undefined);
  }
  write(h);
  const result = await inspect();
  assert.equal(result.source.rounds, 4);
  assert.equal((await api().record(decisions(result))).last.decisions.length, 5);
  h.steps.splice(12, 0, { kind: 'work', text: '补充分析', at: h.updatedAt });
  h.steps[15].prompt = h.id + '-b14';
  write(h);
  assert.equal((await inspect()).last.decisions.length, 5);
  h.steps[11].text = '普通摘要';
  write(h);
  assert.equal((await inspect()).source.points, undefined);
});

test('断线补全后保留半截和全文两份归档，按前缀、码点数、校验值核对同一封回信', async t => {
  const { item, dir, write, inspect, api } = await setup(t);
  const text = body('成熟退出', '通过', ['意见｜' + '🧭'.repeat(701) + '｜建议｜无']);
  const cut = n => [...text].slice(0, n).join('');
  const h = relay(item, text);
  const note = `这封回信先收到的只是前半截（120 字，ChatGPT 页面中途断过线），已换成完整的（${[...text].length} 字），仍算一轮`;
  h.steps.splice(3, 0, { kind: 'work', text: note, auto: true, at: h.steps[2].at });
  const file = data => join(dir, 'replies', h.id + '-01-' + postpaneKey(data).slice(0, 8) + '.md');
  write(h);
  const initial = await inspect();
  assert.equal(initial.source.points.length, 1);
  writeFileSync(file(text), text);
  writeFileSync(file(cut(120)), cut(120));
  h.steps[2].text = cut(600) + '…';
  write(h);
  assert.equal((await inspect()).source.fingerprint, initial.source.fingerprint);
  assert.equal((await api().record(decisions(initial))).last.decisions[0].argument, '🧭'.repeat(701));
  for (const other of [cut(119), '错' + cut(119), text.replace('建议', '提议')]) {
    renameSync(file(cut(120)), file(other));
    writeFileSync(file(other), other);
    assert.equal((await inspect()).source.fingerprint, undefined);
    renameSync(file(other), file(cut(120)));
    assert.equal((await inspect()).source.fingerprint, undefined);
    writeFileSync(file(cut(120)), cut(120));
  }
  h.steps.splice(3, 1);
  write(h);
  assert.equal((await inspect()).source.fingerprint, undefined);
});

// 固定第 1 轮版本的分条方式和日志格式。旧客户端的意见编号只绑定轮次原文及位置。
async function earlierNote(t, text, correction) {
  const f = await setup(t);
  const h = correction ? corrected(f.item, text, correction) : relay(f.item, text);
  f.write(h);
  const view = await f.inspect();
  const { hash } = await import('../workbench/journal.mjs');
  const [ask, first, format, last] = h.steps.slice(1);
  const content = correction ? text + '\n\n（驿窗请 ChatGPT 补写的末尾几行）\n' + correction : text;
  const round = hash([h.id, h.title, h.doer, h.claudeSession, h.chatgptConversation, h.createdAt, ask.askedId, ask.key,
    ask.text, first.key, correction ? format.askedId : undefined, correction ? last.key : first.key, content]);
  const key = hash([round, 0]);
  const choice = { key, action: '不采纳', reason: '按旧意见判断', route: '原会话' };
  const old = { id: f.item.id, revision: view.revision, fingerprint: hash([round]), choices: [choice], recommendation: '旧建议' };
  const [_, argument, suggestion, pending] = text.split('\n')[0].replaceAll('**', '').replaceAll('__', '').split('｜');
  const event = { type: 'record', id: f.item.id, at: f.item.at, fingerprint: old.fingerprint, handoff: h.id, rounds: 1,
    exit: '成熟退出', recommendation: old.recommendation, decisions: [{ ...choice, round: 1, argument, suggestion, pending }] };
  const publish = () => {
    const data = JSON.stringify({ event, checksum: hash([old.revision, event]) });
    writeFileSync(join(f.store, '2.json'), data);
    // 旧 head 是首条记录的硬链接，先换路径再写测试夹具。
    renameSync(f.store + '.head', f.store + '.prev');
    writeFileSync(f.store + '.head', data);
  };
  return { ...f, old, publish };
}

test('旧表单的取舍不能落到新分条上，重开时旧的误读和仅可读的补信只供对照', async t => {
  const changed = await earlierNote(t, body('成熟退出', '通过', ['意见｜2**3=8｜用 __init__ 复核｜无']));
  await assert.rejects(changed.api().record(changed.old));
  changed.publish();
  const r = await changed.inspect();
  assert.equal(r.item.notes[0].decisions[0].argument, '23=8');
  assert.equal(r.source.points[0].argument, '2**3=8');
  assert.equal(r.last, undefined);
  const saved = await changed.api().record(decisions(r));
  assert.equal(saved.last.decisions[0].argument, '2**3=8');
  assert.equal(saved.item.notes.length, 2);
  const partial = await earlierNote(t, lines[0], body('成熟退出', '通过', [lines[1]]));
  partial.publish();
  const readonly = await partial.inspect();
  assert.equal(readonly.last, undefined);
  assert.equal(readonly.item.notes.length, 1);
  const same = await earlierNote(t, body('成熟退出', '通过', [lines[0]]));
  same.publish();
  assert.equal((await same.inspect()).last.recommendation, '旧建议');
});

function completionFixture(item, dir) {
  const text = body('成熟退出', '通过', ['意见｜支持保留估计' + '参'.repeat(700) + '｜建议｜无']);
  const h = relay(item, text), at = h.steps[2].at;
  const partial = text.slice(0, 120);
  const file = data => join(dir, 'replies', h.id + '-01-' + postpaneKey(data).slice(0, 8) + '.md');
  const note = `这封回信先收到的只是前半截（120 字，ChatGPT 页面中途断过线），已换成完整的（${text.length} 字），仍算一轮`;
  h.steps.splice(3, 0, { kind: 'work', text: note, auto: true, at });
  writeFileSync(file(partial), partial);
  writeFileSync(file(text), text);
  const open = { ...h, status: 'open', phase: 'returned', steps: h.steps.slice(0, -1) };
  const closed = structuredClone(h);
  closed.steps[2].text = text.slice(0, 600) + '…';
  return { open, closed, file, text, partial };
}

test('断线补全的归档冲突在裁剪前后都要拦截，已打开的表单保存前重新核所有片段', async t => {
  const { item, dir, api, inspect, write } = await setup(t);
  const { open, closed, file, partial, text } = completionFixture(item, dir);
  write(open);
  const valid = await inspect(), form = decisions(valid);
  for (const conflict of [partial.replace('支持', '反对'), partial.slice(0, -1), text.replace('建议', '改动')]) {
    for (const after of [open, closed]) {
      write(after);
      renameSync(file(partial), file(conflict));
      writeFileSync(file(conflict), conflict);
      assert.equal((await inspect()).source.points, undefined);
      await assert.rejects(api().record(form), { code: 'THINKING_CHANGED' });
      renameSync(file(conflict), file(partial));
      await assert.rejects(api().record(form), { code: 'THINKING_CHANGED' });
      writeFileSync(file(partial), partial);
      assert.equal((await inspect()).source.fingerprint, valid.source.fingerprint);
    }
  }
  write(open);
  assert.equal((await api().record(form)).lastIndex, 0);
  write(closed);
  assert.equal((await inspect()).lastIndex, 0);
  writeFileSync(file(partial), partial.replace('支持', '反对'));
  write(open);
  assert.equal((await inspect()).lastIndex, -1);
});

test('补格式请求后原信才补齐，沿用原回复下标，不虚构第二封回复', async t => {
  const { item, dir, inspect, write, api } = await setup(t);
  const { open, closed } = completionFixture(item, dir);
  const at = open.steps[2].at;
  const fmt = { kind: 'format', at, text: `【驿窗送审 ${open.id}~format123】\n请补末两行`, askedId: randomUUID(), auto: true };
  for (const h of [open, closed]) h.steps.splice(3, 0, fmt);
  write(open);
  const r = await inspect();
  assert.equal(r.source.rounds, 1);
  assert.equal(r.source.replies[0].correction, null);
  assert.equal(r.source.points.length, 1);
  assert.equal((await api().record(decisions(r))).lastIndex, 0);
  write(closed);
  assert.equal((await inspect()).lastIndex, 0);
  for (const alter of [h => h.steps[3].text = h.steps[3].text.replace(h.id, 'h1a11111111102'),
    h => h.steps[3].askedId = h.steps[1].askedId, h => h.steps[4].auto = false, h => h.steps.splice(4, 1),
    h => h.steps[5].prompt = h.id + '-b4', h => h.mending = { request: '仍在等' },
    h => h.steps.splice(5, 0, { ...h.steps[2], key: randomUUID() })]) {
    const changed = structuredClone(closed);
    alter(changed);
    write(changed);
    assert.equal((await inspect()).source.points, undefined, alter.toString());
  }
});

test('复盘只统计能与回信逐条匹配的取舍，不带出个人问题、原文和去向', async t => {
  const { w, api, inspect, item, write } = await setup(t);
  const list = async () => (await fetch(w.url + 'api/results')).json();
  write(relay(item));
  assert.deepEqual((await list()).totals.thinking, { count: 1, decided: 0 });
  await api().record(decisions(await inspect()));
  const r = await list();
  assert.deepEqual(r.totals.thinking, { count: 1, decided: 1 });
  assert.deepEqual(r.suggestions.find(c => c.kind === 'thinking').baseline, { n: 1, hits: 1, done: 1 });
  assert.doesNotMatch(JSON.stringify(r), /先扩展样本|核对样本|原会话补齐|补录异常|反例/);
  write(relay(item, body('成熟退出', '通过', lines.slice(1))));
  const changed = await list();
  assert.equal(changed.totals.thinking.decided, 0);
  assert.ok(!changed.suggestions.some(c => c.kind === 'thinking'));
  assert.deepEqual(w.log, []);
});

test('评审台账读不到时仍可看工程，不拿零条评审写入当天复盘', async t => {
  const { w, dir, item, write } = await setup(t);
  const api = createWorkbenchApi({ homeDir: w.dir, dataDir: join(w.dir, 'data'),
    t3DbPath: join(w.dir, 't3.sqlite'), runT3: () => assert.fail('不派单') }).results;
  write(relay(item));
  const file = join(dir, 'handoffs.json');
  renameSync(file, file + '.off');
  await api.daily();
  const failed = await api.list();
  assert.equal(failed.totals.thinking, null);
  assert.ok(failed.totals.runs > 0 && failed.error);
  assert.equal(failed.daily.length, 0);
  renameSync(file + '.off', file);
  assert.deepEqual((await api.list()).totals.thinking, { count: 1, decided: 0 });
});
