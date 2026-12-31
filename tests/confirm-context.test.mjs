// 等你确认的卡片要让人看得懂再拍板：背景、依据的文件、原会话、点了以后谁接着做（#184）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';
import { namedFiles } from '../workbench/named-files.mjs';

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
const implAsk = {
  prUrl: 'https://github.com/someone/demo/pull/183', blocked: '', pending: [], tuned: [],
  summary: '已对网站做完整体评审，给出 10 条意见，没有改网站。报告在本机 <家目录>/data/evidence/ui review/评审报告.html；别的见 <家目录>/data/evidence/没有这份.html。',
  question: '要不要按这份评审去改网站？', recommendation: '先改不动风格的 4 条。',
};
async function setup(t) {
  const w = await fakeWorkbench(t, { implAsk });
  const report = path.join(w.dir, 'data/evidence/ui review/评审报告.html');
  fs.mkdirSync(path.dirname(report), { recursive: true });
  fs.writeFileSync(report, '<p>报告</p>');
  fs.mkdirSync(path.join(w.dir, '.t3/userdata'), { recursive: true });
  fs.writeFileSync(path.join(w.dir, '.t3/userdata/environment-id'), 'env-1\n');
  return { w, report: fs.realpathSync(report) };
}
const post = (w, body) => fetch(`${w.url}api/works/ia/open`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('说明里的文件：只认允许目录里真实存在的文档，不认程序、别处的文件和指到外面的软链', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-named-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (name, body = 'x') => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };
  const ok = put('data/a b/报告.html'), md = put('data/说明.md'), secret = put('私人/secret.md'), app = put('data/run.command'), script = put('data/x.sh');
  fs.symlinkSync(secret, path.join(dir, 'data/link.md'));
  fs.symlinkSync(script, path.join(dir, 'data/fake.html'));
  fs.mkdirSync(path.join(dir, 'data/目录.html'));
  const text = `报告在 ${ok}；说明在 ~/data/说明.md，再看 ${ok}。${secret} ${app} ${script} ${dir}/data/link.md ${dir}/data/fake.html ${dir}/data/目录.html ${dir}/data/../私人/secret.md ${dir}/data/没有.pdf https://example.com/x.html`;
  const got = await namedFiles(text, { homeDir: dir, roots: [path.join(dir, 'data'), '/repo/不存在', undefined] });
  assert.deepEqual(got.map(f => [f.name, f.path]), [['报告.html', fs.realpathSync(ok)], ['说明.md', fs.realpathSync(md)]]);
  // 上面那句里反例挨在一起，这里一个一个单独认，免得被前一个挡住没测到
  const only = async s => (await namedFiles(s, { homeDir: dir, roots: [path.join(dir, 'data')] })).map(f => f.name);
  for (const bad of [secret, app, script, `${dir}/data/link.md`, `${dir}/data/fake.html`, `${dir}/data/目录.html`, `${dir}/data/../私人/secret.md`, `${dir}/data/没有.pdf`]) assert.deepEqual(await only(`见 ${bad}。`), [], bad);
  assert.deepEqual(await namedFiles(undefined, { homeDir: dir, roots: [dir] }), []);
});

test('说明里的文件：前面写着别的路径不挡后面的报告；同名的带上目录，分得清是哪一份', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-named-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = name => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); return f; };
  const names = async s => (await namedFiles(s, { homeDir: dir, roots: [dir] })).map(f => [f.name, path.relative(fs.realpathSync(dir), f.path)]);
  const report = put('data/my dir/报告.html');
  put('data/server.mjs');
  for (const s of [`改了 ${dir}/data/server.mjs，报告在 ${report}。`, `证据目录 ${dir}/data/，报告 ${report}。`, `证据目录 ~/data/，报告 ~/data/my dir/报告.html。`]) assert.deepEqual(await names(s), [['报告.html', 'data/my dir/报告.html']], s);
  const [a, b, c] = ['data/one/before/index.html', 'data/one/after/index.html', 'data/two/after/index.html'].map(put);
  assert.deepEqual(await names(`改前 ${a}，改后 ${b}`), [['before/index.html', 'data/one/before/index.html'], ['after/index.html', 'data/one/after/index.html']]);
  assert.deepEqual((await names(`${a}，${b}，${c}`)).map(x => x[0]), ['before/index.html', 'one/after/index.html', 'two/after/index.html']);
});

