"""按现有机器记录重建任务交接。只读，不能据此认领、派发或代替本人同意。"""
import hashlib
import json
import os
import re
import sqlite3
import stat
import subprocess
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

DESKTOP = re.compile(r"(codex|claude)/([1-9][0-9]{0,8})-[A-Za-z0-9][A-Za-z0-9._-]{0,136}")
TASK = re.compile(r"paios/([a-zA-Z0-9][a-zA-Z0-9._-]{0,99})")


def missing(reason):
    return dict(status="unverified", reason=reason)


def from_run(db, root, row):
    """自动找到历史运行号。正式委托仍由 T3 自己重查原运行与亲子关系。"""
    task = TASK.fullmatch(row["branch"])[1]
    runs = db.execute("""SELECT run_id, version, status, ended_at, input_json FROM workflow_runs
        WHERE workflow='paios-dev' AND idempotency_key=? LIMIT 2""", ("dev/" + task + "/",)).fetchall()
    if len(runs) != 1:
        return missing("run_count")
    run, version, status, ended, raw = runs[0]
    original = json.loads(raw)
    if not (run and version in (6, 7, 8) and ended and status in ("stopped", "completed") and
            original.get("resume") is None and original["project"] == str(root) and original["id"] == task):
        return missing("run_identity")
    repo, number = row["ref"].split("#")
    urls = db.execute("""SELECT url FROM workflow_run_references
        WHERE run_id=? AND kind='pullRequest' LIMIT 2""", (run,)).fetchall()
    if urls != [("https://github.com/" + repo + "/pull/" + number,)]:
        return missing("run_pr")
    steps = db.execute("""SELECT name,result_json FROM workflow_steps WHERE run_id=? AND kind='step'
        AND status='completed' AND (name='repo-full' OR name GLOB 'head-[0-9]*') ORDER BY rowid""",
                       (run,)).fetchall()
    if not steps or steps[0][0] != "repo-full" or json.loads(steps[0][1]) != repo:
        return missing("run_steps")

    def same_head(step):
        value = json.loads(step[1])
        return value["ok"] is True and value["state"] == "OPEN" and value["sha"] == row["head"]
    # 只审不合的第二次回读只证明出处，原执行器不接收这类运行，不能组单。
    if re.fullmatch(r"head-[0-9]+-b", steps[-1][0]):
        if (original.get("merge") is False and len(steps) >= 3 and steps[-2][0] + "-b" == steps[-1][0]
                and same_head(steps[-2]) and same_head(steps[-1])):
            return dict(status="review_only", kind="t3", reason="review_only", taskId=task)
        return missing("run_recheck")
    if not re.fullmatch(r"head-[0-9]+", steps[-1][0]) or not same_head(steps[-1]):
        return missing("run_head")
    return dict(status="matched", kind="t3", taskId=task, source=run)


def epoch(value):
    return int(datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp())


def task_ready(body):
    """结构预检，不凭关键词批准修复。执行方还要核对目标与验收语义。"""
    seen = set()
    section = None
    fence = None
    body = re.sub(r"(?s)<!--.*?(?:-->|$)", "", body)
    for raw in body.splitlines():
        line = raw.strip()
        if fence:
            if line.startswith(fence):
                fence = None
            continue
        if line.startswith(("```", "~~~")):
            fence = line[:3]
            continue
        if not line or line.startswith((">", "<")):
            continue
        title = re.fullmatch(r"(?:#{1,6}\s+)?(目标|修法|验收|验收标准|完成标准)(?:[：:](.*))?", line.strip("*"))
        if title:
            section = "goal" if title[1] in ("目标", "修法") else "acceptance"
            line = (title[2] or "").strip()
        elif line.startswith("#"):
            section = None
        text = line.strip(" -*[]。")
        if section and text:
            # 仅看每节首个实质行。后续备注不能把「待定」补成验收标准。
            if len(text) < 3 or text.lower().startswith((
                    "待", "暂无", "未定", "未确认", "稍后", "备注", "附注", "todo", "tbd", "n/a", "...")):
                return False
            seen.add(section)
            section = None
    return seen == {"goal", "acceptance"}


