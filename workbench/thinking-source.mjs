// 只核对从本机台账或准备记录定位到的一件事。不把其他会话、路径和未匹配的回信发给页面。
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { hash } from './journal.mjs';
import { postpaneKey } from './postpane-key.mjs';
import { plain } from './say.mjs';

export const uuid = v => typeof v === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(v);
const relayId = v => typeof v === 'string' && /^h[a-f\d]{13}$/.test(v);
const problem = '接力记录不完整或互相矛盾，请回原会话核对';
const check = (ok, message = problem) => { if (!ok) throw new Error(message); };
const folder = home => path.join(home, 'Library/Application Support/app.postpane.mac/chatgpt');
async function readFile(file, max) {
  const fd = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await fd.stat();
    check(st.isFile() && st.size <= max);
    return await fd.readFile('utf8');
  } finally { await fd.close(); }
}

async function answer(dir, id, n, text, completions) {
  check(typeof text === 'string' && text.trim());
  const clipped = text.endsWith('…') && [601, 65537].includes([...text].length);
  if (!clipped && !completions.length) return text;
  const archive = path.join(dir, 'replies');
  try { check((await fs.lstat(archive)).isDirectory()); }
  catch (err) {
    if (err.code === 'ENOENT' && !clipped) return text;
    throw err;
  }
  const prefix = `${id}-${String(n).padStart(2, '0')}-`;
  const files = (await fs.readdir(archive)).filter(f => f.startsWith(prefix));
  // 同一封回信断线再补全时，驿窗允许原片段与全文并存。每个片段都须对应
  // 已证实的补全步骤、匹配自身校验值，并且是唯一全文的严格前缀。
  check((!clipped || files.length) && files.length <= completions.length + 1);
  const parts = [];
  for (const file of files) {
    check(/^[0-9a-f]{8}\.md$/.test(file.slice(prefix.length)));
    const part = (await readFile(path.join(archive, file), 512 * 1024)).trim();
    check(part && file === prefix + postpaneKey(part).slice(0, 8) + '.md');
    if (clipped || part !== text) parts.push(part);
  }
  // 未裁剪时以步骤全文为准，不能跳过已存在的归档。裁剪后必须另有唯一全文。
  let full = text;
  if (clipped) {
    full = parts.sort((a, b) => a.length - b.length).pop();
    const start = text.slice(0, -1);
    check(full.length > start.length && full.startsWith(start));
  }
  const sizes = new Set(completions.map(c => c.before));
  for (const part of parts) check(full.startsWith(part) && sizes.delete([...part].length));
  return full;
}

// 与驿窗相同，只认最后两条非空行，不能从正文的「通过」或 ended 推断评审出口。
const exits = new Map([['成熟退出', '通过'], ['转其他路径', '通过'], ['继续深化', '需修改'], ['证据不足暂停', '需修改'], ['决策升级', '交常浩裁决']]);
const nonempty = text => text.split('\n').map(x => x.trim()).filter(Boolean);
const value = (line, name) => line?.replaceAll('**', '').replaceAll('__', '').trim()
  .replace(/[；;。.]+$/, '').match(new RegExp('^' + name + '[：:] *(.+)$'))?.[1].trim();
function parse(text, verdict) {
  const lines = nonempty(text);
  const conclusion = value(lines.pop(), '结论'), exit = value(lines.pop(), '评审出口');
  check(exits.has(exit) && exits.get(exit) === conclusion);
  check(({ 通过: 'pass', 需修改: 'revise' }[conclusion] ?? null) === (verdict ?? null));
  return { exit, lines };
}

// 补格式只修末两行。补信另有正文或原出口被改写时保留两封原文，整轮只读。
function correctedLines(original, parsed) {
  if (parsed.lines.length) return [];
  const lines = nonempty(original);
  const exit = value(lines.at(-2), '评审出口'), conclusion = value(lines.at(-1), '结论');
  if (!exit && !conclusion) return lines;
  if (exit !== parsed.exit || ![...exits.values()].includes(conclusion)) return [];
  return lines.slice(0, -2);
}

