// 与 C1 共用一次快照。逐次选择、实际派出、夜班收尾、目标结算是不同的证据。
import { diagnosis } from './diagnosis.mjs';
import { attemptsOf, follows, serialSteps } from './recovery-attempts.mjs';
import { originalRequest } from './goal-evidence.mjs';
import { handoffEvidence } from './handoff-evidence.mjs';
import { nightIssue, sum } from '../verify/delivery-cost.mjs';

const ms = Date.parse;
const completed = (s, floor, ceiling) => s?.kind==='step' && s.status==='completed' &&
  floor<=ms(s.startedAt) && ms(s.startedAt)<=ms(s.endedAt) && ms(s.endedAt)<=ceiling;
const inside = (s,time) => ms(s.startedAt)<=ms(time) && ms(time)<=ms(s.endedAt);
const endReason = (why,now,due) => {
  if (why==='到点了' && now>=due) return 'deadline';
  if (now<due && why==='队列做完了') return 'empty';
  if (now<due && /^负责人设置用不了/.test(why)) return 'badRoles';
  if (why==='开关已关' || /^已停班：/.test(why)) return 'halt';
  return null;
};

// 只核对指派的串行路径。停止一次取活与停止整班分开，不拿时间相邻代替父子派出。
export function checkNight(night, children, runs, at) {
  const {version,steps,input} = night, start = ms(night.startedAt), end = night.endedAt ? ms(night.endedAt) : at;
  const byName = new Map(steps.map(s=>[s.name,s]));
  const mode = byName.get('mode'), due = ms(input.until);
  const missing = {state:'unknown',items:[]};
  const picks = steps.filter(s=>s.name.startsWith('apick-'));
  if (!picks.length && ([1,2,3].includes(version) || ([4,5].includes(version) && mode?.result==='backlog'))) return {state:'other',items:[]};
  if (![4,5].includes(version) || mode?.result!=='assigned' || !completed(mode,start,end) ||
      !Number.isFinite(due) || end>at || !picks.length || picks.length>200) return missing;
  const used = new Set(), items = [];
  let prior = mode, state = null, failures = 0;
  for (let i=0;i<picks.length;i++) {
    const pick = byName.get('apick-'+i);
    if (!follows(pick,prior) || !completed(pick,start,end) || !pick.result || state) return missing;
    const {item,why,waitMs} = pick.result;
    // 等额度恢复（#160）：睡醒接着看下一轮，不是收工
    if (item===null && waitMs>0) {
      const nap = byName.get('wait-a-'+i);
      if (nap?.kind!=='sleep' || !follows(nap,pick)) return missing;
      if (!nap.endedAt) { if (night.endedAt || i!==picks.length-1) return missing; state = 'cooldown'; break; }
      if (nap.status!=='completed' || !(ms(nap.startedAt)<=ms(nap.endedAt) && ms(nap.endedAt)<=end)) return missing;
      prior = nap;
      continue;
    }
    if (item===null) {
      state = endReason(why,why==='到点了'?ms(pick.endedAt):ms(pick.startedAt),due);
      if (!state || (failures>=3 && state==='empty')) return missing;
      break;
    }
    if (typeof item?.id!=='string' || !/^q-.+/.test(item.id) || used.has(item.id) || why!=='' || ms(pick.startedAt)>=due || failures>=3) return missing;
    used.add(item.id);
    const gate = byName.get('gate-'+item.id), next = 'item-'+item.id;
    if (!follows(gate,pick) || !completed(gate,start,end) || !inside(gate,gate.result?.at)) return missing;
    const go = gate.result.go, when = ms(gate.result.at);
    const dispatch = byName.get(next+'/start'), wait = byName.get(next), after = byName.get('after-'+item.id);
    if (go===false) {
      if (dispatch || wait || after || !(gate.result.why==='已从今晚队列移除' ||
          ['halt','deadline'].includes(endReason(gate.result.why,when,due)))) return missing;
      prior = gate;
      continue;
    }
    if (go!==true || gate.result.why!=='' || when>due || !follows(dispatch,gate) || !completed(dispatch,start,end)) return missing;
    const matches = children.filter(n=>n.run.parentWait===next || n.run.runId===dispatch.result);
    if (matches.length!==1) return missing;
    const {run} = matches[0], r = runs.get(run.runId), kind = r?.kind;
    if (!r || run.runId!==dispatch.result || run.parentRunId!==night.runId || run.parentWait!==next ||
        run.input.night!==input.date || run.input.id!=='night-'+input.date+'-'+item.id ||
        run.key!==kind+'/'+run.input.id+'/' || !inside(dispatch,run.startedAt) ||
        originalRequest(run,kind,night).task==null || (kind==='task' && run.input.until!==input.until) ||
        wait?.kind!=='wait' || !follows(wait,dispatch) || !(ms(wait.startedAt)<=end)) return missing;
    if (r.inProgress) {
      if (night.endedAt || after || wait.endedAt || wait.result!=null || !['running','waiting'].includes(wait.status) ||
          !['running','waiting'].includes(night.status)) return missing;
      state = r.state==='waiting' ? 'owner' : 'active';
    } else {
      if (!['completed','stopped','failed','cancelled'].includes(run.status) ||
          !(ms(run.startedAt)<=ms(run.endedAt)) || (run.workflow==='paios-task' && run.status==='completed' &&
          !['done','waiting-owner','parked'].includes(run.result?.outcome))) return missing;
      if (nightIssue(run,{...night,endedAt:new Date(end).toISOString()}) ||
          !follows(after,wait) || !completed(after,start,end) || !inside(after,after.result)) return missing;
      prior = after;
      const ok = run.status==='completed' ? kind==='dev' || ['done','waiting-owner'].includes(run.result?.outcome)
        : run.status==='stopped' && String(wait.result?.reason??'').startsWith('等常浩');
      failures = ok ? 0 : failures+1;
    }
    items.push({id:r.id,parked:!r.inProgress && (run.result?.outcome==='parked' ||
      run.status==='stopped' && r.state==='blocked')});
  }
  if (state==null && used.size===200) state='limit';
  if (!state || items.length!==children.length || steps.filter(s=>s.name.startsWith('item-')).length!==2*items.length ||
      steps.filter(s=>s.name.startsWith('gate-')).length!==used.size ||
      steps.filter(s=>s.name.startsWith('after-')).length!==items.filter(x=>!runs.get(x.id).inProgress).length ||
      (night.status==='completed' && (night.result?.items!==used.size || night.result?.date!==input.date))) return missing;
  return {state,items};
}

