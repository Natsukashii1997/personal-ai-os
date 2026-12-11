// 假的 T3 运行环境：把 workflows/*.ts 去掉类型后真的执行起来，按脚本回放执行方、gh 命令和提问，用来测工作流自己的分支走向。
// 只模拟工作流用到的那几样（step、agent.try、ask、stop、invoke、store、pullRequests.wait、Effect.gen 等），不是 T3 的实现；
// 在这里通过只能算「替身通过」，真实 T3 里的重放、并发、超时都没覆盖。
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

class Eff {
  constructor(run) { this.run = run; }
  *[Symbol.iterator]() { return yield this; }
}
const eff = (run) => new Eff(run);
async function drive(gen) {
  let r = gen.next();
  while (!r.done) {
    let v;
    let err;
    let threw = false;
    try { v = await r.value.run(); } catch (e) { threw = true; err = e; }
    r = threw ? gen.throw(err) : gen.next(v);
  }
  return r.value;
}
export class Stop extends Error {
  constructor(kind, reason) { super(reason); this.kind = kind; this.reason = reason; }
}
const some = (value) => ({ _tag: "Some", value });
const none = { _tag: "None" };
// 数据格式：只实现工作流用到的那几种，按声明核对类型，多出来的字段丢掉（和 Effect Schema 解码结构体的默认做法一样）。
// store 的读写、步骤结果、工作流的输入和返回值都过这一关：别处写进 store 的东西格式不对，真 T3 里读到就失败，这里也失败
const bad = (want, v, at) => { throw new Error(`数据格式不对（${at}）：要 ${want}，实际 ${v === undefined ? "没有" : JSON.stringify(v)}`); };
const prim = (type) => ({ parse: (v, at) => (typeof v === type ? v : bad(type, v, at)) });
const Schema = {
  String: prim("string"), Number: prim("number"), Boolean: prim("boolean"), Void: { parse: () => undefined },
  Literals: (all) => ({ parse: (v, at) => (all.includes(v) ? v : bad(all.join(" / "), v, at)) }),
  NullOr: (s) => ({ parse: (v, at) => (v === null ? null : s.parse(v, at)) }),
  Array: (s) => ({ parse: (v, at) => (Array.isArray(v) ? v.map((x, i) => s.parse(x, `${at}[${i}]`)) : bad("数组", v, at)) }),
  optional: (s) => ({ optional: true, parse: (v, at) => (v === undefined ? undefined : s.parse(v, at)) }),
  Struct: (fields) => ({ fields, parse: (v, at) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) bad("对象", v, at);
    return Object.fromEntries(Object.entries(fields).filter(([k, s]) => !(s.optional && v[k] === undefined)).map(([k, s]) => [k, s.parse(v[k], `${at}.${k}`)]));
  } }),
};
const parse = (schema, v, at) => (schema && schema !== P && schema.parse ? schema.parse(v, at) : v);
// 什么都能点、能调、能 new 的占位（Schema、Duration、Schedule 这些只是描述，不参与走向）
const P = new Proxy(function () {}, { get: (_, k) => (k === "then" || typeof k === "symbol" ? undefined : P), apply: () => P, construct: () => P });

