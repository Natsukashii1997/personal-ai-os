"""消费已签署巡视的回执。定时入口只核查和回读，具名委托只能显式提出。"""
import argparse
import concurrent.futures
import fcntl
import json
import os
import subprocess
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path

import pr_followup as follow
import pr_origin
import pr_receipts
from pr_followup import require

ROOT = Path.home() / "Library/Application Support/personal-ai-os/pr-patrol"
WORKER = Path(__file__).with_name("pr_followup.py")
FRESH = 40 * 60
# 一轮巡视只对账，不消费巡视产生的任何文本或执行指令。
FIELDS = ("ref", "head", "base", "action", "evidence", "origin", "handoff", "remote",
          "exceptions", "reasons", "ci", "draft", "held", "reason", "merge")
TERMINAL = ("merged", "closed")


def signal():
    sys.path.insert(0, str(Path.home() / ".hermes/scripts"))
    import merge_officer as mo
    import merge_policy as mp
    raw = json.loads((mo.SHADOW / "patrol.json").read_text())
    repos = sorted(mo.active_repos())
    active, _, signed = mp.active(mo.load_rules())
    return pulse(raw, repos, signed["signed_at"] if active else None, time.time())


def pulse(raw, repos, start, now):
    at = raw["at"]
    stamp = datetime.fromisoformat(at)
    require(stamp.tzinfo and repos and len(set(repos)) == len(repos))
    require(all(follow.REF.fullmatch(repo + "#1") for repo in repos))
    if not (start and 0 <= now - stamp.timestamp() < FRESH and raw["status"] == "complete"
            and raw["failed"] == {} and raw["notice"] in ("none", "checked")):
        return None
    # 只读演练也会写 complete，但不会推进签署后的合并补查水位。
    for repo in repos:
        if (raw["complete"].get(repo) != at or
                raw["audit"].get(repo) != {"start": start, "through": at}):
            return None
    return dict(at=at, start=start, repos=repos)


def inventory(repos):
    # 用目标分支此刻的提交，不能用 PR 创建时的 baseRefOid。超限或截断不接受部分清单。
    fields = "pullRequests(first:100,states:OPEN){totalCount nodes{number headRefOid baseRef{target{oid}} updatedAt}}"
    query = "query {" + " ".join(
        'r%d:repository(owner:"%s",name:"%s"){%s}' % (i, *repo.split("/"), fields)
        for i, repo in enumerate(repos)) + "}"
    result = json.loads(subprocess.check_output(
        [follow.gh_binary(), "api", "graphql", "-f", "query=" + query],
        timeout=55, stderr=subprocess.DEVNULL))
    require(not result.get("errors"))
    out = {}
    for i, repo in enumerate(repos):
        page = result["data"]["r" + str(i)]["pullRequests"]
        require(len(page["nodes"]) == page["totalCount"])
        for item in page["nodes"]:
            ref = repo + "#" + str(item["number"])
            head, base = item["headRefOid"], item["baseRef"]["target"]["oid"]
            require(follow.REF.fullmatch(ref) and ref not in out and item["updatedAt"])
            require(follow.SHA.fullmatch(head) and follow.SHA.fullmatch(base))
            out[ref] = (head, base, item["updatedAt"])
    return out


def probe(ref):
    require(follow.REF.fullmatch(ref))
    run = subprocess.run([sys.executable, "-B", str(WORKER), ref, "--guard", "--probe"],
                         timeout=125, capture_output=True)
    row = json.loads(run.stdout)
    require(run.returncode == 0 and row["ref"] == ref and row["action"] != "unknown")
    if row["action"] not in TERMINAL:
        require(row["handoff"] == pr_origin.handoff(row))
        require(row["origin"].get("reason") not in ("source_unavailable", "remote_changed"))
    return {key: row[key] for key in FIELDS if key in row}


def collect(patrol, tracked):
    repos = patrol["repos"]
    opened = inventory(repos)
    refs = list(opened) + sorted(ref for ref in tracked if ref not in opened and ref.split("#")[0] in repos)
    def one(ref):
        try:
            return probe(ref)
        except (ValueError, OSError, subprocess.SubprocessError, KeyError, TypeError) as exc:
            # 缺一项本机对象时其他仓照常查，不记为整轮完成，也不允许给未知项组单。
            return dict(ref=ref, action="unknown", reason=type(exc).__name__)

    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as workers:
        found = list(workers.map(one, refs))
    for row in found:
        ref = row["ref"]
        if row["action"] == "unknown":
            continue
        if ref in opened:
            require(row["action"] not in TERMINAL and (row["head"], row["base"]) == opened[ref][:2])
        else:
            require(row["action"] in TERMINAL)
    require(inventory(repos) == opened)
    return found


