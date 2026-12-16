import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("原任务交接自动核对本机真实推送、GitHub 任务与 T3 原始运行", () => {
  const r = spawnSync(process.platform === "darwin" ? "/usr/bin/python3" : "python3",
    ["-B", "-m", "unittest", "discover", "-s", "tests", "-p", "pr_origin_test.py"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