// script: { agent(name, cfg), sh(cmd, args), ask(name, cfg), prWait(name, pr, opts), invoke(name, wf, payload), writeFile(path, text), now() }；store 是 Map。
// records 按真实 T3 库的样子记下每次运行和每一步（父子关系、幂等键、步骤名和结果），tests/helpers/t3-db.mjs 的 makeT3Db 能直接写成库；
// started 是工作流自己用 start 启动、还没跑的运行
export function loadWorkflows(file, script = {}, store = new Map()) {
  const log = [];
  const threads = [];
  const registry = [];
  const records = [];
  const started = [];
  const current = new AsyncLocalStorage();
  const now = script.now ?? Date.now;
  class Clock extends Date {
    constructor(...a) { super(...(a.length ? a : [now()])); }
    static now() { return now(); }
  }
  const at = () => new Date(now()).toISOString();
  // 记一步：做完记结果，抛错记失败。库里存的是值本身：执行方做完的存它交回的结果，等到的存等到的东西，没等到的是空
  const stored = (v) => (v?._tag === "Some" ? v.value : v?._tag === "None" ? null : v?.outcome === "done" ? v.value : v?.outcome === "failed" ? null : v);
  const note = (name, kind, f, extra = {}) => eff(async () => {
    const s = { name, kind, from: at(), to: null, result: null, failed: null, ...extra };
    current.getStore()?.steps.push(s);
    try { const v = await f(s); s.to = at(); s.result = stored(v) ?? null; return v; } catch (e) { s.to = at(); s.failed = String(e.message ?? e); throw e; }
  });
  const Effect = {
    gen: (f) => eff(() => drive(f())),
    fn: (f) => (...a) => eff(() => drive(f(...a))),
    sync: (f) => eff(async () => f()),
    suspend: (f) => eff(() => f().run()),
    map: (e, f) => eff(async () => f(await e.run())),
    tryPromise: (f) => eff(() => f()),
    fail: (e) => eff(async () => { throw e; }),
    all: (list) => eff(async () => { const out = []; for (const e of list) out.push(await e.run()); return out; }),
  };
  const Option = { isSome: (o) => Boolean(o) && o._tag === "Some", isNone: (o) => !o || o._tag !== "Some", getOrElse: (o, f) => (o && o._tag === "Some" ? o.value : f()), some, none: () => none };
  const entry = (key, schema) => {
    const read = () => (store.has(key) ? some(parse(schema, store.get(key), `store ${key}`)) : none);
    const write = (v) => { store.set(key, parse(schema, v, `store ${key}`)); };
    return {
      get get() { return eff(async () => read()); },
      set: (v) => eff(async () => write(v)),
      update: (f) => eff(async () => write(f(read()))),
      get delete() { return eff(async () => { store.delete(key); }); },
    };
  };
  const runWf = async (wf, payload, { key, wait } = {}) => {
    const n = records.filter((r) => r.workflow === wf.name).length;
    const rec = { id: `run-${wf.name}${n ? `-${n + 1}` : ""}`, workflow: wf.name, version: wf.version, key, title: key, status: "running", detail: null, result: null, input: payload, from: at(), to: null, parent: current.getStore()?.id ?? null, wait: wait ?? null, steps: [] };
    records.push(rec);
    const end = (status, over) => { Object.assign(rec, { status, to: at(), ...over }); };
    try {
      const value = await current.run(rec, async () => parse(wf.opts.returns, await wf.fn(parse(wf.opts.payload, payload, `${wf.name} 的输入`), { id: rec.id }).run(), `${wf.name} 的返回值`));
      end("completed", { result: value });
      return { outcome: "completed", value };
    } catch (e) {
      if (!(e instanceof Stop)) { end("failed", { detail: String(e.message) }); throw e; }
      end(e.kind, { detail: e.reason });
      return { outcome: e.kind, reason: e.reason };
    }
  };
  const T3 = {
    workflow: (name, opts, fn) => { const wf = { name, version: opts.version, opts, fn }; registry.push(wf); return wf; },
    step: (name, opts, e) => note(name, "step", async () => { log.push(`step ${name}`); return parse(opts?.returns, await e.run(), `步骤 ${name}`); }),
    stop: (reason) => eff(async () => { throw new Stop("stopped", reason); }),
    skip: (reason) => eff(async () => { throw new Stop("skipped", reason); }),
    title: (t) => eff(async () => { const r = current.getStore(); if (r) r.title = t; }),
    tags: () => eff(async () => {}),
    // 派活的最终参数（展开、覆盖之后真正交给 T3 的那个对象）：必须 full-access，且在从 origin/main 开的 worktree 里做；不是就当场抛错
    agent: { try: (name, cfg) => note(name, "agent", async (s) => {
      log.push(`agent ${name}`);
      const t = { name, runtimeMode: cfg?.runtimeMode, workspace: cfg?.workspace };
      threads.push(t);
      if (t.runtimeMode !== "full-access" || t.workspace?.type !== "worktree" || t.workspace?.baseRef !== "origin/main") throw new Error(`派活参数不对（${name}）：runtimeMode ${JSON.stringify(t.runtimeMode)}，workspace ${JSON.stringify(t.workspace)}`);
      s.who = cfg.model?.instanceId === "claudeAgent" ? "claude" : cfg.model?.instanceId;
      const r = await script.agent(name, cfg);
      if (r.outcome !== "done") s.failed = String(r.reason);
      return r.outcome === "done" ? { ...r, value: parse(cfg.returns, r.value, `执行方 ${name} 交回的结果`) } : r;
    }) },
    ask: (name, cfg) => note(name, "ask", async () => { log.push(`ask ${name}`); const a = script.ask ? await script.ask(name, cfg) : null; return a ? some(a) : none; }),
    invoke: (name, wf, payload, opts) => note(name, "wait", async () => {
      log.push(`invoke ${name}`);
      const run = (w, p) => runWf(w, p, { key: opts?.key, wait: name });
      return script.invoke ? script.invoke(name, wf, payload, run) : run(wf, payload);
    }),
    start: (wf, payload, opts) => eff(async () => { const r = { runId: `started-${started.length + 1}`, workflow: wf.name, version: wf.version, payload: parse(wf.opts.payload, payload, `${wf.name} 的输入`), key: opts?.key }; started.push(r); return r; }),
    runs: ({ workflow, keyPrefix }) => eff(async () => [...records, ...started].filter((r) => r.workflow === workflow.name && String(r.key ?? "").startsWith(keyPrefix))),
    store: {
      entry,
      entries: (prefix, schema) => eff(async () => [...store].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value: parse(schema, value, `store ${key}`) }))),
      transaction: (e) => e,
    },
    pullRequests: { wait: (name, pr, opts) => note(name, "wait", async () => { log.push(`wait ${name}`); const r = await script.prWait(name, pr, opts); return r ? some(r) : none; }), act: (_pr, what) => eff(async () => { log.push(`act ${what}`); }) },
    sleep: (name) => eff(async () => { log.push(`sleep ${name}`); }),
    every: P, daily: P, Tick: P,
  };
  const execFile = (cmd, args, _opts, cb) => {
    Promise.resolve(script.sh(String(cmd).split("/").pop(), args)).then((r) => {
      const code = r && typeof r.code === "number" ? r.code : 0;
      cb(code ? Object.assign(new Error("exit"), { code }) : null, (r && r.out) || "", "");
    }, (e) => cb(Object.assign(e, { code: 1 }), "", String(e)));
  };
  const src = stripTypeScriptTypes(readFileSync(file, "utf8")).replace(/^import .*$/gm, "").replace(/^export default /m, "");
  const names = ["T3", "Schema", "Effect", "Option", "Duration", "Schedule", "execFile", "spawn", "homedir", "existsSync", "mkdirSync", "readFileSync", "writeFileSync", "Date"];
  new Function(...names, src)(T3, Schema, Effect, Option, P, P, execFile, () => ({ unref() {} }), () => "/home/test", () => false, () => {}, () => "", script.writeFile ?? (() => {}), Clock);
  const find = (name, version) => registry.filter((w) => w.name === name && (version === undefined || w.version === version)).sort((a, b) => b.version - a.version)[0];
  return { log, threads, store, registry, records, started, find, run: (name, payload, version, key) => runWf(find(name, version), payload, { key }) };
}
