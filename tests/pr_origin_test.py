"""在本地裸库完成真实推送，GitHub、T3 和时间由夹具提供。"""
import copy
import json
from pathlib import Path
import sqlite3
import subprocess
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
        db.execute("INSERT INTO workflow_runs SELECT * FROM workflow_runs")
        self.assertFalse(read().get("source"))
