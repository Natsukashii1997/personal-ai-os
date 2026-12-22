"""原任务核对既有 PR。只读 GitHub、合并官和本机 Git，不执行 PR 提供的命令。"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import pr_origin

WORK = Path.home() / "Documents/ChatGPT/个人/work"
SHA = re.compile("[0-9a-f]{40}")
REF = re.compile(r"Natsukashii1997/([A-Za-z0-9][\w.-]*)#([1-9][0-9]{0,8})", re.ASCII)


def route(f):
    """结果按首要处理项分组，其余阻塞及例外继续保留。decision 仅是候选。"""
    if f["state"] in ("MERGED", "CLOSED"):
        return f["state"].lower()
    if not f["complete"] or f["pending"]:
        return "unknown"
    if f["draft"] or f["held"]:
        return "hold"
    if f["target"] != "main" or not f["write"]:
        return "outside"
    if f["closed"]:
        return "check_replacement"
    if f["handed"]:
        return "executor"
    if f["conflict"]:
        return "conflict"
    if f["ci"] == "failed":
        return "ci"
    if f["ci"] != "passed":
        return "checks"
    if not f["issue"]:
        return "issue"
    if f["review"] == "CHANGES_REQUESTED" or f["review_note"]:
        return "review"
    if f["block"]:
        return "verify"
    if f["exceptions"]:
        return "decided" if f["prior"] else "decision"
    return "handoff"



LIVE = """query($repo:String!, $num:Int!) {
 repository(owner:"Natsukashii1997", name:$repo) {
  pullRequest(number:$num) {
   id createdAt author { login } number state updatedAt headRefName baseRefName headRefOid
   headRef { target { oid } } baseRef { target { oid } }
   mergeCommit { oid } mergedAt closedAt
   reviews(first:100) { totalCount nodes { id state updatedAt commit { oid } } }
   reviewThreads(first:50) {
    totalCount nodes { id isResolved isOutdated
     comments(first:50) { totalCount nodes { id body updatedAt lastEditedAt } }
    }
   }
   closingIssuesReferences(first:50) {
    totalCount nodes { id title body createdAt lastEditedAt author { login } number state repository { nameWithOwner }
     timelineItems(last:1,itemTypes:[CLOSED_EVENT]) {
      nodes { ... on ClosedEvent { closer { ... on PullRequest { number merged repository { nameWithOwner } } } } }
     }
    }
   }
  }
 }
}"""


def require(ok):
    if not ok:
        raise ValueError("读取不完整或证据已变化")


def identity(ref, pr, live):
    repo, n = ref.split("#")
    require(pr["number"] == int(n) and all(pr[k] == live[k] for k in
            ("number", "state", "headRefName", "baseRefName", "headRefOid", "updatedAt")))
    head = pr["headRefOid"]
    require(bool(SHA.fullmatch(head)))
    if pr["state"] in ("MERGED", "CLOSED"):
        require(pr["closedAt"] and pr["closedAt"] == live["closedAt"])
        if pr["state"] == "MERGED":
            require(pr["mergedAt"] and pr["mergedAt"] == live["mergedAt"] and
                    pr["mergeCommit"] == live["mergeCommit"] and SHA.fullmatch(live["mergeCommit"]["oid"]))
        else:
            require(not pr["mergedAt"] and not live["mergedAt"])
        return head, ""
    require(pr["state"] == "OPEN" and live["headRef"] and live["baseRef"])
    base = live["baseRef"]["target"]["oid"]
    require(SHA.fullmatch(base) and live["headRef"]["target"]["oid"] == head)
    return head, base


def issues(repo, live):
    refs = live["closingIssuesReferences"]
    nodes = refs["nodes"]
    require(len(nodes) == refs["totalCount"])
    closed, possible = [], []
    for issue in nodes:
        require(issue["repository"]["nameWithOwner"] == repo and issue["state"] in ("CLOSED", "OPEN"))
        if issue["state"] == "CLOSED":
            closed.append(issue["number"])
            for event in issue["timelineItems"]["nodes"]:
                closer = event.get("closer") or {}
                if closer.get("merged") is True and closer["repository"]["nameWithOwner"] == repo:
                    possible.append(closer["number"])
    return sorted(closed), sorted(set(possible))


def digest(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()

def review_version(reviews, threads):
    def complete(page):
        nodes = page["nodes"]
        require(len(nodes) == len({x["id"] for x in nodes if x["id"]}) == page["totalCount"])
        return nodes

    votes = sorted((x["id"], x["state"], x["updatedAt"], (x.get("commit") or {}).get("oid") or "")
                   for x in complete(reviews))
    discussion = []
    for thread in complete(threads):
        require(type(thread["isResolved"]) is bool and type(thread["isOutdated"]) is bool)
        messages = sorted((c["id"], digest(c["body"]), c["updatedAt"], c["lastEditedAt"])
                          for c in complete(thread["comments"]))
        discussion.append((thread["id"], thread["isResolved"], thread["isOutdated"], messages))
    return digest([votes, sorted(discussion)])


def confirm_saved(before, after, remote):
    require(before["remote"] == remote and all(before[key] == after[key]
            for key in ("head", "base", "action", "evidence")))


def on_hold(body, block=""):
    # 正式暂缓及恢复以合并官的正文判定为准，另保留作者的其他明确暂停要求。
    if block == "正文注明暂缓":
        return True
    plain = re.sub(r"(?s)```.*?```", "", body)
    notice = re.compile(r"^>[^*\n]*\*\*[^*\n]*(?:未送审|合并前还差一步)[^*\n]*\*\*")
    body = "\n".join(line for line in plain.splitlines()
                     if not line.lstrip().startswith(">") or notice.match(line.lstrip()))
    body = body.replace("先不送审、不合并", "")
    body = re.sub(r"(?m)^原来暂不合并，现已恢复。?$", "", body)
    # 机器清单的未审结论不代表原任务主动暂停。只剔除完整清单末尾这一行，
    # 标记之前、内部及之后的其他暂停语句全部保留。
    body = body.replace("\r\n", "\n")
    start = re.search(r"<!-- change-guard:begin head=[0-9a-f]{40} status=blocked -->", body)
    if start and body.count("<!-- change-guard:begin") == body.count("<!-- change-guard:end -->") == 1:
        body = body[:start.end()] + re.sub(
            r"(?m)^结论：不能合并（[0-9]+ 项未审）$(?=\n<!-- change-guard:end -->)", "", body[start.end():])
    return bool(re.search(r"(?:暂不|暂缓|暂停|禁止|先不|(?<!要)不要|先别|不得|不能)(?:送审|合并)|"
                          r"只开\s*PR[，、, ]*不合并|do not merge|\[wip\]", body, re.I))


def remote_env():
    # T3 的服务进程可能没有终端的代理环境。只给这次只读 Git 子进程沿用
    # macOS 已在使用的本机 HTTP 代理，不改全局环境、Git 配置或已有代理选择。
    if sys.platform != "darwin" or any(v and k.lower() in ("https_proxy", "http_proxy", "all_proxy")
                                       for k, v in os.environ.items()):
        return None
    # 直接读系统设置：getproxies() 只要看到 NO_PROXY 就只认环境变量，常驻服务正好设了它。
    from urllib.request import getproxies_macosx_sysconf, proxy_bypass
    proxy = getproxies_macosx_sysconf().get("https", "")
    hit = re.fullmatch(r"http://(?:127\.0\.0\.1|localhost|\[::1\]):([1-9][0-9]{0,4})/?", proxy)
    if hit and int(hit[1]) <= 65535 and not proxy_bypass("github.com"):
        return dict(os.environ, HTTPS_PROXY=proxy)
    return None


def git(root, *args):
    env = remote_env() if args[:3] == ("ls-remote", "--refs", "origin") else None
    return subprocess.check_output(["git", "-C", str(root), *args], timeout=20, env=env,
                                   stderr=subprocess.DEVNULL).decode().strip()


def project(ref, mo):
    match = REF.fullmatch(ref)
    require(match)
    repo = ref.split("#")[0]
    entries = json.loads((WORK / "digital-twin/projects.json").read_text())["projects"]
    rows = [p for p in entries if p.get("github") == repo]
    require(len(rows) == 1 and rows[0]["category"] == "活跃" and rows[0]["main"] == "main")
    root = Path(rows[0]["path"]).expanduser()
    require(root == WORK / match[1] and root.resolve() == root and
            mo.github_repo(git(root, "remote", "get-url", "origin")) == repo)
    return root, rows[0].get("write_allowed") is True


def gh_binary():
    binary = "/opt/homebrew/bin/gh"
    return binary if Path(binary).exists() else "gh"


def read(ref, mo):
    match = REF.fullmatch(ref)
    require(match)
    def gh(*args):
        return json.loads(subprocess.check_output([gh_binary(), *args], timeout=25, stderr=subprocess.DEVNULL))
    fields = mo.PR_FIELDS + ",headRefName,baseRefName,mergeStateStatus,updatedAt,mergeCommit,reviewDecision"
    pr = gh("pr", "view", match[2], "-R", ref.split("#")[0], "--json", fields)
    check = gh("api", "graphql", "-f", "query=" + LIVE, "-f", "repo=" + match[1], "-F", "num=" + match[2])
    require(not check.get("errors"))
    return pr, check["data"]["repository"]["pullRequest"]


def check_state(checks, failing):
    if not checks or not all(checks):
        return "unknown"
    if set(checks) & failing:
        return "failed"
    return "passed" if set(checks) <= {"SUCCESS", "SKIPPED", "NEUTRAL"} else "waiting"


def inspect(ref):
    # 从受信安装副本调用 #516 纯判定及只读账本，不导入待处理分支上的代码。
    sys.path.insert(0, str(Path.home() / ".hermes/scripts"))
    import merge_officer as mo
    import merge_policy as mp
    import pdaily_data as pd
    import pdaily_facts as pf
    root, writable = project(ref, mo)
    repo, number = ref.split("#")
    pr, live = read(ref, mo)
    head, base = identity(ref, pr, live)
    out = dict(ref=ref, head=head, base=base)
    if pr["state"] != "OPEN":
        return dict(out, action=pr["state"].lower(), merge=(live.get("mergeCommit") or {}).get("oid"))

    closed, possible = issues(repo, live)
    rules = mo.load_rules()
    m = pd.merge_snapshot(repo, pr, rules)
    facts = mo.facts_of(repo, pr)
    require(facts["from_fork"] is False and not mo.malformed(facts) and
            type(pr["isDraft"]) is bool and isinstance(pr["body"], str) and
            isinstance(pr["labels"], list) and facts["files_total"] == len(facts["paths"]))
    # 目标分支的实时提交由第二次读取提供。旧卡指纹仍严格沿用合并官的口径。
    notes = []
    prior = (repo, number, head, m["evidence_sha"]) in pf.decided_evidence(notes)
    hands = [h for h in mp.handoffs() if h["repo"] == repo and str(h["pr"]) == number]
    require(not mp.ledger_problem() and len(hands) <= 1)
    if subprocess.run(["git", "-C", str(root), "cat-file", "-e", base + "^{commit}"],
                      capture_output=True, timeout=15, env=dict(os.environ, GIT_NO_LAZY_FETCH="1")).returncode:
        return dict(out, action="unknown", reason="missing_base")
    goal = pd.goal(root, base)
    held = goal["kind"] == "暂停" or on_hold(pr["body"], m["blocked"])
    conflict = pr["mergeable"] == "CONFLICTING" and pr["mergeStateStatus"] == "DIRTY"
    ok = conflict or (pr["mergeable"] == "MERGEABLE" and pr["mergeStateStatus"] not in ("UNKNOWN", "DIRTY", None))
    f = dict(state="OPEN", draft=pr["isDraft"], target=m["target"], conflict=conflict,
             ci=check_state(m["checks"], mo.FAILING), block=m["blocked"], exceptions=len(m["ask"]),
             prior=prior, closed=closed, write=writable, held=held,
             handed=bool(hands and hands[0]["head"] == head), pending=bool(mp.unsettled(repo, number)),
             complete=ok, review=pr["reviewDecision"], issue=facts["closes"],
             review_note=m["blocked"] == "核对独立审查回执")
    action = route(f)
    out.update(action=action, branch=pr["headRefName"], reasons=m["ask"],
               exception_paths=facts["paths"] if m["ask"] else [], exceptions=f["exceptions"], ci=f["ci"], closed=closed,
               possible=possible, held=held, draft=f["draft"], prior=prior)
    out["evidence"] = digest([out, f, m["evidence_sha"], pr["headRefName"], digest(pr["body"]),
                              review_version(live["reviews"], live["reviewThreads"])])
    out["origin"] = pr_origin.discover(root, out, live, git)
    out["evidence"] = pr_origin.bind(out["evidence"], out["origin"])
    return out


def conflict_tree(head, base, run):
    # GitHub 的 baseRefOid 可能仍指向旧提交。一定要用刚回读的 baseRef.target。
    result = run("merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", head, base)
    require(result.returncode == 1)
    tree, *names = result.stdout.decode().rstrip("\0").split("\0")
    require(SHA.fullmatch(tree) and names and all(names))
    return tree, sorted(set(names))


def changed_prior_lines(run, parents, candidate, names):
    """对照真实父版本。仅净增行可免旧内容检查，二进制或仅元数据变化从严。"""
    changed = set()
    for parent in parents:
        result = run("--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv",
                     "--no-renames", "--numstat", "-z", parent, candidate, "--", *names)
        require(result.returncode == 0)
        for item in result.stdout.decode().split("\0"):
            if item:
                added, removed, path = item.split("\t", 2)
                if removed != "0" or not added.isdigit() or int(added) == 0:
                    changed.add(path)
    return sorted(changed)


def trees(root, row, candidate=None, record=None):
    """合并预演的树和冲突对象只写临时对象库。绝不 checkout、改工作区或写分支。"""
    with tempfile.TemporaryDirectory(prefix="paios-pr-") as tmp:
        objects = git(root, "rev-parse", "--path-format=absolute", "--git-path", "objects")
        env = dict(os.environ, GIT_OBJECT_DIRECTORY=tmp, GIT_ALTERNATE_OBJECT_DIRECTORIES=objects,
                   GIT_NO_REPLACE_OBJECTS="1", GIT_NO_LAZY_FETCH="1")
        def run(*args):
            return subprocess.run(["git", "-C", str(root), *args], capture_output=True, timeout=40, env=env)

        head, base = row["head"], row["base"]
        require(SHA.fullmatch(head) and SHA.fullmatch(base))
        if run("cat-file", "-e", head + "^{commit}").returncode:
            raise LookupError("missing_head")
        if row["action"] == "conflict":
            tree, names = conflict_tree(head, base, run)
            parents = [head, base]
        else:
            require(row["action"] == "ci")
            tree, names, parents = head, [], [head]
        if candidate is None:
            return names
        require(SHA.fullmatch(candidate))
        obj = run("rev-list", "-1", "--parents", candidate)
        require(obj.returncode == 0 and obj.stdout.decode().split() == [candidate] + parents)
        files = run("diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", tree, candidate)
        require(files.returncode == 0 and files.stdout)
        touched = files.stdout.decode().rstrip("\0").split("\0")
        if names:
            require(set(touched) == set(names))
        # 对比原头而非带冲突标记的临时树，不能把残留标记当成旧内容。
        command = ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--check",
                   head, candidate, "--", *names]
        result = run(*command)
        require(result.returncode == 0)
        if record is not None:
            log = [hashlib.sha256(data).hexdigest() for data in (result.stdout, result.stderr)]
            record.update(commit=candidate, command=["git", *command], exit=result.returncode, log=log)
            record["deleting"] = changed_prior_lines(run, parents, candidate, names)
            record["digest"] = digest([head, base, record])
        return sorted(touched)



def remote_digest(root, row=None):
    # 只比较可见引用。并发变化的归因不明，不能声称一定是某个执行方写的。
    result = git(root, "ls-remote", "--refs", "origin", "refs/heads/*", "refs/tags/*", "refs/pull/*/head")
    refs = dict()
    for line in result.splitlines():
        sha, name = line.split("\t")
        require(SHA.fullmatch(sha) and name not in refs)
        refs[name] = sha
    require("refs/heads/main" in refs)
    if row is not None and row.get("origin", {}).get("status") == "matched":
        if not pr_origin.matches_remote(row, refs):
            row["origin"] = pr_origin.missing("remote_changed")
            row.pop("evidence", None)
    return digest(refs)


def retain(root, head, base, commit, archive):
    """把候选的增量保存成 Git bundle。只在临时裸库建引用，不改原仓库。"""
    require(all(SHA.fullmatch(oid) for oid in (head, base, commit)))
    archive.mkdir(mode=0o700, exist_ok=True, parents=True)
    name = commit + ".bundle"
    dest = archive / name
    ref = "refs/heads/candidate"
    objects = git(root, "rev-parse", "--path-format=absolute", "--git-path", "objects")
    with tempfile.TemporaryDirectory(dir=archive) as tmp:
        repo = Path(tmp)
        git(repo, "init", "--bare", "-q")
        (repo / "objects/info/alternates").write_text(objects + "\n")
        git(repo, "update-ref", ref, commit)
        file = repo / name
        git(repo, "bundle", "create", str(file), ref, "^" + head, "^" + base)
        file.chmod(0o600)
        try:
            os.link(file, dest)
        except FileExistsError:
            require(not dest.is_symlink() and dest.is_file() and dest.read_bytes() == file.read_bytes())
        git(repo, "bundle", "verify", str(dest))
        require(git(repo, "bundle", "list-heads", str(dest)) == commit + " " + ref)
    return name



def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ref", help="owner/repo#number")
    parser.add_argument("--candidate", help="本地候选的完整提交号")
    parser.add_argument("--evidence", help="原任务领到的证据指纹")
    parser.add_argument("--probe", action="store_true", help="本机重现冲突，仅读取已有对象")
    parser.add_argument("--guard", action="store_true", help="比对同仓可见远端引用")
    parser.add_argument("--retain", action="store_true", help="仅为已核验的本地候选保存增量")
    parser.add_argument("--prepare", nargs=2, metavar=("执行", "复测"),
                        help="只准备具名委托的输入，不启动任务。自动带上 --guard --probe")
    args = parser.parse_args()
    if args.prepare:
        if args.candidate or args.retain:
            parser.error("不能同时准备委托和核对候选")
        args.guard = args.probe = True
    try:
        if args.retain:
            require(args.candidate and args.evidence and args.guard)
        row = inspect(args.ref)
        root = WORK / REF.fullmatch(args.ref)[1]
        if args.guard:
            row["remote"] = remote_digest(root, row)
        if args.evidence:
            require(row.get("evidence") == args.evidence)
        if args.candidate is not None or (args.probe and row["action"] == "conflict"):
            if args.candidate is not None:
                require(args.evidence and row["action"] in ("conflict", "ci"))
            record = {}
            row["files"] = trees(root, row, args.candidate, record)
            if args.candidate:
                # 不接受候选额外触碰的受保护路径，不能靠改测试结论抹掉原有例外。
                import merge_officer as mo
                require(not row["reasons"] and not mo.exception_reasons(
                    dict(repo=args.ref.split("#")[0], paths=row["files"], deleting=record["deleting"],
                         labels=[], from_fork=False, files_total=len(row["files"])), mo.load_rules()))
                row["verification"] = record
        if args.retain:
            archive = Path.home() / "Library/Application Support/personal-ai-os/evidence/pr-followup"
            name = retain(root, row["head"], row["base"], args.candidate, archive)
            confirm_saved(row, inspect(args.ref), remote_digest(root))
            row["bundle"] = name
        if not args.candidate:
            row["handoff"] = pr_origin.handoff(row, args.prepare)
        print(json.dumps(row, ensure_ascii=False))
        if args.prepare and "order" not in row["handoff"]:
            return 2
    except LookupError as exc:
        print(json.dumps({"action": "unknown", "reason": "missing_head" if str(exc) == "missing_head" else "missing_field"}))
        return 2
    except Exception as exc:
        # 故障输出不夹带外部命令原文、PR 正文或本机路径。无结果与已完成必须可区分。
        print(json.dumps({"action": "unknown", "reason": type(exc).__name__}))
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