// A1 已核对命令和本人验证。用相同的交接回放定位取值点，排除拆解、确认、到期和调整截止。
// 两次命令必须落在同一个根运行的不同真实派出上，不能用两个任务各一次拼成一对。
function handovers(d, snapshot, nodes, children) {
  const commands = new Map(snapshot.commands.map(c=>[c.runId,c]));
  const shifts = new Map(snapshot.nights.map(n=>[n.runId,n]));
  const out = [];
  for (const [id,requests] of Map.groupBy(d.requests,x=>x.root)) {
    const root = nodes.get(id), task = root?.run.workflow==='paios-task';
    const kids = children.get(id)??[];
    const data = root && serialSteps(root,d.at) && kids.every(k=>serialSteps(k,d.at)) &&
      handoffEvidence({...root,children:kids,night:shifts.get(root.run.parentRunId)});
    let gave = null;
    const receipts = new Map(requests.filter(q=>q.state==='已生效').map(q=>[commands.get(q.id).input.request,q]));
    const joined = new Map();
    for (const change of data && !data.issue ? data.changes : []) {
      const q = receipts.get(change.request);
      if (!q || change.expired) { gave=null; continue; }
      const info = {action:change.previousUntil?'调整截止':q.action};
      const command = commands.get(q.id);
      const ownerCheck = command.steps.find(s=>s.name==='owner');
      const save = command.steps.find(s=>s.name==='change-mode');
      if (!completed(ownerCheck,ms(root.run.startedAt),ms(change.at)) ||
          !follows(save,ownerCheck) || !completed(save,ms(ownerCheck.endedAt),d.at) || !(ms(save.startedAt)<=ms(change.at))) {
        gave=null; continue;
      }
      joined.set(q.id,info);
      if (change.previousUntil) continue;
      const physical = /^step-\d+$/.test(change.point) || /(?:^|-)impl(?:-q[1-3])?-\d+$/.test(change.point);
      const owner = nodes.get(change.run);
      const point = change.point.slice(owner===root ? 0 : owner.run.input.id.length+1);
      const dispatch = owner.steps.find(s=>s.name===(point.startsWith('step-')?point+'/start':point));
      if (!physical || !dispatch || !(ms(change.at)<=ms(dispatch.startedAt) && ms(dispatch.startedAt)<=d.at)) {
        gave=null; continue;
      }
      info.point = point;
      info.child = owner!==root;
      if (change.host) gave=change;
      else {
        info.paired=!!gave && change.turn>gave.turn && change.point!==gave.point;
        gave=null;
      }
    }
    for (const q of requests) {
      const checked = joined.get(q.id);
      out.push({...q,task,...checked,state:q.state==='已生效' && !checked?'待核对':q.state});
    }
  }
  return out;
}

export function recovery(view,snapshot,at) {
  const d = diagnosis(view,snapshot,at);
  const nodes = new Map(snapshot.nodes.map(n=>[n.run.runId,n]));
  const children = Map.groupBy(snapshot.nodes,n=>n.run.parentRunId);
  const runs = new Map(d.runs.map(r=>[r.id,r]));
  const events = d.runs.flatMap(r=>attemptsOf(nodes.get(r.id),r,at,children.get(r.id)));
  const nights = snapshot.nights.map(n=>({start:ms(n.startedAt),...checkNight(n,children.get(n.runId)??[],runs,at)}));
  const relays = handovers(d,snapshot,nodes,children);
  const grouped = Map.groupBy(d.runs,r=>r.goal);
  const shared = new Set(view.rows.filter(r=>r.bucket==='shared').map(r=>r.id));
  const goals = view.goals.map(g=>{
    const members = grouped.get(g.id)??[];
    return {id:g.id,engineering:g.engineering,paused:g.paused || g.withdrawn || g.missing,cost:g.cost,
      resumed:sum(members.filter(r=>r.from && !shared.has(r.id))),members:members.map(r=>r.id)};
  });
  const resumed = sum(goals.map(g=>({cost:g.resumed})));
  return {...d,events,nights,relays,goals,resumed,unlinked:view.unlinked,shared:view.shared};
}
