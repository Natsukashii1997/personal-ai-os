"""按现有机器记录重建任务交接。只读，不能据此认领、派发或代替本人同意。"""
import hashlib
import json
import os
import re
import sqlite3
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
    log = git(root, "reflog", "show", "-n", "1000", "--date=unix", "--format=%H %gD %gs", upstream)
    opened, created = epoch(live["createdAt"]), epoch(issue["createdAt"])
    if issue["lastEditedAt"] and epoch(issue["lastEditedAt"]) >= opened:
        return missing("issue_revised")
    entry = re.compile(r"([0-9a-f]{40}) " + re.escape(upstream) + r"@\{([0-9]+)\} update by push")
    # 由近及远核对直到开 PR 时本机最后一条记录，不得跳过中间的 fetch 等事件。
    pushes = []
    first = None
    for line in log.splitlines():
        event = entry.fullmatch(line)
        if not event:
            return missing("local_push")
        pushes.append(event.groups())
        # 两个系统只有秒级精度。同秒不能判定是开单前还是开单后推送。
        if int(event[2]) == opened:
            return missing("opening_order")
        if int(event[2]) < opened:
            first = event
            break
    if not first or int(first[2]) <= created or pushes[0][0] != sha:
        return missing("opening_push")
    # 开单前最后一次推送时就应有这份任务内容，后补提交不能倒推开单依据。
    if issue["lastEditedAt"] and epoch(issue["lastEditedAt"]) >= min(int(first[2]), int(pushes[0][1])):
        return missing("issue_after_push")
    # 变基或 amend 会换祖先。在同一本地分支逐次找到这些推送，禁止跨断档、重置或换支。
    local = "refs/heads/" + name
    history = git(root, "reflog", "show", "-n", "2000", "--date=unix", "--format=%H %gD %gs", local)
    change = re.compile(r"([0-9a-f]{40}) " + re.escape(local) + r"@\{([0-9]+)\} (.*)")
    index = 0
    for line in history.splitlines():
        item = change.fullmatch(line)
        if not item:
            return missing("branch_history")
        # 先核动作，包括最后命中的那一条，防止同秒、同 SHA 的 reset 或重建冒认推送。
        if not item[3].startswith(("commit:", "commit (initial):", "commit (amend):", "commit (merge):",
                                   "merge ", "rebase (finish):")):
            return missing("branch_replaced")
        if item[1] == pushes[index][0]:
            if int(item[2]) > int(pushes[index][1]):
                return missing("branch_history")
            index += 1
            if index == len(pushes):
                break
    if index != len(pushes):
        return missing("push_history")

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