ZERO = "0" * 40


def changes(common, ref, limit):
    """原始引用日志才有 old。只支持有完整本机文件日志的仓库，缺证时保留技术分流。"""
    logs = common / "logs"
    path = logs / ref
    if path.resolve(strict=True) != path:
        raise ValueError("log path")
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
            raise ValueError("log type")
        data = stream.read(8 * 1024 * 1024 + 1)
    if len(data) > 8 * 1024 * 1024 or not data.endswith(b"\n"):
        raise ValueError("incomplete log")
    newer = None
    for raw in reversed(data[:-1].split(b"\n")[-limit:]):
        record = re.fullmatch(rb"([0-9a-f]{40}) ([0-9a-f]{40}) [^\t]+ (\d+) [+-]\d{4}\t(.*)", raw)
        if not record:
            raise ValueError("log record")
        old, new, stamp, subject = (part.decode() for part in record.groups())
        if newer and (new != newer[0] or int(stamp) > newer[1]):
            raise ValueError("log gap")
        newer = old, int(stamp)
        yield old, new, int(stamp), subject


def worktree_log(root, git, common, ref):
    """只读取当前检出该分支的工作树。没有独立 HEAD 记录就不推定改写来源。"""
    paths = []
    for block in git(root, "worktree", "list", "--porcelain", "-z").split("\0\0"):
        fields = block.split("\0")
        if "branch " + ref in fields and fields[0].startswith("worktree "):
            paths.append(fields[0][9:])
    if len(paths) != 1:
        return iter(())
    directory = Path(git(paths[0], "rev-parse", "--absolute-git-dir")).resolve()
    if directory != common and directory.parent != common / "worktrees":
        return iter(())
    return changes(directory, "HEAD", 2000)


def same_replay(read, old, onto, picks):
    """逐项保留顺序、次数、路径、模式和前后对象。相同文件上游已改变时宁可另核。"""
    def delta(before, after):
        # 原始树差异以 NUL 分隔路径，完整对象号覆盖缩进、换行和二进制内容。
        return read("diff-tree", "-r", "--raw", "-z", "--no-abbrev", "--no-commit-id",
                    "--no-renames", "--no-ext-diff", "--ignore-submodules=none", before, after)

    originals = read("rev-list", "--parents", "--reverse", "--max-count=" + str(len(picks) + 1),
                     old, "^" + onto).splitlines()
    if len(originals) != len(picks):
        return False
    parent = read("merge-base", "--all", old, onto)
    for entry, (before, after) in zip(originals, reversed(picks)):
        fields = entry.split()
        if len(fields) != 2 or fields[1] != parent or delta(parent, fields[0]) != delta(before, after):
            return False
        parent = fields[0]
    return parent == old


def rebased(read, history, ref, old, new, stamp, onto):
    """分支记结束，工作树须有独立的起点、逐次重放和返回本分支的记录。"""
    finish = (new, new, stamp, "rebase (finish): returning to " + ref)
    if finish not in history:
        return False
    picks = []
    for before, after, _, action in history:
        if action.startswith("rebase (start):"):
            if (before, after) != (old, onto):
                return False
            if not picks:
                return new == onto and read("merge-base", old, new) == old
            return same_replay(read, old, onto, picks)
        if not action.startswith("rebase (pick):"):
            return False
        if read("show", "-s", "--format=%P", after) != before:
            return False
        picks.append((before, after))
    return False


