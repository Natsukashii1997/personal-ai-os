"""正式调度的边界用隔离文件、假时钟和 T3 请求记录验证。"""
import copy
import fcntl
import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import pr_patrol as p

REPO = "Natsukashii1997/demo"
REF = REPO + "#1"
AT = "2026-12-15T12:00:00+08:00"
START = "2026-12-10T12:00:00+08:00"
REPORT = dict(at=AT, complete={REPO: AT}, audit={REPO: dict(start=START, through=AT)},
              notice="checked", status="complete", failed={})
PULSE = dict(at=AT, start=START, repos=[REPO])
ROW = dict(ref=REF, action="conflict", evidence="a" * 64, head="b" * 40, base="c" * 40,
           remote="d" * 64, exceptions=0, reasons=[],
           origin=dict(status="matched", kind="t3", source="e" * 32, taskId="dev"))
ROW["handoff"] = p.pr_origin.handoff(ROW)
ACTORS = ("claude", "antigravity")
RID = "1" * 32
RUN = json.dumps({"run": {"runId": RID, "workflow": "paios-pr-order"}})
OPEN = {REF: (ROW["head"], ROW["base"], AT)}


class Patrol(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.state = self.root / "current.json"
        for name, value in (("ROOT", self.root), ("signal", PULSE), ("probe", ROW),
                            ("inventory", OPEN), ("receipts", {})):
            value_patch = (patch.object(p, name, value) if name == "ROOT"
                           else patch.object(p, name, return_value=copy.deepcopy(value)))
            setattr(self, name, value_patch.start())
            self.addCleanup(value_patch.stop)
        start = patch.object(subprocess, "check_output", return_value=RUN)
        self.start = start.start()
        self.addCleanup(start.stop)

    def test_signed_complete_only(self):
        t = datetime.fromisoformat(AT).timestamp()
        self.assertEqual(p.pulse(REPORT, [REPO], START, t), PULSE)
        self.assertIsNone(p.pulse(REPORT, [REPO], START, t + p.FRESH))
        self.assertIsNone(p.pulse(REPORT, [REPO], START, t - 1))
        self.assertIsNone(p.pulse(REPORT, [REPO], None, t))
        for bad in [dict(failed={REPO: "ledger"}), dict(complete={}), dict(notice="failed"),
                    dict(audit={REPO: dict(start=START, through=START)}), dict(status="partial"),
                    dict(audit={REPO: dict(start=AT, through=AT)})]:
            self.assertIsNone(p.pulse(dict(REPORT, **bad), [REPO], START, t))
        with self.assertRaises(ValueError):
            p.pulse(REPORT, [REPO] * 2, START, t)

    def test_replayed_signal_never_launches_or_writes_again(self):
        first = p.run(tick=True)
        before = self.state.stat().st_ino
        self.assertEqual(p.run(tick=True), first)
        self.assertEqual(before, self.state.stat().st_ino)
        self.probe.assert_called_once_with(REF)
        self.start.assert_not_called()

    def test_overlap_and_torn_file(self):
        with (self.root / "lock").open("a") as stream:
            fcntl.flock(stream, fcntl.LOCK_EX)
            self.assertIsNone(p.run(tick=True))
            with self.assertRaises(BlockingIOError):
                p.run(refs=[REF], actors=ACTORS)
        self.state.write_text("{")
        with self.assertRaises(ValueError):
            p.run(tick=True)
        self.probe.assert_not_called()
        self.start.assert_not_called()

    def test_inventory_or_cycle_changed(self):
        self.inventory.side_effect = [OPEN, {}]
        with self.assertRaises(ValueError):
            p.run()
        self.assertFalse(self.state.exists())
        self.inventory.side_effect = None
        self.signal.side_effect = [PULSE, None]
        with self.assertRaises(ValueError):
            p.run()
        self.assertFalse(self.state.exists())

    def test_retry_and_partial_are_not_a_success_watermark(self):
        self.probe.side_effect = subprocess.TimeoutExpired("probe", 1)
        self.assertTrue(p.run(tick=True)["partial"])
        self.probe.side_effect = None
        self.assertIsNone(p.run(tick=True))
        self.assertEqual(self.probe.call_count, 1)
        self.assertFalse(p.run()["partial"])
        self.assertEqual(self.probe.call_count, 2)
        self.start.assert_not_called()

    def test_manual_and_only_current_explicit_batch(self):
        p.run(tick=True)
        self.assertEqual(p.run(refs=[REF], actors=ACTORS), {"order": RID})
        command = self.start.call_args[0][0]
        self.assertEqual(command[:4], ["t3", "workflow", "start", "paios-pr-order"])
        self.assertEqual(json.loads(command[-2]), p.pr_origin.handoff(ROW, ACTORS)["order"])
        with self.assertRaises(ValueError):
            p.run(refs=[REF], actors=ACTORS)
        self.start.assert_called_once()

    def test_queues_only_route_current_decisions(self):
        rows = [ROW, dict(ROW, ref="question"), dict(ROW, ref="refused"),
                dict(ref="decision", action="decision"), dict(ref="gap", action="unknown")]
        results = {"question": dict(state="investigated", review_question=True),
                   "refused": dict(state="not_approved")}
        self.assertEqual(p.queues(rows, results), dict(decisions=["decision"], requestable=[REF],
                                                       check_questions=["question"], unknown=["gap"], technical=["refused"]))
        p.run(tick=True)
        self.signal.return_value = None
        self.assertIsNone(p.run()["queues"])
        self.start.assert_not_called()

    def test_timeout_after_issue_matches_only_same_key(self):
        self.start.side_effect = subprocess.TimeoutExpired("t3", 35)
        with self.assertRaises(subprocess.TimeoutExpired):
            p.run(refs=[REF], actors=ACTORS)
        saved = json.loads(self.state.read_text())
        unrelated = dict(order_id="8" * 32, key="pr-patrol/" + "9" * 64, state="running")
        self.receipts.return_value = {REF: unrelated}
        self.assertEqual(p.run(tick=True)["results"][REF]["state"], "unknown")
        actual = dict(order_id=RID, key=saved["pending"][REF]["key"], state="running")
        self.receipts.side_effect = lambda rows, pins=None: {REF: unrelated if pins else actual}
        hit = p.run(tick=True)
        self.assertEqual(hit["results"][REF]["state"], "running")
        self.assertFalse(hit["pending"])
        self.assertEqual(set(hit["inflight"][REF]), {RID, unrelated["order_id"]})
        self.start.assert_called_once()

    def test_rejected_or_running_never_automatically_restarts(self):
        for status in ("stopped", "not_approved", "running", "unknown", "preflight_failed", "investigated", "stale"):
            self.receipts.return_value = {REF: dict(order_id=RID, state=status)}
            p.run(tick=True)
            with self.assertRaises(ValueError):
                p.run(refs=[REF], actors=ACTORS)
        self.start.assert_not_called()
        self.receipts.return_value = {REF: dict(order_id=RID, state="not_approved")}
        with self.assertRaises(ValueError):
            p.run(refs=[REF], actors=ACTORS, retry="a" * 32)
        p.run(refs=[REF], actors=ACTORS, retry=RID)
        self.start.assert_called_once()

    def test_unresolved_a_does_not_block_b(self):
        other = dict(ROW, ref=REPO + "#2", evidence="6" * 64)
        self.inventory.return_value[other["ref"]] = OPEN[REF]
        self.probe.side_effect = lambda ref: dict(ROW if ref == REF else other)
        self.receipts.side_effect = lambda rows, **kwargs: {}
        self.start.side_effect = [subprocess.TimeoutExpired("t3", 35), RUN]
        with self.assertRaises(subprocess.TimeoutExpired):
            p.run(refs=[REF], actors=ACTORS)
        data = p.run(tick=True)
        self.assertTrue(data["partial"])
        self.assertFalse(data["incomplete_inventory"])
        self.assertEqual(data["queues"]["requestable"], [other["ref"]])
        self.assertEqual(p.run(refs=[other["ref"]], actors=ACTORS)["order"], RID)

    def test_order_recorded_before_head_change(self):
        p.run(refs=[REF], actors=ACTORS)
        request = json.loads(self.state.read_text())["pending"][REF]
        new = dict(ROW, head="1" * 40, evidence="3" * 64)
        self.probe.return_value = new
        self.inventory.return_value = {REF: (new["head"], new["base"], AT)}
        self.signal.return_value = dict(PULSE, at="2026-12-15T12:30:00+08:00")
        self.receipts.reset_mock()
        prior = dict(state="not_approved", key=request["key"], order_id=RID)
        self.receipts.side_effect = lambda rows, **kwargs: {REF: prior} if rows == [ROW] else {}
        new_data = p.run(tick=True)
        self.assertEqual([call.args[0] for call in self.receipts.call_args_list], [[new], [ROW]])
        self.assertEqual(new_data["finished"][RID][REF]["state"], "not_approved")
        self.assertEqual(new_data["pending"], {})
        self.assertEqual(new_data["results"], {})
        self.assertEqual(new_data["queues"]["requestable"], [REF])

    def test_project_checks_bound_to_candidate(self):
        candidate = "4" * 40
        hit = {REF: dict(state="needs_tests", commit=candidate)}
        waiting = p.validations([dict(ROW, ci="passed")], hit, {})
        self.assertEqual(waiting[REF]["state"], "needs_tests")
        reported = p.validations([dict(ROW, head=candidate, ci="passed")], {}, waiting)
        self.assertEqual(reported[REF]["state"], "github_passed")

    def test_disallowed_order(self):
        for refs in ([REF] * 2, [REF, "a", "b", "c"], ["other#2"]):
            with self.assertRaises(ValueError):
                p.run(refs=refs, actors=ACTORS)
        for who in (("claude", "claude"), ("unlisted", "codex")):
            with self.assertRaises(ValueError):
                p.run(refs=[REF], actors=who)
        self.probe.return_value = dict(ROW, evidence="e" * 64)
        with self.assertRaises(ValueError):
            p.run(refs=[REF], actors=ACTORS)
        self.signal.return_value = None
        with self.assertRaises(ValueError):
            p.run(refs=[REF], actors=ACTORS)
        self.start.assert_not_called()

    def test_finished_child_triggers_immediate_live_reread(self):
        self.receipts.return_value = {REF: dict(order_id=RID, state="running")}
        p.run(tick=True)
        self.probe.return_value = dict(ref=REF, action="merged", head=ROW["head"], base="", merge="a" * 40)
        self.receipts.side_effect = lambda rows, **kwargs: {REF: dict(order_id=RID, state="stopped")} if rows == [ROW] else {}
        data = p.run(tick=True)
        self.assertEqual(data["rows"][0]["action"], "merged")
        self.assertEqual(data["finished"][RID][REF]["state"], "stopped")
        self.assertEqual(self.probe.call_count, 2)
        self.start.assert_not_called()

    def test_running_same_head_new_evidence_tracks_original_until_finished(self):
        p.run(refs=[REF], actors=ACTORS)
        key = json.loads(self.state.read_text())["pending"][REF]["key"]
        hit = dict(order_id=RID, key=key, state="running")
        self.receipts.side_effect = lambda rows, **kwargs: ({REF: dict(hit)} if rows == [ROW] else {REF: dict(state="stale")})
        self.assertFalse(p.run(tick=True)["pending"])
        hit["run_id"] = "9" * 32
        self.probe.return_value = dict(ROW, evidence="3" * 64)
        self.signal.return_value = dict(PULSE, at="2026-12-15T12:30:00+08:00")
        stale = p.run(tick=True)
        self.assertEqual(stale["inflight"][REF][RID], dict(hit, row=ROW, stale=True))
        hit.update(state="investigated", review_question=True)
        done = p.run(tick=True)
        self.assertEqual(done["finished"][RID][REF], dict(hit, head=ROW["head"], evidence=ROW["evidence"], stale=True))
        self.assertEqual(done["results"][REF], dict(state="stale"))
        self.assertFalse(done["queues"]["check_questions"])
        self.assertFalse(done["inflight"])
        self.assertEqual(p.run(tick=True), done)
        self.start.assert_called_once()

    def test_running_then_merged_keeps_identity_on_missing_or_wrong_receipt(self):
        hit = dict(order_id=RID, key="pr-patrol/" + "4" * 64, run_id="3" * 32, state="running")
        old = {REF: hit}
        self.receipts.side_effect = lambda rows, **kwargs: old if rows == [ROW] else {REF: dict(state="remote_merged")}
        p.run(tick=True)
        self.signal.return_value = dict(PULSE, at="2026-12-15T12:30:00+08:00")
        self.inventory.return_value = {}
        self.probe.return_value = dict(ref=REF, action="merged", head=ROW["head"], base="", merge="e" * 40)
        active = p.run(tick=True)
        self.assertEqual(active["ended"][REF]["action"], "merged")
        self.assertEqual(active["watch"], [REF])
        self.assertEqual(active["inflight"][REF][RID]["state"], "running")
        for field in (None, "order_id", "run_id", "key"):
            old = {} if not field else {REF: dict(hit, state="stopped", **{field: "wrong"})}
            unknown = p.run(tick=True)
            self.assertTrue(unknown["partial"])
            self.assertEqual(unknown["watch"], [REF])
            self.assertEqual(unknown["inflight"][REF][RID]["run_id"], hit["run_id"])
            self.assertFalse(unknown["finished"])
        old = {REF: dict(hit, state="stopped")}
        done = p.run(tick=True)
        self.assertEqual(done["finished"][RID][REF]["state"], "stopped")
        self.assertFalse(done["watch"])
        self.assertFalse(done["partial"])
        self.assertFalse(done["inflight"])
        self.start.assert_not_called()

    def test_new_head_cannot_be_reissued_while_original_runs(self):
        self.receipts.side_effect = lambda rows, **kwargs: {REF: dict(order_id=RID, state="running")} if rows == [ROW] else {}
        p.run(tick=True)
        self.signal.return_value = dict(PULSE, at="2026-12-15T12:30:00+08:00")
        new = dict(ROW, head="1" * 40, evidence="2" * 64)
        self.inventory.return_value = {REF: (new["head"], new["base"], AT)}
        self.probe.return_value = new
        self.assertFalse(p.run(tick=True)["queues"]["requestable"])
        with self.assertRaises(ValueError):
            p.run(refs=[REF], actors=ACTORS)
        self.start.assert_not_called()

    def test_candidate_then_published_then_merged_then_retired(self):
        commit = "3" * 40
        self.receipts.return_value = {REF: dict(state="needs_tests", commit=commit)}
        self.assertEqual(p.run(tick=True)["project"][REF]["state"], "needs_tests")
        self.receipts.return_value = {}
        self.signal.return_value = dict(PULSE, at="2026-12-15T12:30:00+08:00")
        self.inventory.return_value = {REF: (commit, ROW["base"], AT)}
        self.probe.return_value = dict(ROW, head=commit, ci="passed", evidence="f" * 64)
        pushed = p.run(tick=True)
        self.assertEqual(pushed["project"][REF]["state"], "github_passed")
        self.assertEqual(pushed["watch"], [REF])
        self.signal.return_value = dict(PULSE, at="2026-12-15T13:00:00+08:00")
        self.inventory.return_value = {}
        self.probe.return_value = dict(ref=REF, action="merged", head=commit, base="", merge="a" * 40)
        self.receipts.return_value = {REF: dict(state="remote_merged")}
        merged = p.run(tick=True)
        self.assertEqual(merged["ended"][REF]["merge"], "a" * 40)
        self.assertEqual(merged["ended"][REF]["project"]["state"], "github_passed")
        self.assertEqual(merged["watch"], [])
        stamp = self.state.stat().st_ino
        self.assertEqual(p.run(tick=True), merged)
        self.assertEqual(self.state.stat().st_ino, stamp)
        self.receipts.return_value = {}
        self.signal.return_value = dict(PULSE, at="2026-12-15T13:30:00+08:00")
        retired = p.run(tick=True)
        self.assertEqual(retired["rows"], [])
        self.assertEqual(retired["ended"], merged["ended"])
        self.assertEqual(self.probe.call_count, 3)

    def test_legacy_pending_requires_matching_order_and_key_to_recover_row(self):
        data = p.run()
        key = "pr-patrol/" + "5" * 64
        data["pending"] = {REF: dict(key=key, id=RID)}
        p.save(self.state, data)
        for oid, k in (("4" * 32, key), (RID, "other")):
            self.receipts.return_value = {REF: dict(order_id=oid, key=k, state="investigated")}
            self.assertTrue(p.run(tick=True)["pending"])
        self.receipts.return_value = {REF: dict(order_id=RID, key=key, state="investigated")}
        recovered = p.run(tick=True)
        self.assertFalse(recovered["pending"])
        self.assertEqual(recovered["finished"][RID][REF]["evidence"], ROW["evidence"])
        self.start.assert_not_called()

    def test_legacy_pending_uses_original_identity_even_with_a_later_preflight(self):
        data = p.run()
        key = "pr-patrol/" + "5" * 64
        data["pending"] = {REF: dict(key=key, id=RID)}
        p.save(self.state, data)
        original = dict(order_id=RID, key=key, state="not_approved")
        later = dict(order_id="7" * 32, state="not_approved")
        self.receipts.side_effect = lambda rows, pins=None: {REF: original if pins else later}
        result = p.run(tick=True)
        self.assertFalse(result["pending"])
        self.assertEqual(result["finished"][RID][REF]["key"], key)
        self.assertEqual(result["results"][REF], later)
        self.start.assert_not_called()

    def test_unconfirmed_early_format_has_no_row(self):
        path = self.state
        data = p.run()
        data["pending"] = {REF: {"key": "missing"}}
        p.save(path, data)
        self.assertTrue(p.run(tick=True)["partial"])
        self.start.assert_not_called()

class Infrastructure(unittest.TestCase):
    def test_inventory_resolves_gh_like_followup(self):
        page = dict(totalCount=0, nodes=[])
        result = json.dumps(dict(data={"r0": {"pullRequests": page}}))
        for exists, binary in ((False, "gh"), (True, "/opt/homebrew/bin/gh")):
            with patch.object(Path, "exists", return_value=exists), patch("subprocess.check_output", return_value=result) as gh:
                self.assertEqual(p.inventory([REPO]), {})
                self.assertEqual(gh.call_args.args[0][0], binary)

    def test_github_incomplete_and_duplicate_read_rejected(self):
        node = dict(number=1, headRefOid=ROW["head"], baseRef={"target": {"oid": ROW["base"]}}, updatedAt=AT)

        def inventory(n, nodes, **more):
            page = dict(totalCount=n, nodes=nodes)
            result = dict(data={"r0": {"pullRequests": page}}, **more)
            with patch("subprocess.check_output", return_value=json.dumps(result)):
                return p.inventory([REPO])
        self.assertEqual(inventory(1, [node]), OPEN)
        with self.assertRaises(ValueError):
            inventory(2, [node])
        with self.assertRaises(ValueError):
            inventory(2, [node, node])
        with self.assertRaises(ValueError):
            inventory(1, [node], errors=["partial"])

    @unittest.skipUnless(sys.platform == "darwin", "读 macOS 系统设置")
    def test_no_proxy_alone_does_not_hide_system_proxy(self):
        # 不替换读取函数：系统设置里有代理，NO_PROXY 不能让它读不到。
        import urllib.request
        expected = urllib.request.getproxies_macosx_sysconf().get("https", "")
        with patch.dict(os.environ, {"HTTPS_PROXY": "", "NO_PROXY": "localhost"}, clear=True):
            env = p.follow.remote_env()
        if expected.startswith("http://127.0.0.1:"):
            self.assertEqual(env["HTTPS_PROXY"], expected)
        else:
            self.assertIsNone(env)

    def test_terminal_proxy_preserved_and_only_loopback_fallback(self):
        # 先按真实平台加载。Linux 若在伪装 darwin 后首次导入，会尝试加载 macOS 专用库。
        import urllib.request

        with patch.dict(os.environ, {}, clear=True), patch.object(sys, "platform", "darwin"), \
                patch.object(urllib.request, "getproxies_macosx_sysconf", create=True) as proxies, patch.object(urllib.request, "proxy_bypass", return_value=False):
            for bad in ("http://other:8888", "http://127.0.0.1:65536", "http://x@localhost:80"):
                proxies.return_value = {"https": bad}
                self.assertIsNone(p.follow.remote_env())
            proxies.return_value = {"https": "http://127.0.0.1:8888"}
            self.assertEqual(p.follow.remote_env(), {"HTTPS_PROXY": "http://127.0.0.1:8888"})
            with patch.object(urllib.request, "proxy_bypass", return_value=True):
                self.assertIsNone(p.follow.remote_env())
            # 常驻工作台的 launchd 配置：代理变量是空串，另外设了 NO_PROXY。两者都不算已选代理。
            service = {"HTTPS_PROXY": "", "HTTP_PROXY": "", "NO_PROXY": "localhost,127.0.0.1,::1"}
            with patch.dict(os.environ, service, clear=True):
                self.assertEqual(p.follow.remote_env(), {**service, "HTTPS_PROXY": "http://127.0.0.1:8888"})
            os.environ["all_proxy"] = "configured"
            self.assertIsNone(p.follow.remote_env())

    def test_missing_candidate_cannot_be_reported_as_saved(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(p, "ROOT", Path(tmp) / "state"), \
                patch.object(p.pr_receipts, "snapshot", return_value={REF: dict(state="needs_tests", commit="a" * 40)}):
            self.assertEqual(p.receipts([ROW])[REF]["state"], "unknown")

    def test_real_bundle_must_restore_its_commit(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            def git(*args):
                return p.follow.git(repo, *args)
            git("init", "-q")
            versions = []
            for text in ("start", "next", "done"):
                (repo / "note").write_text(text)
                git("add", "note")
                git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", text)
                versions.append(git("rev-parse", "HEAD"))
            base, head, commit = versions
            row = dict(ROW, head=head, base=base, action="ci")
            filename = p.follow.retain(repo, head, base, commit, repo / "archive")
            bundle = repo / "archive" / filename
            self.assertTrue(p.check_bundle(repo, bundle, commit, row))
            bundle.write_bytes(bundle.read_bytes().split(b"\n\n", 1)[0] + b"\n\n")
            with self.assertRaises((subprocess.CalledProcessError, ValueError)):
                p.check_bundle(repo, bundle, commit, row)