function pointsOf(lines, fingerprint, round) {
  const rows = lines.map(line => line.split('｜').map(x => x.trim()));
  // 不从标题、要点摘要或部分合格行猜测完整意见。格式不全时仍可看回信原文。
  if (!rows.length || rows.length > 5 || rows.some(row => row.length !== 4 || row[0] !== '意见' || row.some(x => !x))) return [];
  return rows.map(([, argument, suggestion, pending], i) => ({ key: hash([fingerprint, round, i, argument, suggestion, pending]), round, argument, suggestion, pending }));
}

const excerpt = text => text.endsWith('…') && [...text].length === 601;
const digest = v => typeof v === 'string' && /^[a-f0-9]{16}$/.test(v);

// PostPane 的 rounds 是送出和转回次数。标题使用授权周期内的实质回信数，补格式不计。
// 只保留最近的重置边界。更早的题头可能曾重置到 1，但不能凭空跨轮。
function checkBack(back, h, exit, answer, period) {
  const prefix = `ChatGPT 对「${h.title}」的思维评审回信（第 `;
  check(typeof back.text === 'string' && back.text.startsWith(prefix) && digest(back.key));
  const number = Number(back.text.slice(prefix.length).match(/^[1-9]\d*/)?.[0]);
  check(number === period.next || (period.beforeReset && number === 1));
  const expected = prefix + number + ` 轮，评审出口：${exit}，结论：${exits.get(exit)}）：\n\n${answer}`;
  if (excerpt(back.text)) {
    // 长转回只存 600 字。附言随驿窗版本变化，不能把摘录的散列当成全文校验值。
    const cut = back.text.slice(0, -1);
    check(expected.startsWith(cut) || cut.startsWith(expected + '\n'));
  } else {
    check(back.key === postpaneKey(back.text));
    check(back.text === expected || back.text.startsWith(expected + '\n'));
  }
  return number;
}

function checkAsk(ask, h, first, brief) {
  check(typeof ask.text === 'string' && ask.text.trim() && digest(ask.key));
  if (first && brief !== undefined) {
    check(ask.text === brief && ask.key === postpaneKey(brief));
    return;
  }
  // 历史首问有的记录在标题后同一行写背景，续轮则要求首行完整复用标题。
  const tag = ask.text.match(/^【驿窗送审 (h[a-f\d]+)~send\d+】\n/);
  if (tag) check(tag[1] === h.id);
  const text = ask.text.slice(tag?.[0].length ?? 0);
  check(first ? text.startsWith(h.title) : text.split('\n')[0] === h.title && text.slice(h.title.length).trim());
  if (!excerpt(ask.text)) check(ask.key === postpaneKey(text));
}

// 断线补全时，驿窗替换 reply 并追加一条自动 work。转回编号仍指向原 reply 的下标。
function completion(work, previous) {
  const sizes = work.text?.match(/^这封回信先收到的只是前半截（(\d+) 字，ChatGPT 页面中途断过线），已换成完整的（(\d+) 字），仍算一轮$/)
    ?? work.text?.match(/^This answer first came as its first half only \((\d+) characters, its ChatGPT page cut off midway\); it is whole now \((\d+)\), still one review$/);
  check(work.auto === true && sizes);
  const before = Number(sizes[1]), after = Number(sizes[2]);
  check(before > 0 && before < after && after <= 65537 && (!previous || before === previous.after));
  return { before, after };
}

function checkOwnership(all, h) {
  const ids = new Set();
  for (const other of all) {
    if (other === h || other?.chatgptConversation !== h.chatgptConversation) continue;
    for (const s of other.steps) {
      if (s.askedId) ids.add(s.askedId);
      if (s.kind === 'reply') ids.add(s.key);
    }
  }
  return key => { check(uuid(key) && !ids.has(key)); ids.add(key); };
}

