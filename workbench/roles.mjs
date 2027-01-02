// 负责人设置（#161）：每个环节的首选和备用。工作台写，工作流开工时只读一次。模型和档位取本机 T3 的实时清单，不写死。
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PEOPLE, ROLES, parseRoles, rolePicks, samePick } from '../scripts/paios-lib.mjs';
import { hash } from './journal.mjs';

// 没有设置时工作流照这套走，与 workflows/paios.ts 的 MODELS、IMPL_FALLBACK、REVIEW_ORDER 一致（tests/roles.test.mjs 对账）
export const DEFAULTS = {
  claude: { who: 'claude', model: 'claude-opus-5-5', level: 'high' },
  codex: { who: 'codex', model: 'gpt-6.2-sol', level: 'high' },
  antigravity: { who: 'antigravity', model: 'gemini-4-neon' },
};
export const FALLBACK = { claude: 'antigravity', antigravity: 'claude', codex: 'claude' };
export const ORDER = ['codex', 'claude', 'antigravity'];
// 默认顺序是三家排队，这里只取前两家。写代码的不审自己，所以审查要先去掉他
export function defaultRoles(writer) {
  const pair = (first, backup) => ({ first: DEFAULTS[first], backup: DEFAULTS[backup] });
  const others = ORDER.filter(x => x !== writer);
  return { plan: pair(writer, others[0]), impl: pair(writer, FALLBACK[writer]), review: pair(...others) };
}

// 页面画分工用：每个环节平时由哪家做。审查的首选就是写代码的那个型号时，工作流会直接用备用。没设置过或设置坏了是 null，页面照默认画
export const crewOf = roles => roles && {
  plan: roles.plan.first.who, impl: roles.impl.first.who,
  review: rolePicks(roles, 'review').find(x => !samePick(x, roles.impl.first)).who,
};

// 额度提醒用：每个环节会用到谁，首选在前、备用在后。审查要去掉写代码的那个型号，和 crewOf 同一个道理
export const staffOf = roles => Object.fromEntries(ROLES.map(k => [k, rolePicks(roles, k).filter(x => k !== 'review' || !samePick(x, roles.impl.first)).map(x => x.who)]));

const CACHE = { claude: 'claudeAgent', codex: 'codex', antigravity: 'antigravity' };
const LEVEL_ID = { claude: 'effort', codex: 'reasoningEffort', antigravity: 'thought_level' };
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
// Antigravity 的清单里混着 Claude 的模型，只列 Gemini，免得写和审其实是同一家
const OWN = { antigravity: /^gemini-/ };
const shortName = name => name.replace(/^Claude /, '').replace(/^(GPT-[\d.]+)-/, '$1 ');

export function peopleOf(who, cache) {
  const models = (Array.isArray(cache?.models) ? cache.models : [])
    .filter(m => typeof m?.slug === 'string' && (OWN[who]?.test(m.slug) ?? true))
    .map(m => {
      const options = m.capabilities?.optionDescriptors?.find(o => o?.id === LEVEL_ID[who])?.options ?? [];
      return { id: m.slug, name: shortName(String(m.name ?? m.slug)), levels: LEVELS.filter(x => options.some(o => o?.id === x)) };
    });
  return { ready: cache?.status === 'ready', models };
}

// 这一件临时换的人（#195）：只换首选。备用照设置；设置里的备用和新首选是同一家，就用原来的首选当备用
export const mergePicks = (base, picks) => Object.fromEntries(ROLES.map(k => {
  const x = picks?.[k];
  return [k, x ? { first: x, backup: [base[k].backup, base[k].first].find(y => y && y.who !== x.who) ?? null } : base[k]];
}));