def normal_move(root, git, common, ref, old, new, stamp, subject):
    """动作文字只选择要核实的提交关系，不能单独证明一次提交。"""
    def read(*args):
        return git(root, "--no-replace-objects", *args)

    def parents(sha):
        return read("show", "-s", "--format=%P", sha).split()

    if old == ZERO:
        return subject.startswith("commit (initial):") and not parents(new)
    if subject.startswith("commit:"):
        return parents(new) == [old]
    if subject.startswith("commit (amend):"):
        # 同父不能证明修订。只认代码树、原作者与父列表不变的说明修订，改树另核。
        def identity(sha):
            return read("show", "-s", "--format=%P%n%T%n%an%n%ae%n%at", sha)
        if identity(old) != identity(new):
            return False
        refs = read("for-each-ref", "--format=%(refname)", "--points-at=" + new, "refs/heads")
        if set(refs.splitlines()) - {ref}:
            return False
        # Git 只记录首行，连续空白压成一个空格。
        fields = read("show", "-s", "--format=%ct%n%B", new).split("\n", 2)
        if len(fields) < 2 or fields[0] != str(stamp):
            return False
        first = re.sub(r"[ \t\r\v\f]+", " ", fields[1]).strip()
        if not first or subject != "commit (amend): " + first:
            return False
        return (old, new, stamp, subject) in worktree_log(root, git, common, ref)
    if subject.startswith("merge ") and subject.endswith(": Fast-forward"):
        return read("merge-base", old, new) == old
    if subject.startswith(("commit (merge):", "merge ")):
        graph = parents(new)
        return len(graph) >= 2 and graph[0] == old
    finish = re.fullmatch(r"rebase \(finish\): " + re.escape(ref) + r" onto ([0-9a-f]{40})", subject)
    if finish:
        onto = finish[1]
        if read("merge-base", onto, new) != onto or not read("merge-base", old, new):
            return False
        history = worktree_log(root, git, common, ref)
        return rebased(read, history, ref, old, new, stamp, onto)
    return False


def branch_gap(root, git, common, ref, pushes):
    # 同秒可能还有更早的重置。即便已找到首推，仍须查完该秒，不能把 X → 父 → X 当成新提交。
    seen = set()
    index = 0
    for old, new, stamp, subject in changes(common, ref, 2000):
        if not seen and new != pushes[0][0]:
            return "branch_head"
        if index == len(pushes):
            if stamp < pushes[-1][1]:
                return None
            if old == ZERO and new not in seen and subject.startswith("branch: Created from "):
                return None  # 仅作同秒内的起点，建分支本身不能匹配一次推送。
        if new in seen or new == old or old in seen or not normal_move(root, git, common, ref, old, new, stamp, subject):
            return "branch_replaced"
        seen.add(new)
        if index < len(pushes) and new == pushes[index][0]:
            if stamp > pushes[index][1]:
                return "branch_history"
            index += 1
        if index == len(pushes) and (stamp < pushes[-1][1] or old == ZERO):
            return None
    return "push_history"


