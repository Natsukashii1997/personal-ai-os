// 待办推荐的完整说明（带原项目的编号）只属于推荐它的那个项目：他手动换项目后，输入框里的字留着，派单只发这些字，
// 不能把 A 的 #123 连同「Closes #123」发给 B。刷新、同名标题、旧版存下的草稿、切走再切回都一样；没换项目时照发完整说明。
// 真的 Chrome、真的工作台服务、临时名册、编的 T3，页面和工作台之间记下每个写请求，不碰真实名册和托管（#97）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';
import { recorder } from './helpers/recorder.mjs';

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';

// A、B 两个都能写的项目；B 和替身里的 personal-ai-os 同路径（服务端总会把它留在名册里）
const A = { id: 'alpha', name: 'Alpha', path: '/repo/alpha', github: 'o/alpha' };
const B = { id: 'beta', name: 'Beta', path: '/repo/paios', github: 'o/beta' };
const TITLE = '修好导出按钮';
const ISSUE = { repo: 'o/alpha', number: 123, title: TITLE, url: 'https://github.com/o/alpha/issues/123' };
// B 里恰好有一件同名的待办，编号不同
const TWIN = { repo: 'o/beta', number: 45, title: TITLE, url: 'https://github.com/o/beta/issues/45' };
const MODES = [['on', '在场'], ['host', '托管']];
const stored = (p, k) => p.run(`JSON.parse(localStorage.getItem('paios.${k}'))`);

async function open(t, issues = [ISSUE]) {
  const w = await fakeWorkbench(t, { issues });
  const r = await recorder(t, w.url), p = await openPage(t);
  fs.writeFileSync(path.join(w.dir, 'projects.json'), JSON.stringify({ projects: [A, B] }));
  await p.go(r.url);
  return { w, r, p };
}

