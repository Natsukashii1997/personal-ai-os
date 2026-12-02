// 前端统一的北京时间格式化函数（全局坑 G-02：禁止直接截取 ISO 字符串）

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

export function formatBeijingDateTime(input) {
  const p = getBeijingParts(input);
  return p ? `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}` : '—';
}

export function formatBeijingMonthDayTime(input) {
  const p = getBeijingParts(input);
  return p ? `${p.month}-${p.day} ${p.hour}:${p.minute}` : '—';
}

export function formatBeijingTime(input) {
  const p = getBeijingParts(input);
  return p ? `${p.hour}:${p.minute}` : '—';
}

export function formatBeijingTimeSeconds(input) {
  const p = getBeijingParts(input);
  return p ? `${p.hour}:${p.minute}:${p.second}` : '—';
}

export function isoToBeijingDatetimeLocal(input) {
  const p = getBeijingParts(input);
  return p ? `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}` : '';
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
