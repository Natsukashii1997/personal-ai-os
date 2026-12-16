"""在本地裸库完成真实推送，GitHub、T3 和时间由夹具提供。"""
import copy
import json
import os
from unittest.mock import patch
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import pr_followup as care
import pr_origin as origin

REPO = "Natsukashii1997/demo"
REF = REPO + "#42"
OWNER = {"login": "Natsukashii1997"}


class Desktop(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.git("init", "-q")
        self.git("init", "-q", "--bare", "upstream")
        self.git("remote", "add", "origin", str(self.root / "upstream"))
        self.git("checkout", "-qb", "codex/23-fix")
        self.commit()
        self.git("push", "-q", "origin", "HEAD")
        self.row = dict(ref=REF, branch="codex/23-fix", head=self.git("rev-parse", "HEAD"),
                        base="b"*40, evidence="d"*64, action="conflict")
        self.issue = dict(number=23, id="i", state="OPEN", author=OWNER, repository=dict(nameWithOwner=REPO),
                          createdAt="2025-01-01T00:00:00Z", lastEditedAt=None, title="task",
                          body="目标和验收 PRIVATE TEXT")
        self.live = dict(id="p", author=OWNER, createdAt="2099-01-01T00:00:00Z",
                         baseRefName="main", closingIssuesReferences=dict(nodes=[self.issue], totalCount=1))

    def git(self, *args):
        return care.git(self.root, *args)

    def commit(self):
        self.git("-c", "user.name=test", "-c", "user.email=test@example.invalid",
                 "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-qm", "test")

    def lookup(self, row=None, live=None):
        return origin.discover(self.root, row or self.row, live or self.live, care.git)

    def test_push_before_pr_and_new_push_are_reconstructible(self):
        before = self.lookup()
        self.assertEqual(before["taskId"], "codex-23")
        self.assertEqual(before["issue"], REPO + "#23")
        self.assertRegex(before["source"], r"^desktop/[a-f0-9]{64}$")
        self.assertNotIn("PRIVATE", json.dumps(before))
        self.assertEqual(before, self.lookup())
        packet = origin.handoff(dict(self.row, origin=before, remote="c"*64, exceptions=0), ["claude","codex"])
        self.assertEqual(packet["order"]["items"][0]["source"], before["source"])
        self.issue["body"] += "修订"
        self.assertNotEqual(before["source"], self.lookup()["source"])
        self.commit()
        self.assertFalse(self.lookup().get("source"))
        self.git("push", "-q", "origin", "HEAD")
        self.assertFalse(self.lookup().get("source"))
        self.row["head"] = self.git("rev-parse", "HEAD")
        self.assertNotEqual(before["source"], self.lookup()["source"])

    def test_fetch_is_not_push_even_at_the_same_sha(self):
        self.git("branch", "claude/23-demo")
        self.git("update-ref", "refs/remotes/origin/claude/23-demo", "HEAD")
        self.assertFalse(self.lookup(dict(self.row, branch="claude/23-demo")).get("source"))
        self.git("checkout", "-q", "claude/23-demo")
        self.commit()
        self.git("push", "-q", "origin", "HEAD")
        proof = self.lookup(dict(self.row, branch="claude/23-demo", head=self.git("rev-parse", "HEAD")))
        self.assertEqual(proof["taskId"], "claude-23")

    def test_intervening_fetch_cannot_be_hidden_by_push(self):
        # 跟踪分支开 PR 前一条为 fetch，即使后面真实推送也不能追认来源。
        sha = self.row["head"]
        upstream = "refs/remotes/origin/" + self.row["branch"]
        self.live["createdAt"] = "2026-02-01T00:00:00Z"
        def git(root, *args):
            if args[0] == "reflog":
                return "\n".join(f"{sha} {upstream}@{{{time}}} {msg}" for time, msg in [
                    (1797406413, "update by push"), (1767225600, "fetch origin"), (1767139200, "update by push")])
            return care.git(root, *args)
        self.assertFalse(origin.discover(self.root, self.row, self.live, git).get("source"))

    def test_local_amend_survives_but_replacement_does_not(self):
        # 两次推送之间开 PR，固定模拟时间，只对临时裸库改写分支。
        self.live["createdAt"] = "2026-02-01T00:00:00Z"
        initial = self.row["head"]
        def read():
            def git(root, *args):
                if args[0] == "reflog" and args[-1].startswith("refs/remotes/"):
                    return "\n".join(f"{sha} {args[-1]}@{{{stamp}}} update by push"
                                     for sha, stamp in [(self.row["head"], 1797406413), (initial, 1767225600)])
                if args[0] == "reflog":
                    log = care.git(root, *args)
                    import re
                    return "\n".join(re.sub(r"@\{[0-9]+\}", "@{1767225500}" if line.startswith(initial) else
                                              "@{1797406400}", line) for line in log.splitlines())
                return care.git(root, *args)
            return origin.discover(self.root, self.row, self.live, git)
        self.git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgSign=false",
                 "commit", "--allow-empty", "--amend", "-qm", "amended")
        self.commit()  # 同一次推送之前允许有多次本地提交
        self.git("push", "-q", "--force-with-lease", "origin", "HEAD")
        self.row["head"] = self.git("rev-parse", "HEAD")
        self.assertEqual(read()["status"], "matched")
        self.git("checkout", "-qb", "another")
        self.commit()
        self.git("branch", "-f", self.row["branch"], "HEAD")
        self.git("push", "-q", "origin", self.row["branch"])
        self.row["head"] = self.git("rev-parse", "HEAD")
        self.assertEqual(read()["status"], "unverified")

    def test_same_branch_recreated_after_original_push_is_not_continuous(self):
        import re
        def git(root, *args):
            out = care.git(root, *args)
            if args[0] == "reflog" and args[-1].startswith("refs/heads/"):
                return re.sub(r"@\{[0-9]+\}", "@{4102444800}", out)
            return out
        self.assertFalse(origin.discover(self.root, self.row, self.live, git).get("source"))

    def test_issue_version_at_push_not_just_opening(self):
        from datetime import datetime, timezone
        import re
        real_log = self.git("reflog", "show", "--date=unix", "--format=%gD", "refs/remotes/origin/" + self.row["branch"])
        pushed = int(re.search(r"@\{(\d+)\}", real_log)[1])
        def stamp(t):
            return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        self.issue["lastEditedAt"] = stamp(pushed - 1)
        self.assertEqual(self.lookup()["status"], "matched")
        self.issue["lastEditedAt"] = stamp(pushed + 1)
        self.assertEqual(self.lookup()["status"], "unverified")
        self.commit()
        self.git("push", "-q", "origin", "HEAD")
        self.row["head"] = self.git("rev-parse", "HEAD")
        def git(root, *args):
            out = care.git(root, *args)
            if args[0] == "reflog" and args[-1].startswith("refs/remotes/"):
                return re.sub(r"@\{[0-9]+\}", "@{" + str(pushed + 5) + "}", out, count=1)
            return out
        self.assertEqual(origin.discover(self.root, self.row, self.live, git)["status"], "matched")

        # 同一修订、同一推送序列，若最新补推晚于开 PR，不能倒推成开单时已有该版本。
        self.live["createdAt"] = stamp(pushed + 3)
        self.assertEqual(origin.discover(self.root, self.row, self.live, git)["status"], "unverified")

    def test_ambiguous_github_seconds_do_not_establish_order(self):
        import re
        from datetime import datetime, timezone
        log = self.git("reflog", "show", "--date=unix", "--format=%gD", "refs/remotes/origin/" + self.row["branch"])
        pushed = int(re.search(r"@\{(\d+)\}", log)[1])
        def stamp(seconds):
            return datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        for field, when in [("createdAt", pushed), ("lastEditedAt", pushed),
                            ("lastEditedAt", pushed + 0.9)]:
            with self.subTest(field=field, when=when):
                live = copy.deepcopy(self.live)
                live["closingIssuesReferences"]["nodes"][0][field] = stamp(when)
                self.assertFalse(self.lookup(live=live).get("source"))
        self.assertFalse(self.lookup(live=dict(self.live, createdAt=stamp(pushed))).get("source"))

    def test_same_sha_same_second_cannot_hide_reset_or_branch_creation(self):
        import re
        def lookup(action):
            def git(root, *args):
                out = care.git(root, *args)
                if args[0] != "reflog":
                    return out
                out = re.sub(r"@\{[0-9]+\}", "@{1797406413}", out)
                if args[-1].startswith("refs/heads/"):
                    return out.split("} ", 1)[0] + "} " + action
                return out
            return origin.discover(self.root, self.row, self.live, git)
        self.assertEqual(lookup("commit: normal")["status"], "matched")
        for msg in ["reset: moving to HEAD", "branch: Created from HEAD", "Branch: renamed"]:
            with self.subTest(msg=msg):
                self.assertEqual(lookup(msg)["reason"], "branch_replaced")

    def move(self, *args):
        self.git("-c", "user.name=test", "-c", "user.email=test@example.invalid",
                 "-c", "commit.gpgSign=false", *args)

    def publish(self):
        self.git("push", "-q", "--force-with-lease", "origin", "HEAD")
        self.row["head"] = self.git("rev-parse", "HEAD")
        self.assertEqual(self.lookup()["status"], "matched")

    def test_return_to_pushed_child_in_one_second(self):
        # X 的直接父到 X 也是合理的父子关系，必须继续检查同秒更早的回退。
        with patch.dict(os.environ, GIT_COMMITTER_DATE="2030-01-01T00:00:00Z"):
            self.commit()
            self.publish()
            sha = self.row["head"]
            self.git("reset", "--soft", "HEAD^")
            self.git("update-ref", "-m", "commit: forged", "HEAD", sha)
            self.assertEqual(self.git("rev-parse", "HEAD"), sha)
            self.assertFalse(self.lookup().get("source"))

    def test_commit_subject_does_not_prove_parent(self):
        with patch.dict(os.environ, GIT_COMMITTER_DATE="2030-01-01T00:00:00Z"):
            self.git("checkout", "-qb", "side")
            self.commit()
            self.commit()
            other = self.git("rev-parse", "HEAD")
            self.git("checkout", "-q", self.row["branch"])
            self.git("update-ref", "-m", "commit: unrelated", "HEAD", other)
            self.git("push", "-q", "origin", "HEAD")
            self.assertFalse(self.lookup(dict(self.row, head=other)).get("source"))

    def test_merge_fast_forward_and_rebase_with_real_pushes(self):
        with patch.dict(os.environ, GIT_COMMITTER_DATE="2030-01-01T00:00:00Z"):
            self.git("checkout", "-qb", "side")
            self.move("commit", "--allow-empty", "-qm", "side1")
            self.git("checkout", "-q", self.row["branch"])
            self.move("merge", "--ff-only", "side")
            self.publish()
            self.git("checkout", "-q", "side")
            self.move("commit", "--allow-empty", "-qm", "side2")
            self.git("checkout", "-q", self.row["branch"])
            self.commit()
            self.move("merge", "--no-ff", "-qm", "merge", "side")
            self.publish()
            self.git("branch", "-f", "side", "HEAD")
            self.commit()
            self.publish()
            self.git("checkout", "-q", "side")
            self.move("commit", "--allow-empty", "-qm", "base")
            self.git("checkout", "-q", self.row["branch"])
            self.move("rebase", "--keep-empty", "side")
            self.publish()

    def test_task_readiness_is_separate_from_origin(self):
        for text, ready in [("## 目标\n处理重复\n## 验收\n重复输入仅执行一次", True),
                            ("目标：修正同步\n完成标准：重复输入不重发", True),
                            ("验收：待确认\n目标：修复重复", False),
                            ("## 目标\n修正重复\n## 验收\n<!--\n待替换的模板\n-->", False),
                            ("目标：修复重复\n## 验收\n待定\n备注：先看一下", False),
                            ("目标：修复重复\n## 验收\n备注：先看一下", False),
                            ("只有标题", False), ("## 目标\n处理重复\n## 验收\n待定", False),
                            ("## 目标\n处理重复\n```\n## 验收\n假的\n```", False)]:
            self.issue["body"] = text
            proof = self.lookup()
            self.assertEqual(proof["status"], "matched")
            self.assertIs(proof["task_ready"], ready)
            packet = origin.handoff(dict(self.row, origin=proof, remote="c"*64, exceptions=0))
            self.assertEqual(packet["scope"], "local_candidate" if ready else "audit")

    def test_issue_changes_invalidate_evidence(self):
        before = self.lookup()
        first = origin.bind("e"*64, before)
        self.issue["body"] = "new scope"
        self.assertNotEqual(first, origin.bind("e"*64, self.lookup()))
        self.assertEqual("e"*64, origin.bind("e"*64, dict(kind="t3")))
        self.issue["lastEditedAt"] = "2099-02-01T00:00:00Z"
        self.assertFalse(self.lookup().get("source"))

    def test_issue_and_owner_must_agree_not_just_branch_text(self):
        for update in [dict(author={"login": "external"}), dict(baseRefName="other"),
                       dict(createdAt="2025-02-01T00:00:00Z"), dict(closingIssuesReferences=dict(totalCount=0,nodes=[])),
                       dict(closingIssuesReferences=dict(totalCount=2, nodes=[self.issue] * 2))]:
            self.assertFalse(self.lookup(live=dict(self.live, **update)).get("source"))
        for delta in [dict(number=22), dict(state="CLOSED"), dict(body=""), dict(id=""),
                      dict(author=None), dict(repository=dict(nameWithOwner="other/demo"))]:
            live = copy.deepcopy(self.live)
            live["closingIssuesReferences"]["nodes"][0].update(delta)
            self.assertFalse(self.lookup(live=live).get("source"))
        for branch in ["codex/023-fix", "codex/23-x\n", "codex/23-x~", "claude/no-id"]:
            self.assertFalse(self.lookup(dict(self.row, branch=branch)).get("source"))