// 首页 TODO 推荐里选 A 的 #123（当前项目是 A，排在第一条）
async function pickTodo(p) {
  assert.equal(await stored(p, 'project'), A.path, '头一次进来默认 A');
  await p.click('.chip[data-k="0"]');
  await p.until('推荐里有 A 的待办', async () => (await p.text('#recs')).includes('#123'));
  await p.click('#recs .rec[data-j="0"]');
  assert.equal(await p.value('#ta'), TITLE);
  assert.match((await stored(p, 'idea')).task, /#123/, '存下的完整说明带着 A 的编号');
}

// 在项目弹层里手动选一个项目
async function choose(p, to) {
  if (!await p.has('#projPop.show')) await p.click('#projBtn');
  await p.until('项目弹层', () => p.has('#projPop.show'));
  await p.click(`#projList [data-path="${to.path}"]`);
  await p.until(`选中 ${to.name}`, async () => (await stored(p, 'project')) === to.path);
}

const toSetup = async p => { await p.click('#send'); await p.until('设置页', () => p.has('#s2.show')); };

// 在设置页点开始：返回页面真正发出的那一个写请求，和编的 T3 收到的项目、正文
async function fire(w, r, p, m) {
  await p.click(`.mode-opt[data-m="${m}"]`);
  await p.until(`切到${m}`, () => p.has(`.mode-opt[data-m="${m}"][aria-checked="true"]`));
  await p.click('#start');
  const api = m === 'host' ? '/api/host' : '/api/dispatch';
  await p.until('请求发出并有回答', async () => r.posts.some(x => x.path === api));
  const sent = r.posts.filter(x => x.project !== null);
  assert.equal(sent.length, 1, '只发了一件');
  assert.equal(sent[0].status, 201, `派单成功：${sent[0].error}`);
  let got;
  if (m === 'host') {
    await p.until('排进托管', () => p.has('.exec-pill.queue'));
    got = w.sent('set').filter(([, k]) => k.startsWith('paios/queue/')).map(x => x[2]);
  } else {
    await p.until('在场派出', () => w.sent('start').some(([, wf]) => wf === 'paios-dev'));
    got = w.sent('start').filter(([, wf]) => wf === 'paios-dev').map(x => x[2]);
  }
  assert.equal(got.length, 1, '编的 T3 只收到一件');
  return { post: sent[0], t3: { project: got[0].project, task: got[0].task } };
}

// 发给 B 的只能是输入框里的字：项目是 B，正文就是标题，没有 A 的 #123
function onlyVisible({ post, t3 }, to, where) {
  for (const [who, x] of [['页面发出的', post], ['T3 收到的', t3]]) {
    assert.equal(x.project, to.path, `${where}：${who}项目是 ${to.name}`);
    assert.equal(x.task, TITLE, `${where}：${who}正文就是输入框里的字`);
    assert.doesNotMatch(x.task, /#123/, `${where}：${who}正文不带 A 的编号`);
  }
}

for (const [m, M] of MODES) {
  test(`选 A 的待办后手动换成 B，刷新再开始，${M}：发给 B 的只有输入框里的字`, { skip }, async t => {
    const { w, r, p } = await open(t);
    await pickTodo(p);
    await choose(p, B);
    assert.equal(await p.value('#ta'), TITLE, '换项目不动输入框');
    await toSetup(p);
    await p.go(`${r.url}#/setup`);
    await p.until('刷新后回到设置页', () => p.has('#s2.show'));
    assert.equal(await p.text('#s2Task'), TITLE);
    onlyVisible(await fire(w, r, p, m), B, `刷新后${M}`);
    assert.equal(await stored(p, 'idea'), null, '换项目后 A 的完整说明清掉了');
    assert.deepEqual(p.errors, []);
  });

  test(`选 A 的待办后换到 B 再换回 A，${M}：A 的完整说明不再带上，发出的是输入框里的字`, { skip }, async t => {
    const { w, r, p } = await open(t);
    await pickTodo(p);
    await choose(p, B);
    await choose(p, A);
    assert.equal(await p.value('#ta'), TITLE);
    await toSetup(p);
    onlyVisible(await fire(w, r, p, m), A, `切回 A 后${M}`);
    assert.deepEqual(p.errors, []);
  });

  test(`B 里恰有同名待办，选 A 的后换成 B，${M}：不认成 B 的待办，也不带 A 的 #123`, { skip }, async t => {
    const { w, r, p } = await open(t, [ISSUE, TWIN]);
    await pickTodo(p);
    await choose(p, B);
    await toSetup(p);
    const got = await fire(w, r, p, m);
    onlyVisible(got, B, `同名${M}`);
    assert.doesNotMatch(got.post.task, /#45/, '也不冒充 B 那件同名待办');
    assert.deepEqual(p.errors, []);
  });

  // 改之前存下的草稿：idea 里没有来源项目，分不清是哪个项目的，只留输入框里的字
  test(`本地存着旧版草稿（完整说明没记来源项目），${M}：不报错、字还在，发给 B 的只有输入框里的字`, { skip }, async t => {
    const { w, r, p } = await open(t);
    const old = { text: TITLE, task: `完成待办 #123「${TITLE}」：先用 gh issue view 读全文和评论，按里面的范围和验收标准做。PR 正文第一行写 Closes #123。` };
    await p.run(`localStorage.setItem('paios.draft', ${JSON.stringify(JSON.stringify(TITLE))}); localStorage.setItem('paios.project', ${JSON.stringify(JSON.stringify(B.path))}); localStorage.setItem('paios.idea', ${JSON.stringify(JSON.stringify(old))}); 1`);
    await p.go(r.url);
    assert.equal(await p.value('#ta'), TITLE, '旧草稿的字还在');
    assert.equal(await p.text('#projName'), 'Beta');
    await toSetup(p);
    onlyVisible(await fire(w, r, p, m), B, `旧草稿${M}`);
    assert.deepEqual(p.errors, []);
  });

  // 新版草稿：完整说明记着来源是 A、标题和输入框一字不差，但当前项目是 B。只靠「标题没改」放行会把 A 的 #123 发给 B，
  // 守的是派单时「来源项目等于当前项目」这一条比对：刷新读回后不清这份 idea，发出前要靠比对拦住
  test(`本地存着来源为 A、标题相同的新版草稿而当前项目是 B，刷新后${M}：发给 B 的只有输入框里的字`, { skip }, async t => {
    const { w, r, p } = await open(t);
    const idea = { text: TITLE, task: `完成待办 #123「${TITLE}」：先用 gh issue view 读全文和评论，按里面的范围和验收标准做。PR 正文第一行写 Closes #123。`, project: A.path };
    await p.run(`localStorage.setItem('paios.draft', ${JSON.stringify(JSON.stringify(TITLE))}); localStorage.setItem('paios.project', ${JSON.stringify(JSON.stringify(B.path))}); localStorage.setItem('paios.idea', ${JSON.stringify(JSON.stringify(idea))}); 1`);
    await p.go(r.url);
    assert.equal(await p.value('#ta'), TITLE, '草稿的字还在');
    assert.equal(await p.text('#projName'), 'Beta');
    assert.deepEqual(await stored(p, 'idea'), idea, '来源字段齐全的新版 idea 读回后原样留着，没有在载入时被清掉');
    await toSetup(p);
    assert.equal(await p.text('#s2Task'), TITLE);
    onlyVisible(await fire(w, r, p, m), B, `来源为 A 的新版草稿${M}`);
    assert.deepEqual(p.errors, []);
  });
}
