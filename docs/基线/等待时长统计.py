import json,glob,os,re,sys,collections,statistics
from datetime import datetime,timezone,timedelta
TZ=timezone(timedelta(hours=8)); START=datetime(2026,11,2,tzinfo=TZ)
root=os.path.expanduser("~/.claude/projects")
MERGE=re.compile(r"^(合并|merge|合并并安装|合并并发布|ci ?过了就合并|装|提交|发布|合并并上线|安装)$",re.I)
STARTW=re.compile(r"^(开工|开始|按计划开工|按推荐开工|按计划做|按推荐做|继续|开始交接|你自己启动|改)$")
RECO=re.compile(r"^(都按推荐|按推荐|选甲|选乙|验收|授权续审|好了|已重新加载)$")
def cat(t):
    if MERGE.match(t): return "合并发布类"
    if STARTW.match(t): return "开工继续类"
    if RECO.match(t): return "按推荐与确认类"
    return None
def ts(s):
    try: return datetime.fromisoformat(s.replace("Z","+00:00")).astimezone(TZ)
    except Exception: return None
def text_of(m):
    c=m.get("content")
    if isinstance(c,str): return c
    if isinstance(c,list):
        if any(isinstance(x,dict) and x.get("type")=="tool_result" for x in c): return None
        return "".join(x.get("text","") for x in c if isinstance(x,dict) and x.get("type")=="text")
    return None
rows=[]; ev=[]
for f in glob.glob(root+"/**/*.jsonl",recursive=True):
    try:
        if datetime.fromtimestamp(os.path.getmtime(f),TZ)<START: continue
    except OSError: continue
    last_a=None
    with open(f,errors="ignore") as fh:
        for i,line in enumerate(fh,1):
            if '"type"' not in line: continue
            try: e=json.loads(line)
            except Exception: continue
            if e.get("isSidechain"): continue
            t=e.get("type"); when=ts(e.get("timestamp",""))
            if t=="assistant" and when: last_a=when; continue
            if t!="user" or e.get("isMeta") or not when or when<START: continue
            tx=text_of(e.get("message",{}))
            if not tx: continue
            tx=tx.strip()
            if tx.startswith("<") or len(tx)>20: continue
            c=cat(tx)
            if c and last_a:
                w=(when-last_a).total_seconds()/60
                if w>=0: rows.append((c,tx,last_a,when,w,f,i))
print("命中",len(rows))
by=collections.defaultdict(list)
for r in rows: by[r[0]].append(r)
for c,rs in by.items():
    ws=sorted(x[4] for x in rs)
    night=[x for x in rs if (x[2].hour>=23 or x[2].hour<7)]
    long=[x for x in rs if x[4]>=180]
    print(f"{c}: {len(rs)} 次｜等待中位 {statistics.median(ws):.0f} 分｜九成位 {ws[int(len(ws)*0.9)]:.0f} 分｜合计等待 {sum(ws)/60:.0f} 小时｜AI 在 23–7 点发问的 {len(night)} 次（这些合计等 {sum(x[4] for x in night)/60:.0f} 小时）｜等了 3 小时以上的 {len(long)} 次")
print("== 分周趋势（每类次数）")
wk=collections.defaultdict(collections.Counter)
for r in rows:
    k=(r[3].date()-START.date()).days//7
    wk[k][r[0]]+=1
for k in sorted(wk):
    d0=START.date()+timedelta(days=7*k)
    print(d0, dict(wk[k]))
print("== 合并发布类：按日")
dd=collections.Counter(r[3].date().isoformat() for r in rows if r[0]=="合并发布类")
print(" ".join(f"{k[5:]}:{v}" for k,v in sorted(dd.items())))
json.dump([(r[0],r[1],r[2].isoformat(),r[3].isoformat(),round(r[4],1),r[5],r[6]) for r in rows],open(os.path.join(os.path.dirname(__file__),"waits.json"),"w"),ensure_ascii=False)