class T3(unittest.TestCase):
    def test_requires_original_single_completed_run_and_last_full_head(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.executescript("""
          CREATE TABLE workflow_runs(run_id,workflow,version,idempotency_key,status,ended_at,input_json);
          CREATE TABLE workflow_steps(run_id,name,kind,status,result_json);
          CREATE TABLE workflow_run_references(run_id,kind,url);
        """)
        db.execute("INSERT INTO workflow_runs VALUES('run','paios-dev',8,'dev/a/','stopped','now',?)",
                   (json.dumps(dict(project="/work/demo",id="a")),))
        db.execute("INSERT INTO workflow_run_references VALUES('run','pullRequest',?)",
                   ("https://github.com/"+REPO+"/pull/42",))
        db.execute("INSERT INTO workflow_steps VALUES('run','repo-full','step','completed',?)", (json.dumps(REPO),))
        def head(sha):
            db.execute("INSERT INTO workflow_steps VALUES('run','head-0','step','completed',?)",
                       (json.dumps(dict(ok=True,state="OPEN",sha=sha)),))
        head("a"*40)
        row = dict(ref=REF, head="a"*40, branch="paios/a")
        def read():
            return origin.from_run(db, Path("/work/demo"), row)
        self.assertEqual(read()["source"], "run")
        head("b"*40)
        self.assertFalse(read().get("source"))
        head("a"*40)
        db.execute("UPDATE workflow_runs SET input_json=?", (json.dumps(dict(project="/work/demo",id="a",merge=False)),))
        for sha, ok, matches in [("a"*40,True,True), ("b"*40,True,False), ("a"*40,False,False)]:
            db.execute("INSERT INTO workflow_steps VALUES('run','head-0-b','step','completed',?)",
                       (json.dumps(dict(ok=ok,state="OPEN",sha=sha)),))
            proof = read()
            self.assertEqual(proof.get("status") == "review_only", matches)
            self.assertNotIn("source", proof)
            db.execute("DELETE FROM workflow_steps WHERE name='head-0-b'")
        db.execute("INSERT INTO workflow_runs SELECT * FROM workflow_runs")
        self.assertFalse(read().get("source"))


    def test_custom_home_does_not_read_default_instance(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, T3CODE_HOME=folder):
            with patch.object(origin.sqlite3, "connect", side_effect=sqlite3.OperationalError) as connect:
                self.assertFalse(origin.discover(Path("/work/demo"), dict(branch="paios/t1"), {}, None).get("source"))
                self.assertEqual(connect.call_args.args[0], Path(folder).as_uri()+"/userdata/statev2.sqlite?mode=ro")


class Handoff(unittest.TestCase):
    def setUp(self):
        self.row = dict(ref=REF, head="1"*40, base="2"*40, evidence="3"*64, remote="4"*64,
                        branch="paios/a", action="conflict", reasons=[], exceptions=0,
                        origin=dict(kind="t3", status="matched", source="run", taskId="a"))

    def test_prepared_request_matches_order_without_permission(self):
        packet = origin.handoff(self.row, ["claude", "codex"])
        self.assertEqual(packet["scope"], "local_candidate")
        self.assertEqual(packet["status"], "requires_owner")
        self.assertEqual(packet["order"], dict(items=[dict(
            ref=REF, head="1"*40, evidence="3"*64, source="run", taskId="a",
            implementer="claude", reviewer="codex")]))
        self.assertNotIn("order", origin.handoff(self.row))
        for change in [dict(action="issue"), dict(exceptions=1,reasons=["例外"]), dict(action="review")]:
            self.assertEqual(origin.handoff(dict(self.row, **change))["scope"],"audit")
        with self.assertRaises(ValueError):
            origin.handoff(self.row, ["codex", "codex"])

    def test_source_is_not_eligibility_and_preparation_never_starts_work(self):
        for change in [dict(action=x) for x in ["unknown","merged","closed","hold","outside","decision",
                                                  "decided","checks","verify","executor"]] + [
                dict(origin=origin.missing("issue_count")), dict(remote=""), dict(head="1234")]:
            packet = origin.handoff(dict(self.row, **change), ["claude", "codex"])
            self.assertNotIn("order", packet)
            self.assertNotEqual(packet["status"], "requires_owner")

    def test_remote_refs_must_match_github_even_if_all_readable(self):
        refs = {"refs/heads/main": self.row["base"],"refs/heads/paios/a": self.row["head"],
                "refs/pull/42/head": self.row["head"]}
        self.assertTrue(origin.matches_remote(self.row, refs))
        for ref in refs:
            self.assertFalse(origin.matches_remote(self.row, {**refs,ref:"0"*40}))
            self.assertFalse(origin.matches_remote(self.row, {k:v for k,v in refs.items() if k!=ref}))