async function verify(home, h, item, historical, all) {
  const { id, title, claudeSession: session, chatgptConversation: conversation, createdAt, steps } = h;
  const actor = h.doer === undefined ? 'claude' : h.doer;
  check(relayId(id) && title === item.title && /^思维评审[｜|]/.test(title) && uuid(session) && ['claude', 'codex'].includes(actor));
  check(Number.isSafeInteger(createdAt) && createdAt > 0 && Number.isSafeInteger(h.updatedAt) && Array.isArray(steps));
  const now = Date.now();
  check(createdAt <= h.updatedAt && h.updatedAt <= now);
  if (!historical) check(actor === item.actor && session === item.session && createdAt >= Date.parse(item.at));
  if (h.status === 'failed' && h.phase === 'failed' && steps.at(-1)?.cause === 'notOpened')
    return { handoff: id, message: '驿窗打开失败，未确认送达。请让原会话核对发送记录，保留未发草稿，不要重复发送。' };
  const closed = h.status === 'closed' && h.phase === 'ended';
  check(closed || (h.status === 'open' && ['delivered', 'working', 'replied', 'returned'].includes(h.phase)), '接力未确认送达，请查原会话，不要补发');
  check(uuid(conversation) && (h.named == null || h.named === conversation) && !h.error && !h.pending && !h.mending && !h.pr);
  // 正在回答的信号可能先到，宿主稍后才记下 ask。只为末条未回信的提问使用本机读取时刻作上界。
  const answering = !closed && h.phase === 'working' && steps.at(-1)?.kind === 'ask';
  let at = createdAt;
  for (const s of steps) {
    const until = answering && s === steps.at(-1) ? now : h.updatedAt;
    check(Number.isSafeInteger(s.at) && s.at >= at && s.at <= until);
    at = s.at;
  }
  const { roundsFrom = 0, carried = 0, extra = 0 } = h;
  check([roundsFrom, carried, extra].every(n => Number.isSafeInteger(n) && n >= 0) && roundsFrom <= steps.length);
  const rounds = [], unique = checkOwnership(all, h);
  let cycle = extra && !roundsFrom ? 0 : carried;
  let i = 0, n = 0, grants = 0, paused = false;
  const take = kind => { const s = steps[i++]; check(s?.kind === kind); return s; };
  const formatRequest = () => {
    const format = take('format');
    check(format.text?.match(/^【驿窗送审 (h[a-f\d]+)~format\d+】\n.+/)?.[1] === id);
    unique(format.askedId);
    return format.askedId;
  };
  const reply = async (original = false) => {
    while (steps[i]?.kind === 'stop') { take('stop'); take('resume'); }
    const index = i, s = take('reply');
    unique(s.key);
    const completions = [];
    let cancelledFormat;
    while (steps[i]?.kind === 'work' || (original && !cancelledFormat &&
      steps[i]?.kind === 'format' && steps[i + 1]?.kind === 'work')) {
      // Book::again 在补格式已发出后收到原信全文，原地更新 reply、清除 mending，
      // 追加自动补全步骤。仍须核请求归属，转回指向原 reply，不消费另一封回复。
      if (steps[i].kind === 'format') cancelledFormat = formatRequest();
      completions.push(completion(take('work'), completions.at(-1)));
    }
    const text = await answer(folder(home), id, ++n, s.text, completions);
    if (completions.length) check(completions.at(-1).after === Math.min([...text].length, 65537));
    return { index, key: s.key, verdict: s.verdict, text, cancelledFormat };
  };
  while (i < steps.length && steps[i].kind !== 'end') {
    if (!i) take('work');
    // allow_extra 自身就恢复了往返，下一步可能是工作摘要，也可能直接提问。
    // 仅保留最近的 roundsFrom。早先的专项授权必须在此边界之前已完成转回。
    const grant = steps[i];
    if (grant?.kind === 'work' && /^(专项续审：|Extra review: )\s*\S/.test(grant.text) && grants < extra) {
      check(!grant.auto && (i === roundsFrom || (i < roundsFrom && steps.slice(i, roundsFrom).some(s => s.kind === 'back'))));
      take('work');
      grants++;
      cycle = 0;
      paused = false;
    }
    if (rounds.length && steps[i]?.kind === 'work') take('work');
    // 原卡片重试：之前没有发出的打开失败不计轮，不跳过送达不明或已发后的错误。
    if (!rounds.length) while (steps[i]?.kind === 'fail' && steps[i].cause === 'notOpened') i++;
    const ask = take('ask');
    unique(ask.askedId);
    if (rounds.length) check(!paused && ['继续深化', '证据不足暂停'].includes(rounds.at(-1).exit));
    checkAsk(ask, h, !rounds.length, historical ? undefined : item.brief);
    if (!closed && i === steps.length && ['delivered', 'working'].includes(h.phase)) {
      check(grants === extra && h.rounds === rounds.length * 2);
      return { handoff: id, message: '送审已确认，等待回信', sent: true };
    }
    const first = await reply(true);
    let last = first, formatId = first.cancelledFormat;
    if (steps[i]?.kind === 'format') {
      check(!formatId);
      formatId = formatRequest();
      last = await reply();
    }
    const parsed = parse(last.text, last.verdict);
    const back = take('back');
    check(back.prompt === `${id}-b${last.index}` && ['waiting', 'taken', 'started'].includes(back.delivery));
    const corrected = first !== last;
    const content = corrected ? first.text + '\n\n（驿窗请 ChatGPT 补写的末尾几行）\n' + last.text : first.text;
    const previous = rounds.at(-1)?.replyIndex ?? -1;
    if (roundsFrom && previous < roundsFrom && roundsFrom <= first.index) cycle = 0;
    cycle = checkBack(back, h, parsed.exit, content, { next: cycle + 1, beforeReset: first.index < roundsFrom });
    if (steps[i]?.kind === 'wake') { check(actor === 'claude' && back.delivery === 'started'); i++; }
    if (steps[i]?.kind === 'stop') {
      i++;
      paused = true;
      if (steps[i]?.kind === 'resume') { i++; paused = false; }
    }
    // 转回状态和关闭时间会变。每一轮只用原始问答生成稳定身份，补末尾的格式不另计轮。
    const key = hash([id, title, actor, session, conversation, createdAt, ask.askedId, ask.key, ask.text, first.key, formatId, last.key, content]);
    rounds.push({ ask: ask.text, key, text: first.text, correction: corrected ? last.text : null,
      exit: parsed.exit, delivery: back.delivery, replyIndex: first.index,
      lines: corrected ? correctedLines(first.text, parsed) : parsed.lines });
  }
  if (closed) take('end');
  check(grants === extra && i === steps.length && rounds.length && h.rounds === rounds.length * 2 - 1 && (closed || h.phase === 'returned'));
  if (historical) check(item.rounds === rounds.length && item.exit === rounds.at(-1).exit);
  const { exit } = rounds.at(-1);
  const returned = rounds.every(r => r.delivery === 'started');
  const fingerprint = hash(rounds.map(r => r.key));
  const groups = historical ? [] : rounds.map((r, j) => pointsOf(r.lines, r.key, j + 1));
  const points = groups.every(g => g.length) ? groups.flat() : [];
  const message = !returned ? '已见转回记录，原会话是否开始处理待核对' : !historical && !points.length ? '回信没有按约定分条，仅可查看原文' : '';
  const base = { handoff: id, actor, closed, paused, returned, exit, rounds: rounds.length, message };
  if (historical) return { ...base, excerpt: plain(rounds[0].ask, 100), summary: plain(rounds.at(-1).text, 120) };
  return { ...base, fingerprint, points, replies: rounds.map(r => ({ text: r.text, correction: r.correction, exit: r.exit })) };
}

