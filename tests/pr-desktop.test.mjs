import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { originDB } from "./helpers/pr-origin.mjs";
import { loadWorkflows } from "./helpers/fake-t3.mjs";

const file = fileURLToPath(new URL("../workflows/paios.ts", import.meta.url));
const input = {
  ref: "Natsukashii1997/demo#42", head: "a".repeat(40), evidence: "b".repeat(64),
  taskId: "codex-23", source: "desktop/" + "c".repeat(64), implementer: "claude", reviewer: "codex",
};
const state = {
  ref: input.ref, branch: "codex/23-fix", head: input.head, evidence: input.evidence, remote: "d".repeat(64),
  base: "e".repeat(40), action: "review", exceptions: 0, reasons: [], exception_paths: [],
  origin: { status: "matched", kind: "desktop", issue: "Natsukashii1997/demo#23", source: input.source, taskId: input.taskId },
};

function harness({ mutate, deny, at = () => state, store } = {}) {
  const checks = [], agents = [];
  let reads = 0;
  const wf = loadWorkflows(file, {
    DatabaseSync: originDB(() => wf, mutate),
    sh(cmd, argv) {
      if (cmd === "swift") {
        checks.push(argv.at(-1));
        return { code: 0, out: deny ? "cancel" : "approved" };
      }
      assert.equal(cmd, "python3");
      assert.ok(argv.includes("--guard"));
      return { code: 0, out: JSON.stringify(at(++reads)) };
    },
    async agent(name, cfg) {
      agents.push([name,cfg.brief]);
      if (name.startsWith("repair-")) return { outcome: "failed", reason: "隔离测试不实际修复" };
      return { outcome: "done", value: { head: input.head, finding: "需补审", evidence: "核对", next: "补审", ownerQuestion: "" } };
    },
  }, store);
  return { checks, agents, wf, start: (p = input) => wf.run("paios-pr-order", { items: [p] }) };
}

test("桌面交接走原本人验证和子运行，审核只查证，同证据不重复", async () => {
  for (const provider of ["codex", "claude"]) {
    const taskId = provider + "-23";
    const f = harness({ at: () => ({ ...state, branch: provider + "/23-fix", origin: { ...state.origin, taskId } }) });
    const first = await f.start({ ...input, taskId });
    assert.equal(first.value?.[0]?.value?.status, "investigated");
    await f.start({ ...input, taskId });
    assert.equal(f.checks.length, 1);
    assert.match(f.checks[0], /demo#42.*#23/);
    assert.equal(f.agents.length, 1);
    assert.equal(f.agents[0][0], "audit");
    assert.match(f.agents[0][1], /demo#23/);
    assert.match(f.agents[0][1], /禁止编辑/);
  }
});

test("没有受信脚本实时匹配时连验证都不发起", async () => {
  for (const delta of [{ origin: undefined }, { branch: "codex/24-fix" }, { branch: "paios/codex-23" },
    { evidence: "f".repeat(64) }, { action: "hold" }, { action: "outside" }, { head: "b".repeat(40) },
    ...[{ source: "" },{ kind: "t3" },{ status: "unverified" },{ issue: "Natsukashii1997/other#23" },
        { taskId: "codex-24" }].map(x => ({ origin: { ...state.origin, ...x } }))]) {
    const f = harness({ at: () => ({ ...state, ...delta }) });
    assert.equal((await f.start()).outcome, "stopped");
    assert.deepEqual([f.checks.length, f.agents.length], [0,0]);
  }
  const f = harness();
  await f.start({ ...input, source: "desktop/" + "0".repeat(64) });
  assert.equal(f.checks.length, 0);
});

test("直接启动、取消验证、确认后换单、父预检缺失或被替换、过期、冒领均不派发", async () => {
  const f = harness();
  assert.equal((await f.wf.run("paios-pr-followup", input)).outcome, "stopped");
  assert.equal(f.agents.length, 0);
  for (const opt of [{ deny: true }, { at: i => i < 3 ? state : { ...state, origin: null } },
    ...["DELETE FROM workflow_steps WHERE name LIKE 'preview-%'",
        "UPDATE workflow_steps SET result_json='{}' WHERE name LIKE 'preview-%'",
        "UPDATE workflow_steps SET ended_at='2020-01-01T00:00:00Z' WHERE name='owner'",
        "UPDATE workflow_runs SET parent_wait='other' WHERE workflow='paios-pr-followup'"]
      .map(sql => ({ mutate: db => db.exec(sql) }))]) {
    const g = harness(opt);
    await g.start();
    assert.equal(g.checks.length, 1);
    assert.equal(g.agents.length, 0);
  }
});

test("任务关联成立但缺目标或验收时，冲突只核查，本人能看到完整版本", async () => {
  const f = harness({ at: () => ({ ...state, action: "conflict", origin: { ...state.origin, task_ready: false } }) });
  await f.start();
  assert.deepEqual(f.agents.map(x => x[0]), ["audit"]);
  assert.match(f.agents[0][1], /验收/);
  assert.ok(f.checks[0].includes(input.head));
});

test("桌面冲突具备验收依据且无例外时，本人核准后才进入本地修复", async () => {
  const ready = { ...state, action: "conflict", origin: { ...state.origin, task_ready: true } };
  for (const [extra, expected] of [[{}, "repair-0"], [{ reasons: ["例外"], exceptions: 1 }, "audit"]]) {
    const f = harness({ at: () => ({ ...ready, ...extra }) });
    await f.start();
    assert.equal(f.checks.length, 1);
    assert.deepEqual(f.agents.map(x => x[0]), [expected]);
  }
});