test('接口：同名的两份各开各的，不会点第二份却打开第一份', async t => {
  const w = await fakeWorkbench(t, { implAsk: { ...implAsk, summary: '改前 <家目录>/data/before/index.html，改后 <家目录>/data/after/index.html。' } });
  for (const d of ['before', 'after']) { fs.mkdirSync(path.join(w.dir, 'data', d), { recursive: true }); fs.writeFileSync(path.join(w.dir, 'data', d, 'index.html'), d); }
  const e = (await (await fetch(`${w.url}api/works/ia`)).json()).work.events.at(-1);
  assert.deepEqual(e.files, ['before/index.html', 'after/index.html']);
  assert.equal(e.bg, '改前「before/index.html」，改后「after/index.html」。');
  for (const name of e.files) assert.equal((await post(w, { run: e.run, wait: e.wait, name })).status, 200);
  assert.deepEqual(w.opened.map(f => fs.readFileSync(f, 'utf8')), ['before', 'after']);
  assert.equal((await post(w, { run: e.run, wait: e.wait, name: 'index.html' })).status, 404, '说不清是哪一份就不开');
});

test('接口：背景里不留长路径，只给文件名；打开只认这张卡上的那几份，传路径没用', async t => {
  const { w, report } = await setup(t);
  const { work } = await (await fetch(`${w.url}api/works/ia`)).json();
  const e = work.events.at(-1);
  assert.equal(work.t3Url, 't3code://threads/env-1');
  assert.deepEqual(e.files, ['评审报告.html']);
  assert.match(e.bg, /报告在本机「评审报告\.html」/);
  assert.equal(e.pr, implAsk.prUrl);
  const at = { run: e.run, wait: e.wait };
  assert.equal((await post(w, { ...at, name: '评审报告.html' })).status, 200);
  assert.deepEqual(w.opened, [report]);
  for (const bad of [{ ...at, name: report }, { ...at, name: '没有这份.html' }, { ...at, wait: 'ask-impl-9', name: '评审报告.html' }, {}]) assert.equal((await post(w, bad)).status, 404);
  assert.equal(w.opened.length, 1);
  fs.rmSync(report);
  assert.equal((await post(w, { ...at, name: '评审报告.html' })).status, 404, '报告删了就如实说找不到');
});

for (const [width, height] of [[1440, 900], [1280, 800]]) {
  test(`页面 ${width}：确认卡写明背景、推荐和点了以后，报告点开就打开，原会话直达 T3 应用`, { skip }, async t => {
    const { w, report } = await setup(t), p = await openPage(t, { width, height });
    await p.go(`${w.url}#/ia`);
    await p.until('确认卡', () => p.has('#s3 .cpa .cbg'));
    const card = await p.text('#s3 .cpa');
    for (const s of ['要不要按这份评审去改网站？', '给出 10 条意见，没有改网站', '推荐：先改不动风格的 4 条', '点「按推荐」以后，Claude 在 Personal AI OS 里照这条接着做；别的项目要另外派']) assert.ok(card.includes(s), `卡上没有「${s}」：${card}`);
    assert.ok(await p.run('document.documentElement.scrollWidth <= innerWidth'), '不能横向滚动');
    const links = await p.run(`[...document.querySelectorAll('#s3 .cpa .csrc a')].map(a => [a.textContent, a.getAttribute('href')])`);
    assert.deepEqual(links, [['原会话', `t3code://threads/env-1/${encodeURIComponent('th-ia-impl-0')}`], ['PR #183', implAsk.prUrl]]);
    assert.ok((await p.run(`[...document.querySelectorAll('#s3 a.orig')].map(a => a.getAttribute('href'))`)).every(h => !h.includes('3773')), '不再跳到要配对的网页');

    await p.click('#s3 .cpa [data-cpfile]');
    await p.until('说已打开', async () => /已打开「评审报告\.html」/.test(await p.text('#toast')));
    assert.deepEqual(w.opened, [report]);
    assert.equal(w.sent('signal').length, 0, '看报告不等于答复');
    w.openFails = true;
    await p.click('#s3 .cpa [data-cpfile]');
    await p.until('打不开如实说', async () => /没能打开/.test(await p.text('#toast')));
    if (process.env.SHOT_DIR) fs.writeFileSync(path.join(process.env.SHOT_DIR, `card-${width}.png`), await p.shot());
    assert.deepEqual(p.errors, []);
  });
}

test('拆解的确认卡没有这些内容，照旧只有问题、拆法和按钮', { skip }, async t => {
  const w = await fakeWorkbench(t), p = await openPage(t);
  await p.go(`${w.url}#/job`);
  await p.until('确认卡', () => p.has('#s3 .cpa'));
  assert.equal(await p.has('#s3 .cpa :is(.cbg, .csrc, .cthen)'), false);
});
