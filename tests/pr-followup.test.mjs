import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { originDB } from "./helpers/pr-origin.mjs";
import { loadWorkflows } from "./helpers/fake-t3.mjs";

const file = fileURLToPath(new URL("../workflows/paios.ts", import.meta.url));
const ref = "Natsukashii1997/demo#42";
const args = { ref, source: "dev-run", taskId: "t1", head: "a".repeat(40), evidence: "f".repeat(64), implementer: "claude", reviewer: "codex" };
const proof = { ref, branch: "paios/t1", exceptions: 0, reasons: [], exception_paths: [], remote: "9".repeat(64), evidence: args.evidence, head: "a".repeat(40), base: "b".repeat(40), action: "conflict" };
proof.origin = { kind: "t3", status: "matched", taskId: args.taskId, source: args.source };
const commit = "c".repeat(40);
const start = async (wf, payload = args) => {
  const receipt = await wf.run("paios-pr-order", { items: [payload] });
  return receipt.outcome === "completed" ? receipt.value[0] : receipt;
};
function fixture(options = {}, store = new Map()) {
  const calls = [], agents = [];
  const wf = loadWorkflows(file, {
    DatabaseSync: originDB(() => wf, options.mutate),
    sh(cmd, argv) {
      if (cmd === "swift") return { code: 0, out: options.deny ? "cancel" : "approved" };
      if (argv[3] === "--guard") return { code: 0, out: JSON.stringify(options.read?.(0, argv) ?? proof) };
      calls.push([cmd, ...argv]);
      assert.equal(cmd, "python3");
      assert.match(argv[1], /scripts\/pr_followup\.py$/);
      assert.equal(argv[2], ref);
      const state = options.read?.(calls.length, argv) ?? proof;
      if (argv.includes("--candidate")) {
        const commit = argv[argv.indexOf("--candidate") + 1];
        const verification = { command: ["git", "--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--check", state.head, commit, "--", "file"],
          exit: 0, commit, log: ["a".repeat(64), "b".repeat(64)], digest: "d".repeat(64), ...options.verify };
        return { code: 0, out: JSON.stringify({ ...state, verification, ...(argv.includes("--retain") && { bundle: commit + ".bundle" }) }) };
      }
      return { code: 0, out: JSON.stringify(state) };
    },
    async agent(name, cfg) {
      agents.push([name, cfg]);
      const value = name.startsWith("repair") ?
        { commit, passed: true, tests: "node --test, 8 通过", blocked: "" } :
        { commit, passed: true, verdict: "pass", issues: [], tests: "独立执行 8 通过" };
      return options.answer?.(name, value) ?? { outcome: "done", value };
    },
  }, store);
  return { wf, calls, agents };
}

