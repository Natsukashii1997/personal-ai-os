"""只读还原 T3 原任务委托。运行结束、查证完成、候选待测是三件不同的事。"""
import hashlib
import json
import os
import re
import sqlite3
from collections import defaultdict
from contextlib import closing
from datetime import datetime
from pathlib import Path

import pr_origin

ORDER = "paios-pr-order"
CHILD = "paios-pr-followup"
CLAIM = "paios/pr-followup/"
GRANT = "paios/pr-grant/"
FIELDS = ("source", "taskId", "ref", "head", "evidence", "implementer", "reviewer")
LIVE = ("running", "waiting", "queued", "paused")
HEX = re.compile("[a-f0-9]{64}")
RUN = re.compile("[a-f0-9]{32}")
KEY = re.compile("pr-patrol/[a-f0-9]{64}")


def require(ok):
    if not ok:
        raise ValueError("续办回执不完整或不一致")


def ticket(order, items):
    # 与 paios.ts prTicket 的字段次序、紧凑 JSON 一致。
    value = [order, [[p[k] for k in FIELDS] for p in items]]
    return hashlib.sha256(json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


def stamp(text):
    dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
    require(dt.tzinfo)
    return dt.timestamp()


def steps(db, rid):
    found = {}
    for s in db.execute("""SELECT name,kind,status,result_json,started_at,ended_at
            FROM workflow_steps WHERE run_id=?""", (rid,)):
        require(s["name"] not in found)
        found[s["name"]] = s
    return found


def done(trace, name, kind="step"):
    s = trace[name]
    require(s["kind"] == kind and s["status"] == "completed" and stamp(s["started_at"]) <= stamp(s["ended_at"]))
    return json.loads(s["result_json"])


def read(trace, name, row, item):
    result = done(trace, name)
    require(result["code"] == 0)
    data = json.loads(result["out"])
    require(all(data[k] == row[k] for k in ("ref", "head", "base", "action", "evidence", "origin", "reasons", "exceptions")))
    require(HEX.fullmatch(data["remote"]) and data["origin"]["source"] == item["source"])
    return data


def verify_result(value, trace, row, item, run_id, scope):
    require(all(value[k] == item[k] for k in ("ref", "evidence", "reviewer")))
    entry = read(trace, "inspect", row, item)
    remote = entry["remote"]
    require(read(trace, "before-claim", row, item)["remote"] == remote)
    if scope == "audit":
        finding = value["finding"]
        require(value["status"] == "investigated" and finding["head"] == item["head"] and
                done(trace, "audit", "agent") == finding and
                all(finding[k].strip() for k in ("finding", "evidence", "next")) and
                read(trace, "after-audit", row, item)["remote"] == remote)
        require(isinstance(finding["ownerQuestion"], str))
        result = dict(state="investigated")
        if finding["ownerQuestion"].strip():
            result["review_question"] = True
        return result

    require(scope == "local_candidate" and value["status"] == "needs_tests")
    commit = value["commit"]
    require(re.fullmatch("[a-f0-9]{40}", commit) and value["bundle"] == commit + ".bundle" and
            value["runId"] == run_id and value["base"] == row["base"] and
            all(value[k] == item[k] for k in FIELDS) and value["tests"].strip() and value["verification"].strip())
    suffix = "1" if "after-1" in trace else "0"
    before = read(trace, "check-" + suffix, row, item)
    after = read(trace, "after-" + suffix, row, item)
    repair = done(trace, "repair-" + suffix, "agent")
    review = done(trace, "independent-" + suffix, "agent")
    require(repair["commit"] == review["commit"] == commit and repair["passed"] is review["passed"] is True and
            not repair["blocked"].strip() and review["verdict"] == "pass" and review["issues"] == [] and
            repair["tests"] == value["tests"] and review["tests"] == value["verification"])
    proof = value["process"]
    # 与 pr_followup.trees 的 Git 进程回执对应。项目级测试仍待原任务验明。
    record = {k: v for k, v in proof.items() if k != "digest"}
    digest = hashlib.sha256(json.dumps([row["head"], row["base"], record], sort_keys=True).encode()).hexdigest()
    require(before["remote"] == after["remote"] == remote and after["bundle"] == value["bundle"] and
            before["verification"] == after["verification"] == proof and proof["commit"] == commit and
            proof["exit"] == 0 and proof["digest"] == digest and len(proof["log"]) == 2 and
            all(HEX.fullmatch(x) for x in proof["log"]) and proof["command"][:9] == [
                "git", "--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--check",
                item["head"], commit, "--"])
    return dict(state="needs_tests", commit=commit)


def classify(db, order, items, index, child, row, store, duplicate_of=None):
    oid = order["run_id"]
    item = items[index]
    fingerprint = item["evidence"]
    owner = store.get(CLAIM + fingerprint)
    require(order["version"] == 1 and order["parent_run_id"] is None and 1 <= len(items) <= 3)
    require(all(p["implementer"] != p["reviewer"] and {p["implementer"], p["reviewer"]} <=
                {"claude", "codex", "antigravity"} for p in items))
    require(len({p["ref"] for p in items}) == len({p["evidence"] for p in items}) == len(items))
    handoff = pr_origin.handoff(row, (item["implementer"], item["reviewer"]))
    require(handoff["order"]["items"] == [item] and
            row.get("handoff", handoff).get("scope") == handoff["scope"])
    parent = steps(db, oid)
    if order["status"] in LIVE:
        require(not order["ended_at"])
        return dict(state="running")
    require(order["ended_at"])
    if child is None:
        require(not owner and order["status"] == "stopped" and "pr-0/start" not in parent)
        sources = done(parent, "sources")
        if "owner" in parent:
            require(sources is True and done(parent, "prior-" + fingerprint) == "" and done(parent, "owner") == "")
            read(parent, "preview-" + fingerprint, row, item)
            return dict(state="not_approved")
        if sources is False:
            return dict(state="preflight_failed")
        require(sources is True)
        for p in items:
            require(done(parent, "prior-" + p["evidence"]) == "")
            preview = done(parent, "preview-" + p["evidence"])
            if preview["code"] != 0:
                return dict(state="preflight_failed")
        return dict(state="unknown")

    rid = child["run_id"]
    name = "pr-" + str(index)
    key = ticket(oid, items)
    permit = key + "/" + str(index)
    require(order["status"] == "completed" and child["version"] == 1 and child["ended_at"] and
            child["parent_run_id"] == oid and child["parent_wait"] == name and
            child["idempotency_key"] == "pr-followup/" + permit and json.loads(child["input_json"]) == item)
    require(done(parent, "sources") is True and done(parent, "prior-" + fingerprint) == "" and
            done(parent, "owner") == key and done(parent, name + "/start") == rid)
    preview = "preview-" + fingerprint
    read(parent, preview, row, item)
    # 子运行可早于父等待。启动时间要用派出步骤核对（L-09）。
    start = parent[name + "/start"]
    approved = stamp(parent["owner"]["ended_at"])
    require(stamp(parent[preview]["ended_at"]) <= stamp(parent["owner"]["started_at"]) <= approved <=
            stamp(start["started_at"]) <= stamp(child["started_at"]) <= stamp(start["ended_at"]) <=
            stamp(parent[name]["started_at"]) and
            stamp(child["started_at"]) <= stamp(child["ended_at"]) <= stamp(parent[name]["ended_at"]) <=
            stamp(order["ended_at"]))
    wait = done(parent, name, "wait")
    results = json.loads(order["result_json"])
    require(isinstance(results, list) and len(results) == len(items))
    # T3 的 wait 把空的可选字段存为 null，父返回值会省略该字段。
    # 只归一化这个顶层空字段，不忽略停止原因或任何嵌套结果差异。
    optional = "value" if child["status"] == "stopped" else "reason"
    require(isinstance(results[index], dict) and isinstance(wait, dict))
    require({optional: None, **results[index]} == {optional: None, **wait} and
            wait["outcome"] == child["status"] and wait.get("value") == json.loads(child["result_json"] or "null"))
    trace = steps(db, rid)
    require(done(trace, "origin") == permit)
    if duplicate_of:
        require(owner == duplicate_of != rid and child["status"] == "stopped")
        if "claim" not in trace:
            # 另一笔已认领，本单可能在任一次只读检查时已停止。必须能核实失败的检查，
            # 且没有本单授权消费记录或任何后续步骤。不能从缺少 claim 推断已停。
            last = "before-claim" if "before-claim" in trace else "inspect"
            require(GRANT + permit not in store and set(trace) == {"origin", "inspect", last})
            failed = done(trace, last)
            require(type(failed["code"]) is int and failed["code"] != 0 and isinstance(failed["out"], str))
            if last == "before-claim":
                read(trace, "inspect", row, item)
                require(stamp(trace["inspect"]["ended_at"]) <= stamp(trace[last]["started_at"]))
            require(stamp(child["started_at"]) <= stamp(trace["origin"]["started_at"]) and
                    stamp(trace["origin"]["ended_at"]) <= stamp(trace["inspect"]["started_at"]) and
                    stamp(trace[last]["ended_at"]) <= stamp(child["ended_at"]))
            return dict(state="stopped")
        # 两单都通过预检，另一单先认领。原单必须确实在认领时停止，不能借用对方的结果。
        require(set(trace) == {"origin", "inspect", "before-claim", "claim"} and
                read(trace, "inspect", row, item)["remote"] == read(trace, "before-claim", row, item)["remote"])
    if owner or "claim" in trace:
        require(owner == (duplicate_of or rid) == done(trace, "claim") and store.get(GRANT + permit) == rid and
                stamp(child["started_at"]) <= stamp(trace["claim"]["ended_at"]) <= stamp(child["ended_at"]) and
                0 <= stamp(trace["claim"]["ended_at"]) - approved < 12 * 3600)
    if child["status"] == "stopped":
        return dict(state="stopped")
    require(owner == rid and child["status"] == "completed")
    order_names = ["origin", "inspect", "before-claim", "claim"]
    if handoff["scope"] == "audit":
        order_names.extend(("audit", "after-audit"))
    else:
        for suffix in (["0", "1"] if "after-1" in trace else ["0"]):
            if suffix == "1":
                require(read(trace, "before-1", row, item)["remote"] ==
                        read(trace, "inspect", row, item)["remote"])
                order_names.append("before-1")
            order_names.extend(name + "-" + suffix for name in ("repair", "check", "independent", "after"))
    end = stamp(child["started_at"])
    for label in order_names:
        step = trace[label]
        require(end <= stamp(step["started_at"]) <= stamp(step["ended_at"]))
        end = stamp(step["ended_at"])
    require(end <= stamp(child["ended_at"]))
    return verify_result(wait["value"], trace, row, item, rid, handoff["scope"])


def lookup(db, row, orders, children, store, pin=None):
    ref, head, evidence = row["ref"], row.get("head"), row.get("evidence")
    if row["action"] in ("merged", "closed"):
        return dict(state="remote_" + row["action"]) if orders or children else None
    claim = store.get(CLAIM + evidence) if evidence else None
    matching = [(order, batch, i) for order, batch, i in orders if batch[i]["evidence"] == evidence]
    active = [child for child, p in children if p["evidence"] == evidence]
    duplicate_of = None
    if pin:
        # 同证据可有多次预检。先定位原单，不能让后来的重提遮住已知回执。
        require(pin.get("order_id") or pin.get("key"))
        matching = [(o, batch, i) for o, batch, i in matching
                    if (not pin.get("order_id") or pin["order_id"] == o["run_id"])
                    and (not pin.get("key") or pin["key"] == o["idempotency_key"])]
        require(len(matching) == 1)
        oid = matching[0][0]["run_id"]
        related = [c for c in active if c["parent_run_id"] == oid]
        if claim and any(c["run_id"] == claim and c["parent_run_id"] != oid for c in active):
            if related:
                # 只按原单查询时处理重叠。先按常规入口验证唯一认领方的完整终态。
                winner = lookup(db, row, orders, children, store)
                require(winner.get("run_id") == claim and winner["state"] in ("stopped", "investigated", "needs_tests"))
                duplicate_of = claim
            else:
                # 另一笔已认领。原单仅可核对未派出的预检或未核准回执。
                store = dict(store)
                del store[CLAIM + evidence]
            claim = None
        active = related
        if pin.get("run_id"):
            require(any(c["run_id"] == pin["run_id"] for c in active))
    if not matching and not active and not claim:
        # 旧预检没有认领，不影响新证据。同一版本已有人接手时绝不能借新证据冒认旧结果。
        if any(p["head"] == head and (CLAIM + p["evidence"] in store or c["status"] in LIVE or
                                      "claim" in steps(db, c["run_id"])) for c, p in children):
            return dict(state="stale" if evidence else "unknown")
        if any(batch[i]["head"] == head and (CLAIM + batch[i]["evidence"] in store or o["status"] in LIVE)
               for o, batch, i in orders):
            return dict(state="stale" if evidence else "unknown")
        return None

    child = None
    if claim:
        # 多次预检、取消、重复点开都可能留记录。只认唯一真认领的子运行。
        for c in active:
            rid = c["run_id"]
            if rid != claim:
                trace = steps(db, rid)
                require("claim" not in trace or done(trace, "claim") != rid)
                continue
            require(child is None)
            child = c
        require(child)
    elif active:
        require(len(active) == 1)
        child = active[0]

    if child:
        matching = [entry for entry in matching if entry[0]["run_id"] == child["parent_run_id"]]
        require(len(matching) == 1)
    require(matching)
    candidates = []
    for order, batch, i in matching:
        answer = classify(db, order, batch, i, child, row, store, duplicate_of)
        answer["order_id"] = order["run_id"]
        key = order["idempotency_key"]
        if isinstance(key, str) and KEY.fullmatch(key):
            answer["key"] = key
        if child:
            answer["run_id"] = child["run_id"]
        candidates.append(answer)
    if child:
        return candidates[0]
    # 没有认领时取最后一次明确的预检或本人验证。遇到未知或在途记录禁止重提。
    return max(reversed(candidates), key=lambda x: (x["state"] == "unknown", x["state"] == "running"))


def snapshot(rows, path=None, *, pins=None):
    """按本轮现场只返回有历史的 PR。整库读不清则抛错，单项证据不全则 unknown。"""
    if path is None:
        path = Path(os.getenv("T3CODE_HOME") or Path.home() / ".t3") / "userdata/statev2.sqlite"
    orders, children, store, found = defaultdict(list), defaultdict(list), {}, {}
    seen, keys, refs = set(), set(), set()
    with closing(sqlite3.connect(Path(path).absolute().as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        db.execute("SELECT run_id,name,kind,status,result_json,started_at,ended_at FROM workflow_steps LIMIT 0")
        for key, raw in db.execute("""SELECT key,value_json FROM workflow_store
                WHERE key GLOB 'paios/pr-followup/*' OR key GLOB 'paios/pr-grant/*'"""):
            require(isinstance(raw, str))
            rid = json.loads(raw)
            require(key not in store and isinstance(rid, str) and RUN.fullmatch(rid))
            store[key] = rid
        for run in db.execute("""SELECT run_id,workflow,version,input_json,status,started_at,ended_at,result_json,
                parent_run_id,parent_wait,idempotency_key FROM workflow_runs WHERE workflow IN (?,?)
                ORDER BY started_at,rowid""", (ORDER, CHILD)):
            require(isinstance(run["run_id"], str) and RUN.fullmatch(run["run_id"]) and
                    run["run_id"] not in seen and isinstance(run["input_json"], str))
            seen.add(run["run_id"])
            payload = json.loads(run["input_json"])
            require(isinstance(payload, dict))
            key = run["idempotency_key"]
            if run["workflow"] == ORDER and isinstance(key, str) and KEY.fullmatch(key):
                require(key not in keys)
                keys.add(key)
            batch = payload.get("items") if run["workflow"] == ORDER else [payload]
            require(isinstance(batch, list) and batch)
            for i, p in enumerate(batch):
                require(isinstance(p, dict) and all(isinstance(p.get(k), str) and p[k] for k in FIELDS)
                        and HEX.fullmatch(p["evidence"]))
                if run["workflow"] == ORDER:
                    orders[p["ref"]].append((run, batch, i))
                else:
                    children[p["ref"]].append((run, p))
        for row in rows:
            ref = row["ref"]
            require(ref not in refs)
            refs.add(ref)
            try:
                answer = lookup(db, row, orders[ref], children[ref], store, (pins or {}).get(ref))
            except (ValueError, TypeError, KeyError, IndexError, AttributeError, OverflowError):
                answer = dict(state="unknown")
            if answer:
                found[ref] = answer
    return found
