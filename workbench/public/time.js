// 统一的北京时间格式化与时长计算，服务端和页面共用这一份（全局坑 G-02：一律经这里转换，不直接截取 ISO 字符串）

export const BEIJING_TIME_ZONE = 'Asia/Shanghai';

const PARTS_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: BEIJING_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function toValidDate(input) {
  if (input === null || input === undefined || input === '') return null;
  const date = input instanceof Date ? new Date(input.getTime()) : new Date(input);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function getBeijingParts(input) {
  const date = toValidDate(input);
  if (!date) return null;
  const map = {};
  for (const part of PARTS_FORMATTER.formatToParts(date)) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour;
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour,
    minute: map.minute,
    second: map.second,
  };
}

export function formatBeijingDate(input) {
  const p = getBeijingParts(input);
  return p ? `${p.year}-${p.month}-${p.day}` : '—';
}

export function formatBeijingTime(input) {
  const p = getBeijingParts(input);
  return p ? `${p.hour}:${p.minute}` : '—';
}

export function formatBeijingDateTime(input) {
  const p = getBeijingParts(input);
  return p ? `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}` : '—';
}

export function formatBeijingMonthDayTime(input) {
  const p = getBeijingParts(input);
  return p ? `${p.month}-${p.day} ${p.hour}:${p.minute}` : '—';
}

export function formatBeijingIso(input) {
  const p = getBeijingParts(input);
  return p ? `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}+08:00` : null;
}

// 给 <input type="datetime-local"> 用
export function isoToBeijingDatetimeLocal(input) {
  const p = getBeijingParts(input);
  return p ? `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}` : '';
}

// 默认托管时段的开始：当天北京时间 23:00；已经过了 23 点（或在凌晨）就是现在
export function defaultHostFrom(now = new Date()) {
  const p = getBeijingParts(now);
  const hour = Number(p.hour);
  return hour >= 7 && hour < 23 ? `${p.year}-${p.month}-${p.day}T23:00:00+08:00` : formatBeijingIso(now);
}

// 默认夜班结束时间：下一个北京时间 07:00（00:00–06:59 为当日 07:00，07:00 起为次日 07:00）
export function defaultAutoloopUntil(now = new Date()) {
  const p = getBeijingParts(now);
  if (!p) throw new Error('无效的当前时间');
  const hourNum = Number(p.hour);
  const baseUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day));
  const targetUtc = hourNum >= 7 ? baseUtc + 86_400_000 : baseUtc;
  const target = new Date(targetUtc);
  const y = String(target.getUTCFullYear()).padStart(4, '0');
  const m = String(target.getUTCMonth() + 1).padStart(2, '0');
  const d = String(target.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}T07:00:00+08:00`;
}

// 托管没指定做到几点时：开始以后的下一个早上 7 点；离开始不到 4 小时就给 8 小时
export function defaultHostUntil(from = new Date()) {
  const until = defaultAutoloopUntil(from);
  return Date.parse(until) - from.getTime() < 4 * 3_600_000 ? formatBeijingIso(new Date(from.getTime() + 8 * 3_600_000)) : until;
}

// 接收 YYYY-MM-DDTHH:mm（无时区按北京时间）或带时区的 ISO 字符串，统一输出北京时间 ISO（+08:00）
export function normalizeBeijingUntil(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  const localMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (localMatch) {
    const [, y, m, d, hh, mm, ss = '00'] = localMatch;
    const candidate = `${y}-${m}-${d}T${hh}:${mm}:${ss}+08:00`;
    const parsed = toValidDate(candidate);
    if (!parsed) return null;
    const check = getBeijingParts(parsed);
    if (!check || check.year !== y || check.month !== m || check.day !== d || check.hour !== hh || check.minute !== mm) {
      return null;
    }
    return candidate;
  }

  const parsed = toValidDate(trimmed);
  if (!parsed) return null;
  return formatBeijingIso(parsed);
}

export function formatDuration(startedAt, endedAt = null, now = new Date()) {
  const start = toValidDate(startedAt);
  if (!start) return '—';
  const end = endedAt ? toValidDate(endedAt) : toValidDate(now);
  if (!end) return '—';
  const diffSec = Math.max(0, Math.floor((end.getTime() - start.getTime()) / 1000));
  if (diffSec < 60) return `${diffSec} 秒`;
  const totalMin = Math.floor(diffSec / 60);
  if (totalMin < 60) return `${totalMin} 分钟`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins === 0 ? `${hours} 小时` : `${hours} 小时 ${mins} 分`;
}

export function generateTaskId(now = new Date(), randomSuffix = null) {
  const p = getBeijingParts(now);
  if (!p) throw new Error('无效的时间');
  const suffix = randomSuffix ?? Math.random().toString(16).slice(2, 8).padEnd(6, '0');
  const cleanSuffix = String(suffix).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || '000000';
  return `${p.year}${p.month}${p.day}-${p.hour}${p.minute}${p.second}-${cleanSuffix}`;
}