test("合并官分流、实时版本与本地候选的真实 Git 校验", () => {
  const r = spawnSync(process.platform === "darwin" ? "/usr/bin/python3" : "python3",
    ["-B", "-m", "unittest", "discover", "-s", "tests", "-p", "pr_followup_test.py"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("另一个 AI 审查通过仍是待测本地提交，不能当成项目测试已通过", async () => {
  const { wf, calls, agents } = fixture();
  const r = await start(wf);
  assert.equal(r.outcome, "completed");
  assert.equal(r.value.status, "needs_tests");
  assert.equal(r.value.commit, commit);
  assert.equal(r.value.ref, ref);
  assert.equal(r.value.bundle, commit + ".bundle");
  assert.deepEqual(agents.map(x => x[1].model.instanceId), ["claudeAgent", "codex"]);
  assert.match(agents[0][1].brief, /不得推送/);
  assert.ok(agents[1][1].brief.includes(commit));
  assert.equal(calls.filter(c => c.includes("--candidate")).length, 2);
});


test("不接受跨仓替换、换版、回读不完整、已交出、暂缓或本人例外", async () => {
  for (const change of [{ ref: "Natsukashii1997/y#1" }, { evidence: "9".repeat(64) },
    { head: "abc" }, ...["unknown", "hold", "merged", "closed", "decision", "executor",
      "outside"].map(action => ({ action }))]) {
    const { wf, agents } = fixture({ read: () => ({ ...proof, ...change }) });
    assert.equal((await start(wf)).outcome, "stopped");
    assert.equal(agents.length, 0);
  }
  for (const change of [{ reviewer: args.implementer }, { ref: "Natsukashii1997/../x#1" }, { evidence: "ff" }]) {
    const { wf, calls } = fixture();
    assert.equal((await start(wf, { ...args, ...change })).outcome, "stopped");
    assert.equal(calls.length, 0);
  }
});

test("消息不明不重发，同证据只派一次，执行方和审查方都不回退", async () => {
  const { wf, agents } = fixture({ answer: () => ({ outcome: "failed", reason: "timeout" }) });
  assert.equal((await start(wf)).outcome, "stopped");
  assert.match((await start(wf)).reason, /已有运行/);
  assert.equal(agents.length, 1);
});

test("两个并发请求仅一个认领，回执重复不再派", async () => {
  const { wf, agents } = fixture();
  const both = await Promise.all([start(wf), start(wf)]);
  assert.deepEqual(both.map(x => x.outcome).sort(), ["completed", "stopped"]);
  assert.equal(agents.length, 2);
  assert.match((await start(wf)).reason, /已有运行/);
});

test("启动、实现和核对任一处发生漂移，都不能返回候选", async () => {
  for (const n of [2, 3, 4]) {
    const { wf, agents } = fixture({ read: i => i === n ? { ...proof, evidence: "1".repeat(64) } : proof });
    assert.equal((await start(wf)).outcome, "stopped");
    assert.equal(agents.length, n - 2);
  }
});

test("独立审查不通过最多返工一次，重读新候选", async () => {
  for (const always of [true, false]) {
    const next = "d".repeat(40);
    const { wf, agents } = fixture({ answer(name, value) {
      if (name.endsWith("-1")) value.commit = next;
      if (name.startsWith("independent") && (always || name.endsWith("-0")))
        Object.assign(value, { verdict: "fix", issues: ["少保留一边的修改"] });
      return { outcome: "done", value };
    } });
    const r = await start(wf);
    assert.equal(r.outcome, always ? "stopped" : "completed");
    if (!always) assert.equal(r.value.commit, next);
    assert.equal(agents.length, 4);
    assert.match(agents[2][1].brief, /少保留一边/);
  }
});

test("空测试、没有 SHA、错版通过或审查带阻塞不算候选", async () => {
  for (const [channel, patch] of [["repair", { blocked: "需要产品选择" }], ["repair", { tests: " " }],
    ["repair", { commit: "old" }], ["independent", { tests: "" }], ["independent", { issues: ["仍有问题"] }],
    ["independent", { commit: "b".repeat(40) }]]) {
    const { wf } = fixture({ answer: (name, value) => ({ outcome: "done", value:
      name.startsWith(channel) ? { ...value, ...patch } : value }) });
    assert.equal((await start(wf)).outcome, "stopped");
  }
});


test("实现或复测报告失败不能靠非空描述通过，返修必须换提交", async () => {
  for (const role of ["repair", "independent", "same"]) {
    const { wf } = fixture({ answer(name, value) {
      if (name.startsWith(role)) Object.assign(value, { tests: "失败", passed: false });
      if (role === "same" && name === "independent-0") Object.assign(value, { verdict: "fix", issues: ["漏了一个分支"] });
      return { outcome: "done", value };
    } });
    assert.equal((await start(wf)).outcome, "stopped");
  }
});

test("待复核替代、审查、交出或 issue 的 PR 由 AI 只读取证，不能改判为已解决或批准", async () => {
  for (const action of ["check_replacement", "issue", "review", "handoff"]) {
    const { wf, agents } = fixture({ read: () => ({ ...proof, action }),
      answer: () => ({ outcome: "done", value: { head: proof.head, finding: "缺回执", evidence: "核对提交",
        next: "原会话核对", ownerQuestion: "" } }) });
    const r = await start(wf);
    assert.equal(r.value?.status, "investigated");
    assert.equal(agents.length, 1);
    assert.match(agents[0][1].brief, /只读取证/);
  }
});


test("领取前读失败可安全再查，证据不同可以重新处理", async () => {
  let evidence = args.evidence;
  const { wf, agents } = fixture({ read: n => n === 2 ? {} : { ...proof, evidence } });
  assert.equal((await start(wf)).outcome, "stopped");
  assert.equal(agents.length, 0);
  assert.equal((await start(wf)).value?.status, "needs_tests");
  evidence = "e".repeat(64);
  assert.equal((await start(wf, { ...args, evidence })).value?.status, "needs_tests");
  assert.equal(agents.length, 4);
});

test("远端其他引用出现变化即停，不能把并发写当作本次成功", async () => {
  for (const n of [2, 3, 4]) {
    const { wf } = fixture({ read: i => i === n ? { ...proof, remote: "0".repeat(64) } : proof });
    assert.equal((await start(wf)).outcome, "stopped");
  }
});

test("直接点工作流、本人验证未完成、原任务或 PR 对不上都不能开工", async () => {
  const { wf, agents } = fixture();
  assert.equal((await wf.run("paios-pr-followup", args)).outcome, "stopped");
  assert.equal(agents.length, 0);
  for (const options of [{ deny: true }, ...[
    "DELETE FROM workflow_run_references",
    "UPDATE workflow_runs SET idempotency_key='other' WHERE run_id='dev-run'",
    "UPDATE workflow_run_references SET url='https://github.com/Natsukashii1997/demo/pull/41'",
    "DELETE FROM workflow_steps WHERE name='head-0'",
    "UPDATE workflow_steps SET result_json='false' WHERE name='owner'",
    "UPDATE workflow_runs SET parent_run_id='bogus' WHERE workflow='paios-pr-followup'",
    "UPDATE workflow_runs SET parent_wait='other' WHERE workflow='paios-pr-followup'",
    "UPDATE workflow_runs SET idempotency_key='reused' WHERE workflow='paios-pr-followup'",
    "UPDATE workflow_steps SET ended_at='2020-01-01T00:00:00.000Z' WHERE name='owner'",
  ].map(sql => ({ mutate: db => db.exec(sql) }))]) {
    const f = fixture(options);
    assert.equal((await start(f.wf)).outcome, "stopped");
    assert.equal(f.agents.length, 0);
  }
  for (const change of [{ source: "wrong" }, { taskId: "wrong" }, { ref: "Natsukashii1997/demo#41" }, { head: "c".repeat(40) }])
    assert.equal((await start(wf, { ...args, ...change })).outcome, "stopped");
  assert.equal(agents.length, 0);
});

test("实测进程凭据必须完整且对应当前候选", async () => {
  for (const verify of [{ exit: 2 }, { command: [] }, { commit: proof.head }, { log: [] }, { digest: "" }]) {
    const f = fixture({ verify });
    assert.equal((await start(f.wf)).outcome, "stopped");
  }
});

test("有合并例外只读取证，告诉核查方实际理由和路径，不发修复任务", async () => {
  const { wf, agents } = fixture({ read: () => ({ ...proof, exceptions: 1, reasons: ["敏感路径"], exception_paths: ["gate.py"] }),
    answer: () => ({ outcome: "done", value: { head: proof.head, finding: "存在例外", evidence: "检查了路径", next: "查已定范围", ownerQuestion: "" } }) });
  assert.equal((await start(wf)).value?.status, "investigated");
  assert.equal(agents.length, 1);
  assert.equal(agents[0][0], "audit");
  assert.match(agents[0][1].brief, /敏感路径.*gate.py/);
});

test("受信进程只证明 Git 核验，CI 修复仍须原任务取得实际项目测试", async () => {
  const { wf } = fixture({ read: () => ({ ...proof, action: "ci" }) });
  const r = await start(wf);
  assert.equal(r.value.status, "needs_tests");
  assert.equal(r.value.process.commit, commit);
  assert.equal(r.value.process.exit, 0);
});

test("第六、七版原任务也须核准最后一次完整提交，缺版本和旧分支停办", async () => {
  for (const version of [5, 6, 7]) {
    const { wf } = fixture({ mutate: db => db.prepare("UPDATE workflow_runs SET version=? WHERE run_id='dev-run'").run(version) });
    assert.equal((await start(wf)).outcome, version === 5 ? "stopped" : "completed");
  }
  const f = fixture({ read: () => ({ ...proof, branch: "paios/t2" }) });
  assert.equal((await start(f.wf)).outcome, "stopped");
  assert.equal(f.agents.length, 0);
});

test("无原始证据、非原分支或只剩人工决策时，不触发本人验证", async () => {
  for (const data of [{ branch: "other" }, { action: "decision" }, { head: commit }]) {
    const f = fixture({ read: () => ({ ...proof, ...data }) });
    assert.equal((await start(f.wf)).outcome, "stopped");
    assert.ok(!f.wf.log.includes("step owner"));
  }
});

test("相同原任务幂等键有两条运行，即使预检声称匹配也在本人验证前停", async () => {
  const f = fixture({ mutate: db => db.exec(
    "INSERT INTO workflow_runs(run_id,workflow,idempotency_key) VALUES ('other','paios-dev','dev/t1/')") });
  assert.equal((await start(f.wf)).outcome, "stopped");
  assert.ok(!f.wf.log.includes("step owner"));
  assert.equal(f.wf.records.length, 1);
  assert.equal(f.agents.length, 0);
});

test("脚本退出成功仍须唯一同源的 T3 回执，确认后变更也不能认领", async () => {
  for (const origin of [null, { ...proof.origin, status: "unverified" }, { ...proof.origin, kind: "desktop" },
    { ...proof.origin, source: "other" }, { ...proof.origin, taskId: "other" }]) {
    const f = fixture({ read: () => ({ ...proof, origin }) });
    assert.equal((await start(f.wf)).outcome, "stopped");
    assert.ok(!f.wf.log.includes("step owner"));
    assert.equal(f.wf.records.length, 1);
  }
  const f = fixture({ read: i => i > 0 ? { ...proof, origin: null } : proof });
  assert.equal((await start(f.wf)).outcome, "stopped");
  assert.equal(f.agents.length, 0);
});