// 驿窗的 notOpened 还可能是超时。仅在旧卡明确因草稿未发出、新卡仍为同一份原文时区分两次尝试。
// 此处只回读已存在的记录，绝不据此发起重试。
function draftBlocked(h, item, next) {
  if (h.status !== 'failed' || h.phase !== 'failed' || h.rounds !== 0 || h.attempt !== 0 ||
      h.chatgptConversation != null || h.pending || h.mending || h.pr || (h.brief !== undefined && h.brief !== item.brief) ||
      h.error !== 'ChatGPT 输入框里有你没发出的字，驿窗没有动它，这段话没有发送。请先把那段字发出或删掉，再重试。') return false;
  const [work, fail] = h.steps;
  const name = item.actor === 'codex' ? 'Codex' : 'Claude';
  const notices = ['', `；已发到 ${name} 会话`, `；已排进 ${name} 会话的待发送队列`];
  return h.steps.length === 2 && notices.some(end => fail.text === h.error + end) && work.kind === 'work' && fail.kind === 'fail' && fail.cause === 'notOpened' &&
    !work.askedId && !fail.askedId && h.claudeSession === item.session && (h.doer === undefined ? 'claude' : h.doer) === item.actor &&
    [h.createdAt, work.at, fail.at, h.updatedAt].every(Number.isSafeInteger) &&
    h.createdAt >= Date.parse(item.at) && h.createdAt === work.at && work.at <= fail.at &&
    fail.at <= h.updatedAt && h.updatedAt < next.createdAt;
}

