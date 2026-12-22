"""临时 SQLite 模拟 T3 落盘格式，不连接服务、网络或正式库。"""
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import pr_receipts as rr
import pr_origin
import pr_patrol as p


ORDER, RUN = "1" * 32, "2" * 32
T = "2026-12-16T01:02:03.111Z"
REF = "Natsukashii1997/demo#7"
ROW = dict(ref=REF, head="a" * 40, base="b" * 40, evidence="c" * 64, remote="d" * 64,
           action="conflict", exceptions=0, reasons=[], branch="paios/orig",
           origin=dict(status="matched", kind="t3", taskId="orig", source="a" * 32))
COMMIT = "e" * 40


def order_item(row):
    return pr_origin.handoff(row, ("claude", "antigravity"))["order"]["items"][0]


def ticket(oid, batch):
    s = json.dumps([oid, [[p[k] for k in ("source", "taskId", "ref", "head", "evidence",
                                         "implementer", "reviewer")] for p in batch]], separators=(",", ":"))
    return hashlib.sha256(s.encode()).hexdigest()


def sh(row):
    return dict(code=0, out=json.dumps(row))


class Receipt(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "userdata/statev2.sqlite"
        self.path.parent.mkdir()
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        self.db.executescript("""
          CREATE TABLE workflow_runs(run_id, workflow, version, input_json, status, started_at, ended_at,
                                     result_json, parent_run_id, parent_wait, idempotency_key);
          CREATE TABLE workflow_steps(run_id, name, kind, status, result_json, started_at, ended_at);
          CREATE TABLE workflow_store(key, value_json);
        """)

    def step(self, rid, name, value, kind="step"):
        self.db.execute("INSERT INTO workflow_steps VALUES(?,?,?,'completed',?,?,?)",
                        (rid, name, kind, json.dumps(value), T, T))

    def store(self, key, rid):
        self.db.execute("INSERT INTO workflow_store VALUES(?,?)", (key, json.dumps(rid)))

    def replace(self, name, value):
        self.db.execute("UPDATE workflow_steps SET result_json=? WHERE name=?", (json.dumps(value), name))

    def order(self, rows=(ROW,), oid=ORDER, status="completed", fail=False):
        items = list(map(order_item, rows))
        self.db.execute("INSERT INTO workflow_runs VALUES(?,?,1,?,?,?,?,NULL,NULL,NULL,'order')",
                        (oid, rr.ORDER, json.dumps(dict(items=items)), status, T, None if status == "running" else T))
        self.step(oid, "sources", True)
        for row in rows:
            self.step(oid, "prior-" + row["evidence"], "")
            self.step(oid, "preview-" + row["evidence"], dict(code=2, out="{}") if fail else sh(row))
        if not fail:
            self.step(oid, "owner", "" if status == "stopped" else ticket(oid, items))
        return items

    def child(self, rows=(ROW,), oid=ORDER, rid=RUN, status="completed", audit=False, index=0):
        items = self.order(rows, oid) if index == 0 else list(map(order_item, rows))
        row, p = rows[index], items[index]
        name = "pr-" + str(index)
        permit = ticket(oid, items) + "/" + str(index)
        self.step(oid, name + "/start", rid)
        self.step(rid, "origin", permit)
        for key in ("inspect", "before-claim"):
            self.step(rid, key, sh(row))
        self.step(rid, "claim", rid)
        self.store(rr.CLAIM + p["evidence"], rid)
        self.store(rr.GRANT + permit, rid)
        if status == "stopped":
            result = None
        elif audit:
            finding = dict(head=row["head"], finding="测试材料", next="待查", evidence="只留在本机", ownerQuestion="")
            self.step(rid, "audit", finding, "agent")
            self.step(rid, "after-audit", sh(row))
            result = dict(status="investigated", ref=row["ref"], evidence=p["evidence"],
                          reviewer=p["reviewer"], finding=finding)
        else:
            proof = dict(commit=COMMIT, exit=0, log=["a" * 64, "b" * 64], command=[
                "git", "--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--check",
                row["head"], COMMIT, "--", "one.txt"], deleting=[])
            proof["digest"] = hashlib.sha256(json.dumps([row["head"], row["base"], proof], sort_keys=True).encode()).hexdigest()
            bundle = COMMIT + ".bundle"
            self.step(rid, "repair-0", dict(commit=COMMIT, passed=True, blocked="", tests="pass"), "agent")
            self.step(rid, "check-0", sh(dict(row, verification=proof)))
            self.step(rid, "independent-0", dict(commit=COMMIT, verdict="pass", issues=[], passed=True, tests="review"), "agent")
            self.step(rid, "after-0", sh(dict(row, verification=proof, bundle=bundle)))
            result = dict(p, status="needs_tests", base=row["base"], runId=rid, commit=COMMIT, bundle=bundle,
                          process=proof, tests="pass", verification="review")
        wait = dict(outcome=status, value=result)
        self.step(oid, name, wait, "wait")
        self.db.execute("INSERT INTO workflow_runs VALUES(?,?,1,?,?,?,?,?,?,?,?)",
                        (rid, rr.CHILD, json.dumps(p), status, T, T, json.dumps(result), oid, name, "pr-followup/" + permit))
        prior = self.db.execute("SELECT result_json FROM workflow_runs WHERE run_id=?", (oid,)).fetchone()[0]
        data = json.loads(prior) if prior else [None] * len(rows)
        data[index] = wait
        self.db.execute("UPDATE workflow_runs SET result_json=? WHERE run_id=?", (json.dumps(data), oid))

    def read(self, *rows):
        self.db.commit()
        return rr.snapshot(rows or [ROW], self.path)

    def state(self):
        return self.read()[REF]["state"]

    def test_empty_and_unreadable(self):
        self.assertEqual(self.read(), {})
        missing = self.path.parent / "absent"
        with self.assertRaises(sqlite3.Error):
            rr.snapshot([ROW], missing)
        self.assertFalse(missing.exists())
        self.db.execute("DROP TABLE workflow_steps")
        with self.assertRaises(sqlite3.Error):
            self.read()

    def test_unparsable_is_not_empty(self):
        self.order()
        self.db.execute("UPDATE workflow_runs SET input_json='{'")
        with self.assertRaises(ValueError):
            self.read()

    def test_preflight_then_denial_then_claim(self):
        self.order(oid="3"*32, status="stopped", fail=True)
        self.assertEqual(self.state(), "preflight_failed")
        self.order(oid="4"*32, status="stopped")
        self.assertEqual(self.state(), "not_approved")
        self.assertEqual(self.read(dict(ROW, evidence="b"*64)), {})
        self.order(oid="6"*32, status="stopped", fail=True)
        self.assertEqual(self.read()[REF], dict(state="preflight_failed", order_id="6"*32))
        self.child()
        self.order(oid="5"*32, status="stopped", fail=True)
        self.assertEqual(self.read(), {REF: dict(state="needs_tests", order_id=ORDER, run_id=RUN, commit=COMMIT)})

    def test_original_preflight_not_hidden_by_another_order_for_same_evidence(self):
        self.order(status="stopped")
        key = "pr-patrol/" + "d" * 64
        self.db.execute("UPDATE workflow_runs SET idempotency_key=?", (key,))
        later = "4" * 32
        self.order(oid=later, status="stopped")
        self.assertEqual(self.read()[REF]["order_id"], later)

        def pinned(**identity):
            return rr.snapshot([ROW], self.path, pins={REF: identity})[REF]

        prior = dict(state="not_approved", order_id=ORDER, key=key)
        self.assertEqual(pinned(key=key), prior)
        self.assertEqual(pinned(order_id=ORDER, key=key), prior)
        self.assertEqual(pinned(order_id=later, key=key)["state"], "unknown")
        self.child(oid="5" * 32)
        self.assertEqual(self.read()[REF]["run_id"], RUN)
        self.assertEqual(pinned(order_id=ORDER), prior)
        self.assertEqual(pinned(order_id=ORDER, run_id=RUN)["state"], "unknown")
        self.assertEqual(pinned(order_id="5" * 32, run_id=RUN)["state"], "needs_tests")

    def test_only_return_the_exact_parent_key(self):
        self.child()
        key = "pr-patrol/" + "7" * 64
        for value in ("不要展示", key[:-1], key + "\n", key + "a", key.upper(), None, key):
            with self.subTest(key=value):
                self.db.execute("UPDATE workflow_runs SET idempotency_key=? WHERE parent_run_id IS NULL", (value,))
                result = self.read()[REF]
                self.assertEqual(result.get("key"), key if value == key else None)
                self.assertEqual(result["order_id"], ORDER)
        self.order(oid="3"*32, status="stopped")
        self.db.execute("UPDATE workflow_runs SET idempotency_key=? WHERE parent_run_id IS NULL", (key,))
        with self.assertRaises(ValueError):
            self.read()

    def test_failed_order_key_recovers_start_timeout(self):
        self.order(status="stopped", fail=True)
        key = "pr-patrol/" + "d"*64
        self.db.execute("UPDATE workflow_runs SET idempotency_key=?", (key,))
        self.assertEqual(self.read(), {REF: dict(order_id=ORDER, key=key, state="preflight_failed")})

    def test_same_head_changed_evidence(self):
        self.child()
        stale = dict(ROW, evidence="b"*64)
        self.assertEqual(self.read(stale), {REF: dict(state="stale")})
        self.assertEqual(self.read(dict(stale, head="8"*40)), {})
        self.assertEqual(self.read(dict(ROW, origin=dict(ROW["origin"], source="1"*32)))[REF]["state"], "unknown")

    def test_active_or_unknown(self):
        self.order(status="running")
        self.assertEqual(self.state(), "running")
        self.db.execute("UPDATE workflow_runs SET status='cancelled'")
        self.assertEqual(self.state(), "unknown")

    def test_parent_finished_child_stopped(self):
        self.child(status="stopped")
        self.assertEqual(self.state(), "stopped")

    def test_t3_stopped_parent_omits_null_value_but_reason_must_match(self):
        self.child(status="stopped")
        wait = dict(outcome="stopped", reason="中断")
        self.db.execute("UPDATE workflow_steps SET result_json=? WHERE name='pr-0'",
                        (json.dumps(dict(wait, value=None)),))
        self.db.execute("UPDATE workflow_runs SET result_json=? WHERE run_id=?", (json.dumps([wait]), ORDER))
        self.assertEqual(self.state(), "stopped")
        wait["reason"] = "另一项"
        self.db.execute("UPDATE workflow_runs SET result_json=? WHERE run_id=?", (json.dumps([wait]), ORDER))
        self.assertEqual(self.state(), "unknown")

    def test_closed_or_merged_is_a_remote_fact_not_a_successful_candidate(self):
        self.child(status="stopped")
        for status in ("merged", "closed"):
            self.assertEqual(self.read(dict(ref=REF, head=ROW["head"], action=status))[REF]["state"],
                             "remote_" + status)

    def test_audit_is_not_candidate_and_does_not_return_free_text(self):
        row = dict(ROW, action="review")
        self.child((row,), audit=True)
        self.assertEqual(self.read(row), {REF: dict(state="investigated", order_id=ORDER, run_id=RUN)})

    def test_scope(self):
        row = dict(ROW, action="issue")
        self.child((row,))
        self.assertEqual(self.read(row)[REF]["state"], "unknown")

    def test_candidate_cannot_be_reported_as_audit(self):
        self.child(audit=True)
        self.assertEqual(self.state(), "unknown")

    def test_wrong_binding_or_incomplete(self):
        for mutation in (
            "UPDATE workflow_runs SET version=2",
            "UPDATE workflow_runs SET parent_wait='pr-7' WHERE parent_run_id IS NOT NULL",
            "UPDATE workflow_runs SET idempotency_key='old' WHERE parent_run_id IS NOT NULL",
            "UPDATE workflow_runs SET result_json='[]' WHERE parent_run_id IS NULL",
            "UPDATE workflow_runs SET result_json='{}' WHERE parent_run_id IS NOT NULL",
            "UPDATE workflow_steps SET result_json='false' WHERE name='owner'",
            "UPDATE workflow_steps SET status='failed' WHERE name='claim'",
            "UPDATE workflow_steps SET result_json='null' WHERE name='pr-0/start'",
            "DELETE FROM workflow_steps WHERE name='after-0'",
            "DELETE FROM workflow_steps WHERE name='independent-0'",
            "UPDATE workflow_steps SET result_json='{}' WHERE name='repair-0'",
            "UPDATE workflow_steps SET started_at='2026-12-16T02:02:03Z', ended_at='2026-12-16T02:02:04Z' WHERE name='independent-0'",
            "UPDATE workflow_steps SET started_at='2026-12-15T02:02:03Z', ended_at='2026-12-15T02:02:04Z' WHERE name='after-0'",
            "DELETE FROM workflow_store WHERE key LIKE 'paios/pr-followup/%'",
            "DELETE FROM workflow_store WHERE key LIKE 'paios/pr-grant/%'",
            "DELETE FROM workflow_runs WHERE parent_run_id IS NOT NULL",
            "UPDATE workflow_steps SET started_at='2026-12-16T01:02:03.112Z', ended_at='2026-12-16T01:02:03.112Z' WHERE name='pr-0/start'",
            "INSERT INTO workflow_steps SELECT * FROM workflow_steps WHERE name='owner'",
        ):
            with self.subTest(mutation=mutation):
                self.child()
                self.db.execute(mutation)
                self.assertEqual(self.state(), "unknown")
                self.db.executescript("DELETE FROM workflow_steps; DELETE FROM workflow_store; DELETE FROM workflow_runs;")

    def test_individual_outcomes_in_one_batch(self):
        audit = dict(ROW, action="review", evidence="0"*64, ref=REF+"9")
        rows = (ROW, audit)
        self.child(rows, status="stopped")
        self.child(rows, rid="3"*32, audit=True, index=1)
        result = self.read(*rows)
        self.assertEqual(result[REF], dict(state="stopped", order_id=ORDER, run_id=RUN))
        self.assertEqual(result[audit["ref"]], dict(state="investigated", order_id=ORDER, run_id="3"*32))
        self.db.execute("UPDATE workflow_runs SET parent_wait='pr-0' WHERE parent_wait='pr-1'")
        self.assertEqual(self.read(*rows)[audit["ref"]]["state"], "unknown")

    def test_child_can_start_before_parent_wait(self):
        self.child()
        delay = "2026-12-16T01:02:03.122Z"
        self.db.execute("UPDATE workflow_steps SET started_at=?,ended_at=? WHERE name='pr-0'", (delay, delay))
        self.db.execute("UPDATE workflow_runs SET ended_at=? WHERE run_id=?", (delay, ORDER))
        self.assertEqual(self.state(), "needs_tests")

    def test_second_attempt_requires_ordered_recheck(self):
        self.child()
        self.db.execute("""INSERT INTO workflow_steps
            SELECT run_id,replace(name,'-0','-1'),kind,status,result_json,started_at,ended_at
            FROM workflow_steps WHERE run_id=? AND name IN ('repair-0','check-0','independent-0','after-0')""", (RUN,))
        self.assertEqual(self.state(), "unknown")
        self.step(RUN, "before-1", sh(ROW))
        self.assertEqual(self.state(), "needs_tests")
        self.db.execute("UPDATE workflow_steps SET started_at='2026-12-15T01:00:00Z' WHERE name='before-1'")
        self.assertEqual(self.state(), "unknown")

    def pause_order(self, row, oid, rid, key=None):
        # 先只暴露这一单的认领和等待，保存父子结果供后面的巡视回读，不改变同 PR 的其他运行。
        self.child((row,), oid=oid, rid=rid, audit=row["action"] == "review")
        self.db.execute("UPDATE workflow_runs SET idempotency_key=? WHERE run_id=?", (key, oid))
        results = self.db.execute("SELECT result_json,run_id FROM workflow_runs WHERE run_id IN (?,?)",
                                  (oid, rid)).fetchall()
        wait = self.db.execute("SELECT result_json FROM workflow_steps WHERE run_id=? AND name='pr-0'",
                               (oid,)).fetchone()[0]
        self.db.execute("""UPDATE workflow_runs SET status=CASE WHEN run_id=? THEN 'waiting' ELSE 'running' END,
                        result_json=NULL,ended_at=NULL WHERE run_id IN (?,?)""", (oid, oid, rid))
        self.db.execute("""UPDATE workflow_steps SET status='waiting',result_json=NULL,ended_at=NULL
                        WHERE run_id=? AND name='pr-0'""", (oid,))
        self.db.commit()

        def finish():
            self.db.executemany("UPDATE workflow_runs SET status='completed',ended_at=?,result_json=? WHERE run_id=?",
                                [(T, raw, run_id) for raw, run_id in results])
            self.db.execute("""UPDATE workflow_steps SET status='completed',ended_at=?,result_json=?
                            WHERE run_id=? AND name='pr-0'""", (T, wait, oid))
            self.db.commit()
        return finish

    def inflight_change(self, closed):
        row = dict(ROW, action="review" if closed else "conflict")
        row["handoff"] = pr_origin.handoff(row)
        key = "pr-patrol/" + "5" * 64
        finish = self.pause_order(row, ORDER, RUN, key)

        home = self.path.parent.parent
        path = home / "current.json"
        pulse = dict(at="2026-12-16T01:02:03+00:00", repos=[REF.split("#")[0]])
        data = dict(version=1, rows=[], results={}, pending={}, patrol=None)
        changed = (dict(ref=REF, head=row["head"], base="", action="closed") if closed else
                   dict(row, head="f"*40, evidence="9"*64, ci="passed"))
        with patch.dict(os.environ, T3CODE_HOME=str(home)), patch.object(p, "ROOT", home), \
                patch.object(p, "signal", return_value=pulse) as signal, \
                patch.object(p, "collect", return_value=[row]) as collect, \
                patch.object(p, "probe", return_value=changed), patch.object(p, "check_bundle", return_value=True):
            data = p.refresh(path, data, pulse)
            self.assertEqual(data["inflight"][REF][ORDER], dict(row=row, order_id=ORDER, run_id=RUN, key=key,
                                                          state="running", stale=False))
            pulse = signal.return_value = dict(pulse, at="2026-12-16T01:32:03+00:00")
            collect.return_value = [changed]
            data = p.refresh(path, json.loads(path.read_text()), pulse)
            self.assertIn(REF, data["watch"])
            self.assertEqual(data["inflight"][REF][ORDER]["row"], row)
            self.assertIs(data["inflight"][REF][ORDER]["stale"], True)
            self.assertNotIn(REF, data["queues"]["requestable"])
            self.assertNotIn(ORDER, data["finished"])
            self.assertNotIn(REF, data["project"])

            finish()
            data = p.refresh(path, json.loads(path.read_text()), pulse)
            self.assertNotIn(REF, data["inflight"])
            hit = data["finished"][ORDER][REF]
            self.assertEqual(hit["state"], "investigated" if closed else "needs_tests")
            self.assertIs(hit["stale"], True)
            self.assertEqual(hit["head"], row["head"])
            self.assertEqual(hit["evidence"], row["evidence"])
            self.assertEqual(hit["run_id"], RUN)
            self.assertNotIn(REF, data["project"])
            self.assertNotIn(data["results"].get(REF, {}).get("state"), ("needs_tests", "investigated"))
            if closed:
                self.assertNotIn(REF, data["watch"])
                self.assertEqual(data["ended"][REF]["action"], "closed")

    def test_refresh_preserves_receipt_after_pr_changes_head(self):
        self.inflight_change(closed=False)

    def test_refresh_keeps_closed_pr_until_t3_finishes(self):
        self.inflight_change(closed=True)

    def test_pending_then_external_order_on_same_pr_survive_two_head_changes(self):
        a, b, c = (dict(ROW, action="review", head=h*40, evidence=h*64) for h in "123")
        for row in (a, b, c):
            row["handoff"] = pr_origin.handoff(row)
        key = "pr-patrol/" + p.follow.digest([[REF, a["evidence"]], None])
        other, child = "3"*32, "4"*32
        finish_a = self.pause_order(a, ORDER, RUN, key)
        home = self.path.parent.parent
        path = home / "current.json"
        data = dict(version=1, rows=[a], results={}, patrol=None,
                    pending={REF: dict(row=a, key=key, id=ORDER)})
        p.save(path, data)
        with patch.dict(os.environ, T3CODE_HOME=str(home)), patch.object(p, "ROOT", home), \
                patch.object(p, "signal") as signal, patch.object(p, "collect") as collect, \
                patch.object(p, "probe") as probe, patch.object(p.subprocess, "check_output") as start:
            def tick(row, hour):
                pulse = signal.return_value = dict(at=f"2026-12-16T{hour:02d}:02:03+00:00", repos=[REF.split("#")[0]])
                collect.return_value = [row]
                probe.return_value = row
                return p.refresh(path, json.loads(path.read_text()), pulse)

            first = tick(a, 1)
            self.assertEqual(set(first["inflight"][REF]), {ORDER})
            self.assertNotIn(REF, first["pending"])
            finish_b = self.pause_order(b, other, child)  # 外部 T3 父运行没有巡视键。
            both = tick(b, 2)
            self.assertEqual(set(both["inflight"][REF]), {ORDER, other})
            self.assertEqual(both["inflight"][REF][other]["run_id"], child)
            self.assertNotIn("key", both["inflight"][REF][other])

            finish_a()
            current = tick(c, 3)
            self.assertEqual(set(current["inflight"][REF]), {other})
            self.assertEqual(set(current["finished"]), {ORDER})
            self.assertNotIn(REF, current["queues"]["requestable"])
            with self.assertRaises(ValueError):
                p.submit(path, current, [REF], ("claude", "antigravity"), None)
            start.assert_not_called()

            finish_b()
            final = tick(c, 3)
            self.assertNotIn(REF, final["inflight"])
            self.assertIn(REF, final["queues"]["requestable"])
            self.assertEqual(set(final["finished"]), {ORDER, other})
            for oid, rid, row in ((ORDER, RUN, a), (other, child, b)):
                hit = final["finished"][oid][REF]
                self.assertEqual((hit["state"], hit["stale"], hit["run_id"]), ("investigated", True, rid))
                self.assertEqual((hit["head"], hit["evidence"]), (row["head"], row["evidence"]))

    def test_owner_batch_limit(self):
        rows = [dict(ROW, ref=REF+str(i), evidence=str(i)*64) for i in range(4)]
        self.child(rows)
        self.assertEqual(self.read(rows[0])[rows[0]["ref"]]["state"], "unknown")

    def test_store_without_run(self):
        self.store(rr.CLAIM + ROW["evidence"], RUN)
        self.assertEqual(self.state(), "unknown")

    def test_duplicate_stopped_only_with_unique_verified_owner_and_own_grant(self):
        oid, rid = "3"*32, "4"*32
        self.child()
        self.child(oid=oid, rid=rid, status="stopped")
        self.db.execute("DELETE FROM workflow_store WHERE key=? AND value_json=?",
                        (rr.CLAIM + ROW["evidence"], json.dumps(rid)))
        self.db.execute("UPDATE workflow_steps SET result_json=? WHERE name='claim' AND run_id=?",
                        (json.dumps(RUN), rid))

        pins = {REF: dict(order_id=oid, run_id=rid)}
        self.assertEqual(self.read()[REF]["state"], "needs_tests")
        self.assertEqual(rr.snapshot([ROW], self.path, pins=pins)[REF], dict(state="stopped", order_id=oid, run_id=rid))
        for sql, arg in [
            ("DELETE FROM workflow_store WHERE key LIKE 'paios/pr-grant/%' AND value_json=?", json.dumps(rid)),
            ("UPDATE workflow_steps SET status='failed' WHERE name='owner' AND run_id=?", ORDER),
            ("UPDATE workflow_steps SET result_json='null' WHERE name='claim' AND run_id=?", rid),
            ("UPDATE workflow_steps SET status='failed' WHERE name='before-claim' AND run_id=?", rid),
            ("UPDATE workflow_runs SET status='completed' WHERE run_id=?", rid),
        ]:
            with self.subTest(sql=sql):
                copy = self.path.with_name("evidence-copy.sqlite")
                temp = sqlite3.connect(copy)
                try:
                    self.db.backup(temp)
                    temp.execute(sql, (arg,))
                    temp.commit()
                finally:
                    temp.close()
                self.assertEqual(rr.snapshot([ROW], copy, pins=pins)[REF]["state"], "unknown")

    def test_other_owner_and_confirmed_stop_before_claim(self):
        oid, rid = "3"*32, "4"*32
        self.child()
        self.child(oid=oid, rid=rid, status="stopped")
        self.db.execute("DELETE FROM workflow_store WHERE key=? AND value_json=?",
                        (rr.CLAIM + ROW["evidence"], json.dumps(rid)))
        self.db.execute("DELETE FROM workflow_steps WHERE run_id=? AND name='claim'", (rid,))

        def pinned():
            self.db.commit()
            return rr.snapshot([ROW], self.path, pins={REF: dict(order_id=oid, run_id=rid)})[REF]["state"]

        failure = json.dumps(dict(code=2, out="{}"))
        self.db.execute("UPDATE workflow_steps SET result_json=? WHERE run_id=? AND name='before-claim'",
                        (failure, rid))
        self.assertEqual(pinned(), "unknown")  # 仍有本单的授权消费记录
        self.db.execute("DELETE FROM workflow_store WHERE key LIKE 'paios/pr-grant/%' AND value_json=?",
                        (json.dumps(rid),))
        self.assertEqual(pinned(), "stopped")
        self.db.execute("DELETE FROM workflow_steps WHERE run_id=? AND name='before-claim'", (rid,))
        self.assertEqual(pinned(), "unknown")  # 仅缺少认领步骤，未见失败
        self.db.execute("UPDATE workflow_steps SET result_json=? WHERE run_id=? AND name='inspect'", (failure, rid))
        self.assertEqual(pinned(), "stopped")
        self.assertEqual(self.read()[REF]["run_id"], RUN)
        self.step(rid, "audit", {}, "agent")
        self.assertEqual(pinned(), "unknown")

    def test_two_receipts_for_one_claim(self):
        self.child()
        self.child(oid="3"*32, rid="4"*32)
        self.db.execute("DELETE FROM workflow_store WHERE key LIKE 'paios/pr-followup/%' AND value_json=?",
                        (json.dumps("4"*32),))
        self.assertEqual(self.state(), "unknown")


if __name__ == "__main__":
    unittest.main()