def save(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as tmp:
        json.dump(data, tmp, ensure_ascii=False)
        tmp.flush()
        os.fsync(tmp.fileno())
    os.replace(tmp.name, path)


def read(path, default):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return default


def check_bundle(repo, archive, commit, row):
    # verify/list-heads 只校验头部和前提。实际把 PACK 还原到临时库，
    # 即使原仓还保留候选对象也要证明该包本身携带了候选提交。
    require(not archive.is_symlink() and archive.is_file())
    with tempfile.TemporaryDirectory(prefix="pr-verify-") as tmp:
        obj = follow.git(repo, "rev-parse", "--path-format=absolute", "--git-path", "objects")
        env = dict(os.environ, GIT_ALTERNATE_OBJECT_DIRECTORIES=obj, GIT_NO_REPLACE_OBJECTS="1",
                   GIT_NO_LAZY_FETCH="1")
        def git(*args):
            return subprocess.check_output(["git", "-C", tmp, *args], env=env, timeout=30,
                                           stderr=subprocess.DEVNULL).decode().strip()
        git("init", "--bare", "-q")
        git("bundle", "verify", str(archive))
        require(git("bundle", "unbundle", str(archive)) == commit + " refs/heads/candidate")
        packs = list((Path(tmp) / "objects/pack").glob("*.idx"))
        require(len(packs) == 1)
        require(any(line.startswith(commit + " commit ") for line in git("verify-pack", "-v", str(packs[0])).splitlines()))
        parents = [row["head"], row["base"]] if row["action"] == "conflict" else [row["head"]]
        require(git("rev-list", "--parents", "-1", commit).split() == [commit, *parents])
        return git("rev-parse", commit + "^{tree}") != git("rev-parse", row["base"] + "^{tree}")


def receipts(rows, *, pins=None):
    # 子任务完成后单独核对本地保留件，不能把 AI 报告当作可交付的项目测试。
    result = pr_receipts.snapshot(rows, pins=pins)
    for row in rows:
        hit = result.get(row["ref"])
        if not hit or hit["state"] != "needs_tests":
            continue
        commit = hit["commit"]
        require(follow.SHA.fullmatch(commit))
        archive = ROOT.parent / "evidence/pr-followup" / (commit + ".bundle")
        repo = follow.WORK / follow.REF.fullmatch(row["ref"])[1]
        try:
            if not check_bundle(repo, archive, commit, row):
                hit["state"] = "check_replacement"
        except (ValueError, OSError, subprocess.SubprocessError):
            hit["state"] = "unknown"
    return result


def queues(rows, results, busy=()):
    # 本人决策、具名委托、查证里提到的问题各走一条。AI 提到的问题先由原任务核实。
    out = dict(decisions=[], requestable=[], check_questions=[], unknown=[], technical=[])
    for row in rows:
        ref = row["ref"]
        result = results.get(ref, {})
        if row["action"] == "unknown" or result.get("state") == "unknown":
            out["unknown"].append(ref)
        elif row["action"] == "decision":
            out["decisions"].append(ref)
        elif result.get("review_question"):
            out["check_questions"].append(ref)
        elif not result and ref not in busy and row.get("handoff", {}).get("status") == "requires_owner":
            out["requestable"].append(ref)
        elif row["action"] not in (*TERMINAL, "hold", "outside", "executor", "decided"):
            out["technical"].append(ref)
    return out


def validations(rows, result, prior):
    """项目检查必须对应候选本身。未推送的候选不可借用旧 PR 的绿灯。"""
    out = {}
    for row in rows:
        ref = row["ref"]
        hit = result.get(ref, {})
        commit = (hit["commit"] if hit.get("state") == "needs_tests"
                  else prior.get(ref, {}).get("commit"))
        if not commit:
            continue
        check = "needs_tests"
        if row.get("head") == commit and row.get("ci") in ("passed", "waiting", "failed"):
            check = "github_" + row["ci"]
        elif row["action"] in TERMINAL and row["head"] == commit:
            check = prior.get(ref, {}).get("state", check)
        out[ref] = dict(commit=commit, state=check)
    return out


def same_run(job, hit):
    return hit.get("order_id") and all(not job.get(k) or job[k] == hit.get(k)
                                       for k in ("key", "order_id", "run_id"))


def reconcile(data, live, result):
    """同一 PR 可以先后有多笔在途原单。每笔均有可核验的终态才能解除占用。"""
    jobs = {}
    for ref, batch in data.get("inflight", {}).items():
        if "row" in batch:  # 先前每个 PR 仅保存一笔在途委托
            batch = {batch["order_id"]: batch}
        for oid, job in batch.items():
            require(oid and oid == job["order_id"] and job["row"]["ref"] == ref)
            jobs[ref, oid] = job
    finished = dict(data.get("finished", {}))
    pending = data["pending"]
    remaining, running = {}, {}
    for ref, request in pending.items():
        job = dict(row=request.get("row"), key=request["key"], order_id=request.get("id"))
        # 老启动记录没有原始行时，仅在原键、父运行号、现场证据均核实后补齐。
        if (not job["row"] and job["order_id"] and job["key"] and live.get(ref, {}).get("evidence")
                and same_run(job, result.get(ref, {}))):
            job["row"] = live[ref]
        jobs[ref, None] = job

    # 兼容只有 results 的旧快照。首次发现的外部在途委托也要保存原始行。
    for rows, hits in ((data["rows"], data["results"]), (live.values(), result)):
        for row in rows:
            ref = row["ref"]
            hit = hits.get(ref, {})
            if hit.get("state") != "running":
                continue
            if ref in pending and same_run(jobs[ref, None], hit):
                continue
            jobs.setdefault((ref, hit["order_id"]), dict(hit, row=row))

    # 现场换版、退场或读取不全，都不能拿现场行代替当时的委托。
    unknown = set()
    for (ref, oid), job in jobs.items():
        row = job["row"]
        hit = result.get(ref, {})
        stale = not row or any(row.get(k) != live.get(ref, {}).get(k) for k in ("head", "base", "evidence"))
        if row and (stale or not same_run(job, hit)):
            hit = receipts([row], pins={ref: job}).get(ref, {})
        state = hit.get("state")
        matches = row and row["ref"] == ref and same_run(job, hit)
        if not matches or state not in ("running", "investigated", "needs_tests", "check_replacement",
                                        "stopped", "preflight_failed", "not_approved"):
            if oid is None:
                remaining[ref] = pending[ref]
            else:
                running.setdefault(ref, {})[oid] = dict(job, stale=stale, state="unknown")
            unknown.add(ref)
        elif state == "running":
            running.setdefault(ref, {})[hit["order_id"]] = dict(hit, row=row, stale=stale)
        else:
            # 一批最多三项。只归档原单，旧版候选和提问均不写入新版现场。
            batch = finished.get(hit["order_id"], {}).copy()
            batch[ref] = dict(hit, head=row["head"], evidence=row["evidence"], stale=stale)
            finished[hit["order_id"]] = batch
    for ref in unknown:
        result[ref] = dict(state="unknown")
    return remaining, running, finished


def refresh(path, data, patrol):
    previous = data["results"]
    old = data["rows"]
    pending = data["pending"]
    # 过期回执或重复信号不重新查全仓，但已提交的任务仍需回读。
    current = data.get("patrol")
    # 认领后可能已经换版。当前证据变化即停用旧委托，但继续跟踪该 PR 直到回读终态。
    tracked = set(data.get("watch", [])) | set(pending) | set(data.get("inflight", {}))
    tracked.update(ref for ref in set(previous) | set(data.get("project", {}))
                   if not previous.get(ref, {}).get("state", "").startswith("remote_"))
    if patrol and current and current != patrol:
        require(datetime.fromisoformat(current["at"]) < datetime.fromisoformat(patrol["at"]))
    if patrol and (current != patrol or data.get("incomplete_inventory")):
        rows = collect(patrol, tracked)
        require(signal() == patrol)
    else:
        rows = old
    result = receipts(rows)
    if rows == old:
        # 首次看见结束态，立刻重读相应 PR，不能等下一轮，也不能把旧 SHA 的结果贴到新版本上。
        changed = {ref for ref, x in result.items() if previous.get(ref) != x and x["state"] != "running"}
        if changed:
            rows = [probe(x["ref"]) if x["ref"] in changed else x for x in rows]
            result = receipts(rows)
    # 启动超时不能解释为没发出。仅由相应的 T3 回执消除本地未决标记。
    live = {x["ref"]: x for x in rows}
    remaining, running, finished = reconcile(data, live, result)
    incomplete = any(row["action"] == "unknown" for row in rows)
    partial = incomplete or any(hit["state"] == "unknown" for hit in result.values())
    project = validations(rows, result, data.get("project", {}))
    ended = dict(data.get("ended", {}))
    tracked.update(result)
    for ref, row in live.items():
        if row["action"] in TERMINAL:
            final = dict(action=row["action"], head=row["head"], merge=row.get("merge"))
            old_end = ended.get(ref, {})
            same = all(old_end.get(k) == v for k, v in final.items())
            ended[ref] = dict(final, project=project.pop(ref, old_end.get("project") if same else None))
            tracked.discard(ref)
        elif row["action"] != "unknown":
            ended.pop(ref, None)
    tracked.update(running)
    tracked.update(remaining)
    new = dict(version=1, rows=rows, results=result, pending=remaining, partial=partial,
               inflight=running, finished=finished,
               patrol=patrol or current, incomplete_inventory=incomplete,
               project=project, watch=sorted(tracked), ended=ended,
               queues=queues(rows, result, running) if patrol else None)
    if patrol:
        require(signal() == patrol)
    if new != data:
        save(path, new)
    return new


def submit(path, data, refs, actors, retry):
    # 只有显式入口可调用。缓存只用来发现变化，委托内容从重新核过的原任务产生。
    require(len(set(refs)) == len(refs) and 1 <= len(refs) <= 3 and actors)
    require(not retry or len(refs) == 1)
    listed = {row["ref"]: row for row in data["rows"]}
    items = []
    for ref in sorted(refs):
        require(ref in listed and ref not in data["pending"] and ref not in data.get("inflight", {}))
        prior = data["results"].get(ref)
        if retry:
            require(prior and prior.get("order_id") == retry and
                    prior["state"] in ("preflight_failed", "not_approved"))
        else:
            require(not prior)
        require(listed[ref].get("handoff", {}).get("status") == "requires_owner")
        row = probe(ref)
        require(row == listed[ref] and row["handoff"]["status"] == "requires_owner")
        items.extend(pr_origin.handoff(row, actors)["order"]["items"])
    latest = receipts([listed[ref] for ref in refs])
    require(data["patrol"] and signal() == data["patrol"] and
            all(latest.get(ref) == data["results"].get(ref) for ref in refs))
    key = "pr-patrol/" + follow.digest([[p["ref"], p["evidence"]] for p in items] + [retry])
    for ref in refs:
        data["pending"][ref] = {"key": key, "row": listed[ref]}
    data["partial"] = True
    data["queues"] = None
    save(path, data)
    raw = subprocess.check_output(["t3", "workflow", "start", "paios-pr-order", "--key", key,
                                   "--input", json.dumps({"items": items}), "--json"],
                                  timeout=35, stderr=subprocess.DEVNULL)
    run = json.loads(raw)["run"]
    require(run["workflow"] == "paios-pr-order" and pr_receipts.RUN.fullmatch(run["runId"]))
    for ref in refs:
        data["pending"][ref]["id"] = run["runId"]
    save(path, data)
    return run["runId"]


def run(tick=False, refs=None, actors=None, retry=None):
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = ROOT / "current.json"
    with (ROOT / "lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if tick:
                return None
            raise
        data = read(path, dict(version=1, rows=[], results={}, pending={}, patrol=None))
        require(data["version"] == 1 and isinstance(data["rows"], list)
                and isinstance(data["results"], dict) and isinstance(data["pending"], dict))
        patrol = signal()
        if tick and patrol and (patrol != data["patrol"] or data.get("incomplete_inventory")):
            # 失败不记完成水位。避免网络波动时每分钟对同一轮发起全量查询。
            attempt = ROOT / "attempt.json"
            last = read(attempt, {})
            if last.get("patrol") == patrol and time.time() - last["at"] < 300:
                return None
            save(attempt, dict(patrol=patrol, at=time.time()))
        data = refresh(path, data, patrol)
        if refs:
            require(not tick and patrol)
            return dict(order=submit(path, data, refs, actors, retry))
        return dict(data, current=bool(patrol))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--tick", action="store_true", help="仅由正式工作台定时核查，不发起委托")
    mode.add_argument("--order", nargs="+", help="明确提请的完整仓库#编号，最多 3 个。须本人在 Mac 核准")
    parser.add_argument("--actors", nargs=2, metavar=("执行", "复测"))
    parser.add_argument("--retry", help="本人要求重开时指明同一项未认领的预检或未获核准运行号")
    args = parser.parse_args()
    if bool(args.actors) != bool(args.order) or (args.retry and not args.order):
        parser.error("--order 和 --actors 须同时指定，--retry 仅用于单项具名委托")
    try:
        answer = run(args.tick, args.order, args.actors, args.retry)
        if not args.tick:
            print(json.dumps(answer, ensure_ascii=False))
        if answer and (answer.get("partial") or (not args.tick and answer.get("current") is False)):
            return 2
    except Exception as exc:
        print(json.dumps({"state": "unknown", "reason": type(exc).__name__}), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