// 同一轮复盘只打开一次台账。原件打开和保存仍各自重读，不跨请求缓存。
async function readBook(home) {
  const all = JSON.parse(await readFile(path.join(folder(home), 'handoffs.json'), 32 * 1024 * 1024));
  check(Array.isArray(all));
  return all;
}
export async function inspectBook(home) {
  const all = await readBook(home);
  return item => inspectRelay(home, item, undefined, all);
}

export async function inspectRelay(home, item, handoff, book) {
  const historical = handoff !== undefined;
  try {
    const all = book ?? await readBook(home);
    const matches = all.filter(h => historical ? h?.id === handoff : h?.title === item.title);
    if (!matches.length) return { message: '未找到对应接力，先查原会话，不要重复发送', missing: true };
    check(matches.length === 1 || (!historical && matches.length === 2));
    for (const m of matches) check(relayId(m.id) && all.filter(h => h?.id === m.id).length === 1);
    const [candidate, earlier] = matches.sort((a, b) => b.createdAt - a.createdAt);
    if (earlier) check(draftBlocked(earlier, item, candidate));
    const source = await verify(home, candidate, item, historical, all);
    if (!historical && item.notes.length) check(item.notes[0].handoff === source.handoff);
    if (earlier) {
      check(source.sent || source.fingerprint);
      // 驿窗 book.rs 的 trim 只保留最近三份原文。旧卡被裁剪后仅接受
      // 本机已核过的同一张新卡、同一份完整问答。首次匹配、换信或旧卡明确冲突均拒绝。
      if (earlier.brief === undefined)
        check(source.fingerprint && item.notes.some(n => n.handoff === source.handoff && n.fingerprint === source.fingerprint));
      source.unsent = [earlier.id];
    }
    return source;
  } catch (err) {
    return { message: err.message === '接力未确认送达，请查原会话，不要补发' ? err.message : problem };
  }
}

export async function history(home, id) {
  try {
    const file = path.join(home, 'Documents/ChatGPT/个人/work/agent-kit/协同/runs.jsonl');
    const entries = (await readFile(file, 4 * 1024 * 1024)).split('\n').filter(x => x.trim()).map(x => JSON.parse(x))
      .filter(e => e.mode === 'MA-01' && e.kind === '真实' && /^R-\d{8}-\d+$/.test(e.run_id) && typeof e.title === 'string');
    if (!id) return { past: entries.reverse().map(e => ({ id: e.run_id, question: e.title })) };
    const match = entries.filter(e => e.run_id === id);
    check(match.length === 1);
    const e = match[0];
    const eligible = Array.isArray(e.handoffs) && e.handoffs.length === 1 && relayId(e.handoffs[0])
      && !entries.some(other => other !== e && Array.isArray(other.handoffs) && other.handoffs.includes(e.handoffs[0]));
    const source = eligible ? await inspectRelay(home, e, e.handoffs[0]) : { message: problem };
    return { historical: true, id, question: e.title, note: plain(e.note, 200), exit: e.exit, source };
  } catch {
    return { past: [], warning: '协同台账不可用或记录不唯一，暂时无法核对历史' };
  }
}