def desktop(root, row, live, git, branch):
    provider, number = branch.groups()
    repo = row["ref"].split("#")[0]
    owner = repo.split("/")[0]
    refs = live["closingIssuesReferences"]
    if len(refs["nodes"]) != 1 or refs["totalCount"] != 1:
        return missing("issue_count")
    issue = refs["nodes"][0]
    if not (live["id"] and live["baseRefName"] == "main" and issue["id"] and issue["state"] == "OPEN"
            and issue["repository"]["nameWithOwner"] == repo and issue["number"] == int(number)
            and all((item["author"] or {}).get("login") == owner for item in (issue, live))
            and issue["title"].strip() and issue["body"].strip()):
        return missing("issue_identity")

    # 只有本机推送的远端跟踪日志才收。fetch、同名分支、送审文字都不能代替。
    name, sha = row["branch"], row["head"]
    upstream = "refs/remotes/origin/" + name
    git(root, "check-ref-format", upstream)
    if not all(git(root, "show-ref", "--verify", "--hash", ref) == sha
               for ref in ("refs/heads/" + name, upstream)):
        return missing("branch_head")
    common = Path(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")).resolve()
    opened, created = epoch(live["createdAt"]), epoch(issue["createdAt"])
    if issue["lastEditedAt"] and epoch(issue["lastEditedAt"]) >= opened:
        return missing("issue_revised")
    # 由近及远核对直到开 PR 时本机最后一条记录，不得跳过中间的 fetch 等事件。
    pushes = []
    for old, new, stamp, action in changes(common, upstream, 1000):
        if action != "update by push" or old == new:
            return missing("local_push")
        pushes.append((new, stamp))
        if stamp == opened:
            return missing("opening_order")
        if stamp < opened:
            break
    if not pushes or not created < pushes[-1][1] < opened or pushes[0][0] != sha:
        return missing("opening_push")
    # 日志时间已核对单调。开单前最后一次推送时就应有这份任务内容。
    if issue["lastEditedAt"] and epoch(issue["lastEditedAt"]) >= pushes[-1][1]:
        return missing("issue_after_push")
    gap = branch_gap(root, git, common, "refs/heads/" + name, pushes)
    if gap:
        return missing(gap)

    # 绑定任务版本和本机推送两端。对外只给同仓任务编号和摘要，不抄正文、路径或会话内容。
    anchor = [row["ref"], live["id"], live["createdAt"], owner, name, sha, pushes,
              issue["id"], number, issue["createdAt"], issue["lastEditedAt"], issue["title"], issue["body"]]
    key = hashlib.sha256(json.dumps(anchor).encode()).hexdigest()
    return dict(status="matched", kind="desktop", taskId=provider + "-" + number,
                issue=repo + "#" + number, source="desktop/" + key, task_ready=task_ready(issue["body"]))


def discover(root, row, live, git):
    """失败仅影响来源。保留原有技术分流，不能把来源缺失当作本人需要决定。"""
    try:
        if TASK.fullmatch(row["branch"]):
            home = Path(os.getenv("T3CODE_HOME") or Path.home() / ".t3")
            path = home / "userdata/statev2.sqlite"
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
                db.execute("BEGIN")
                return from_run(db, root, row)
        match = DESKTOP.fullmatch(row["branch"])
        if match:
            return desktop(root, row, live, git, match)
        return missing("branch_format")
    except (KeyError, TypeError, AttributeError, ValueError, OSError, sqlite3.Error, subprocess.SubprocessError):
        return missing("source_unavailable")


def bind(evidence, proof):
    """任务内容和推送记录变化使桌面证据失效。已存在的 T3 票据沿用原口径。"""
    if proof.get("kind") == "desktop":
        return hashlib.sha256(json.dumps([evidence, proof["source"]]).encode()).hexdigest()
    return evidence


def matches_remote(row, refs):
    """在 git 远端回读中把实时目标、分支和 PR 引用逐个对齐。"""
    n = row["ref"].split("#")[1]
    return (refs.get("refs/heads/main") == row["base"] and
            refs.get("refs/heads/" + row["branch"]) == row["head"] and
            refs.get("refs/pull/" + n + "/head") == row["head"])


def handoff(row, actors=None):
    """只在受信脚本内部用本次完整核查结果生成输入，绝不调用 T3 或触发验证。"""
    if actors is not None and (len(actors) != 2 or actors[0] == actors[1] or
                               not set(actors) <= {"claude", "codex", "antigravity"}):
        raise ValueError("需要两名不同的执行方")
    action = row["action"]
    if action not in ("conflict", "ci", "review", "issue", "check_replacement", "handoff"):
        return dict(status="not_actionable", reason=action)
    item = row.get("origin") or {}
    if item.get("status") != "matched":
        return dict(status="unverified", reason=item.get("reason", "missing_source"))
    if (not all(re.fullmatch("[0-9a-f]{40}", row.get(k, "")) for k in ("head", "base")) or
            not all(re.fullmatch("[0-9a-f]{64}", row.get(k, "")) for k in ("remote", "evidence"))):
        return dict(status="unverified", reason="guard_required")
    if item["kind"] not in ("t3", "desktop"):
        return dict(status="unverified", reason="unsupported_origin")
    ready = item["kind"] == "t3" or item.get("task_ready") is True
    scope = "local_candidate" if ready and not row["exceptions"] and action in ("conflict", "ci") else "audit"
    result = dict(status="requires_owner", scope=scope)
    if actors is not None:
        result["order"] = dict(items=[dict(source=item["source"], taskId=item["taskId"], ref=row["ref"],
                                           head=row["head"], evidence=row["evidence"],
                                           implementer=actors[0], reviewer=actors[1])])
    return result
