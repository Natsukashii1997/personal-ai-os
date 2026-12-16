"""使用本地夹具，不读正式名册、账本或运行记录。"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import pr_followup as care

A, B, C = ("a" * 40, "b" * 40, "c" * 40)


def facts(**changes):
    return dict(dict(state="OPEN", draft=False, target="main", conflict=True, ci="passed",
                     block="解决冲突", exceptions=0, prior=False, closed=[], write=True,
                     handed=False, pending=False, held=False, review="", issue=True,
                     complete=True, review_note=False), **changes)


class Routes(unittest.TestCase):
    def test_repair_before_decision(self):
        self.assertEqual(care.route(facts(exceptions=1)), "conflict")
        clean = facts(conflict=False, block="", exceptions=1)
        self.assertEqual(care.route(clean), "decision")
        self.assertEqual(care.route(dict(clean, prior=True)), "decided")
        self.assertEqual(care.route(dict(clean, ci="failed")), "ci")
        self.assertEqual(care.route(dict(clean, exceptions=0)), "handoff")


    def test_technical_states_never_count_as_closed(self):
        for change, want in [
            ({"pending": True}, "unknown"), ({"complete": False}, "unknown"),
            ({"draft": True}, "hold"), ({"held": True}, "hold"), ({"write": False}, "outside"),
            ({"closed": [12]}, "check_replacement"), ({"handed": True}, "executor"),
            ({"target": "next"}, "outside"), ({"state": "CLOSED"}, "closed"),
            ({"state": "MERGED"}, "merged"), ({"conflict": False, "ci": "running"}, "checks"),
            ({"conflict": False, "review_note": True}, "review"),
            ({"conflict": False, "issue": False}, "issue"),
        ]:
            self.assertEqual(care.route(facts(**change)), want, change)


class Versions(unittest.TestCase):
    def setUp(self):
        self.ref = "Natsukashii1997/a#12"
        self.p = dict(number=12, state="OPEN", baseRefName="main", headRefName="codex/a",
                      headRefOid=A, baseRefOid=C, updatedAt="stamp")
        self.live = dict(self.p, baseRef=dict(target=dict(oid=B)), headRef=dict(target=dict(oid=A)),
                         closingIssuesReferences=dict(totalCount=0, nodes=[]))

    def test_use_live_base_not_pr_creation_base(self):
        self.assertEqual(care.identity(self.ref, self.p, self.live), (A, B))
        for change in [dict(headRefOid=B), dict(headRef=None), dict(updatedAt="other"),
                       dict(number=23), dict(state="CLOSED"), dict(baseRefName="next"),
                       dict(baseRef=dict(target=dict(oid=C[:12])))]:
            with self.assertRaises(ValueError):
                care.identity(self.ref, self.p, dict(self.live, **change))


    def test_closed_issue_identifies_possible_replacement_only(self):
        repo = dict(nameWithOwner="Natsukashii1997/a")
        item = dict(number=45, merged=True, repository=repo)
        row = dict(number=9, state="CLOSED", repository=repo, timelineItems=dict(nodes=[dict(closer=item)]))
        refs = self.live["closingIssuesReferences"]
        refs.update(totalCount=1, nodes=[row])
        self.assertEqual(care.issues(repo["nameWithOwner"], self.live), ([9], [45]))
        refs["totalCount"] = 3
        with self.assertRaises(ValueError):
            care.issues(repo["nameWithOwner"], self.live)

    def test_merged_requires_commit_and_times_but_not_deleted_branch(self):
        p = dict(self.p, state="MERGED", closedAt="then", mergedAt="then", mergeCommit={"oid": B})
        self.assertEqual(care.identity(self.ref, p, dict(p, headRef=None)), (A, ""))
        with self.assertRaises(ValueError):
            care.identity(self.ref, p, dict(p, mergeCommit={"oid": C}))

    def test_review_version_is_not_just_review_decision(self):
        first = {"id": "1", "state": "CHANGES_REQUESTED", "updatedAt": "a", "commit": {"oid": A}}
        reviews = {"totalCount": 1, "nodes": [first]}
        before = care.review_version(reviews, {"totalCount": 0, "nodes": []})
        first["updatedAt"] = "b"
        self.assertNotEqual(care.review_version(reviews, {"totalCount": 0, "nodes": []}), before)
        reviews["totalCount"] = 2
        with self.assertRaises(ValueError):
            care.review_version(reviews, {"totalCount": 0, "nodes": []})

    def test_review_threads_and_incomplete_pages(self):
        c = dict(id="c", body="original", updatedAt="a", lastEditedAt=None)
        t = dict(id="t", isResolved=False, isOutdated=False, comments=dict(totalCount=1, nodes=[c]))
        reviews = dict(totalCount=0, nodes=[])
        threads = dict(totalCount=1, nodes=[t])
        fingerprint = lambda: care.review_version(reviews, threads)
        for target, key, value in [(c, "body", "changed"), (c, "updatedAt", "b"),
                                   (t, "isResolved", True), (t, "isOutdated", True)]:
            before = fingerprint()
            target[key] = value
            self.assertNotEqual(before, fingerprint())
        t["comments"]["totalCount"] = 2
        with self.assertRaises(ValueError):
            fingerprint()
        t["comments"]["nodes"].append(dict(c, id="reply"))
        self.assertNotEqual(before, fingerprint())
        threads["totalCount"] = 2
        with self.assertRaises(ValueError):
            fingerprint()

    def test_recheck_after_save(self):
        row = dict(head=A, base=B, evidence="x", action="conflict")
        prior = dict(row, remote="stable")
        care.confirm_saved(prior, row, "stable")
        for key in row:
            with self.assertRaises(ValueError):
                care.confirm_saved(prior, dict(row, **{key: "changed"}), "stable")
        with self.assertRaises(ValueError):
            care.confirm_saved(prior, row, "changed")

    def test_hold_and_changed_evidence(self):
        self.assertTrue(care.on_hold("**暂不合并**，等验收"))
        self.assertTrue(care.on_hold("先不送审、不合并。尚未恢复送审。", "正文注明暂缓"))
        self.assertFalse(care.on_hold("先不送审、不合并。现已恢复，请核准。", ""))
        self.assertFalse(care.on_hold("> 先不送审、不合并。\n现已恢复，请核准。", ""))
        self.assertFalse(care.on_hold("原来暂不合并，现已恢复。", ""))
        self.assertTrue(care.on_hold("> **合并前还差一步** 未核实，请不要合并", ""))
        self.assertTrue(care.on_hold("<!-- change-guard:begin -->检查<!-- change-guard:end -->\n暂不合并"))
        guard = "<!-- change-guard:begin head=" + A + " status=blocked -->\n结论：不能合并（4 项未审）\n<!-- change-guard:end -->"
        self.assertFalse(care.on_hold(guard))
        self.assertTrue(care.on_hold(guard + "\n暂不合并"))
        self.assertTrue(care.on_hold("先不合并\n" + guard))
        self.assertTrue(care.on_hold("不能合并"))
        self.assertFalse(care.on_hold("普通 PR，CI 通过"))
        for value in ("base", "head", "evidence", "action"):
            a = dict(base=B, head=A, evidence="pass", action="ci")
            self.assertNotEqual(care.digest(a), care.digest(dict(a, **{value: "changed"})))



class Candidate(unittest.TestCase):
    def test_real_git_accepts_reviewable_conflict_resolution_only(self):
        import tempfile
        import subprocess
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            def git(*args):
                return subprocess.check_output(["git", "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
                    "-c", "commit.gpgSign=false", "-C", d, *args],
                    stderr=subprocess.DEVNULL, text=True).strip()
            def commit(text):
                (root / "note").write_text(text + "\n")
                git("add", ".")
                git("commit", "-qm", "fixture")
                return git("rev-parse", "HEAD")
            git("init", "-q")
            start = commit("start")
            base = commit("main")
            git("checkout", "-q", "--detach", start)
            head = commit("pr")
            with self.assertRaises(subprocess.CalledProcessError):
                git("merge", "--no-commit", base)
            markers = commit((root / "note").read_text().strip())
            def candidate():
                return git("commit-tree", git("write-tree"), "-m", "candidate", "-p", head, "-p", base)
            check = lambda sha: care.trees(root, dict(head=head, base=base, action="conflict"), sha)
            for sha in [markers, base, head, start[:8]]:
                with self.assertRaises(ValueError):
                    check(sha)
            (root / "note").write_text("main\npr\n")
            git("add", "note")
            sha = candidate()
            self.assertEqual(check(sha), ["note"])
            record = {}
            care.trees(root, dict(head=head, base=base, action="conflict"), sha, record)
            self.assertEqual((record["exit"], record["commit"]), (0, sha))
            self.assertIn("--check", record["command"])
            self.assertEqual(len(record["digest"]), 64)
            # 在双亲各自文本上都只增行；删任一方都要按改动旧内容处理。
            self.assertEqual(record["deleting"], [])
            for version in ("main", "pr", "replaced"):
                (root / "note").write_text(version + "\n")
                git("add", "note")
                evidence = {}
                care.trees(root, dict(head=head, base=base, action="conflict"), candidate(), evidence)
                self.assertEqual(evidence["deleting"], ["note"])
            (root / "note").write_text("main\npr\n")
            git("add", "note")
            with tempfile.TemporaryDirectory() as location:
                store = Path(location)
                name = care.retain(root, head, base, sha, store)
                self.assertEqual(care.retain(root, head, base, sha, store), name)
                self.assertIn(sha, git("bundle", "list-heads", str(store / name)))
                git("bundle", "verify", str(store / name))
                (store / name).write_text("truncated")
                with self.assertRaises((ValueError, subprocess.CalledProcessError)):
                    care.retain(root, head, base, sha, store)
            (root / "unrelated").write_text("no")
            git("add", "unrelated")
            with self.assertRaises(ValueError):
                check(candidate())