export function createRoles({ file, cacheDir, writer, scores = () => null, HttpError }) {
  const fail = (message, code = 'ROLES_INVALID', status = 400) => { throw new HttpError(status, code, message); };

  // 损坏和没有是两回事：没有就照默认走，损坏时工作流会停下不派，页面要说清
  async function load() {
    let text;
    try { text = await fs.readFile(file, 'utf8'); } catch (err) {
      return err.code === 'ENOENT' ? { revision: 'none', roles: null, problem: '' } : { revision: 'unreadable', roles: null, problem: '文件读不出来' };
    }
    const { roles, why } = parseRoles(text);
    return { revision: hash(text), roles, problem: why };
  }
  async function people() {
    const read = async who => {
      const cache = await fs.readFile(path.join(cacheDir, `${CACHE[who]}.json`), 'utf8').then(JSON.parse).catch(() => null);
      return [who, peopleOf(who, cache)];
    };
    return Object.fromEntries(await Promise.all(Object.keys(PEOPLE).map(read)));
  }
  async function list() {
    const [now, all] = await Promise.all([load(), people()]);
    return { ...now, saved: Boolean(now.roles), crew: crewOf(now.roles), roles: now.roles ?? defaultRoles(await writer()), people: all, scores: await scores() };
  }
  // 型号在不在清单里、有没有这个档位；known 里的是原来就存着的，不拦
  function check(list, all, known = []) {
    for (const x of list) {
      if (known.includes(JSON.stringify(x))) continue;
      const model = all[x.who].models.find(m => m.id === x.model);
      if (!model) fail(`${PEOPLE[x.who]} 现在没有 ${x.model} 这个模型，请重新选`);
      if (x.level && !model.levels.includes(x.level)) fail(`${model.name} 没有这个档位，请重新选`);
    }
  }
  // 派一件活时临时换人：合上设置算出这一件真正用的整份分工，选错了当场说。没换就是 null，照设置走
  async function forOne(picks) {
    if (picks === undefined || picks === null) return null;
    if (typeof picks !== 'object' || Array.isArray(picks) || Object.keys(picks).some(k => !ROLES.includes(k))) fail('换的人没看懂，请重新选');
    const mine = Object.fromEntries(Object.entries(picks).filter(([, x]) => x));
    if (!Object.keys(mine).length) return null;
    const { roles: saved, problem } = await load();
    if (problem) fail(`负责人设置用不了（${problem}），先到设置的「负责人」里重新保存`, 'ROLES_BROKEN', 409);
    const { roles, why } = parseRoles(JSON.stringify({ version: 1, roles: mergePicks(saved ?? defaultRoles(await writer()), mine) }));
    if (!roles) fail(why);
    const clean = Object.fromEntries(Object.keys(mine).map(k => [k, roles[k].first]));
    check(Object.values(clean), await people());
    return { picks: clean, roles, crew: crewOf(roles) };
  }

  async function write(body) {
    const now = await load();
    if (body?.revision !== now.revision) fail('负责人设置在别处改过了', 'ROLES_CHANGED', 409);
    const { roles, why } = parseRoles(JSON.stringify({ version: 1, roles: body.roles }));
    if (!roles) fail(why);
    const all = await people();
    // 原来就存着的和默认的选法不拦：T3 一时读不到清单时，改别的环节、按默认重新保存都能成
    const kept = [...Object.values(DEFAULTS), ...(now.roles ? ROLES.flatMap(k => rolePicks(now.roles, k)) : [])].map(x => JSON.stringify(x));
    check(ROLES.flatMap(k => rolePicks(roles, k)), all, kept);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temp, JSON.stringify({ version: 1, roles }, null, 1), { flag: 'wx', mode: 0o600, flush: true });
      await fs.rename(temp, file);
    } catch {
      await fs.unlink(temp).catch(() => {});
      fail('没有保存成功，请检查本机存储后再试', 'ROLES_WRITE', 500);
    }
    return list();
  }
  // 型号编号 → 页签里的叫法，流程页和报告照这个写，两处不会各叫各的
  const names = async () => Object.fromEntries(Object.values(await people()).flatMap(x => x.models.map(m => [m.id, m.name])));
  // 核对和写入排成一队，两个窗口同时保存时后一个会看到前一个的结果
  let chain = Promise.resolve();
  function save(body) {
    const run = chain.then(() => write(body));
    chain = run.catch(() => {});
    return run;
  }
  // 给 /api/state：页面画分工用的 roles，没设置过是 null；额度提醒用的 staff 是下一次派活真会用到的人，没设置过照默认，设置坏了是 null
  async function now() {
    const { roles, problem } = await load();
    return { roles: crewOf(roles), staff: problem ? null : staffOf(roles ?? defaultRoles(await writer())) };
  }
  // 约好的一件换过人：那一页照它画。约好以后又改了设置，两边可能合不上（例如没人能审），那就说明白，不抛错
  async function crewFor(picks) {
    const { roles: saved, problem } = await load();
    const { roles, why } = problem ? { why: problem } : parseRoles(JSON.stringify({ version: 1, roles: mergePicks(saved ?? defaultRoles(await writer()), picks) }));
    return roles ? { crew: crewOf(roles) } : { crew: null, clash: why };
  }
  return { list, save, names, now, forOne, crewFor };
}
