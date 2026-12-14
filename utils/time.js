function pad2(n) {
  return String(n).padStart(2, '0');
}

function getBeijingDate(nowMs) {
  const ms = typeof nowMs === 'number' ? nowMs : Date.now();
  return new Date(ms + 8 * 3600 * 1000);
}

function formatDateYMD(nowMs) {
  const d = getBeijingDate(nowMs);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function formatTomorrowYMD(nowMs) {
  const ms = typeof nowMs === 'number' ? nowMs : Date.now();
  return formatDateYMD(ms + 24 * 3600 * 1000);
}

function formatIsoBeijing(nowMs) {
  const d = getBeijingDate(nowMs);
  return (
    `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}` +
    `T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}+08:00`
  );
}

function formatReadableTime(isoStr) {
  if (!isoStr) return '';
  const str = String(isoStr);
  const m = str.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  if (m) return `${m[1]} ${m[2]}`;
  return str.slice(0, 16).replace('T', ' ');
}

function parseBeijingTimestamp(dateStr, timeStr) {
  const mDate = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!mDate) return 0;
  const t = String(timeStr || '08:00');
  const mTime = t.match(/^(\d{2}):(\d{2})/);
  const hh = mTime ? Number(mTime[1]) : 8;
  const mm = mTime ? Number(mTime[2]) : 0;
  return Date.UTC(Number(mDate[1]), Number(mDate[2]) - 1, Number(mDate[3]), hh - 8, mm, 0);
}

function describeScheduleHint(dateStr, timeStr, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const target = parseBeijingTimestamp(dateStr, timeStr);
  if (!target) return '';
  const diffMs = target - now;
  if (diffMs <= 0) return '已到计划时间，等待云端定时推送';
  const mins = Math.ceil(diffMs / 60000);
  if (mins < 60) return `约 ${mins} 分钟后可推送`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `约 ${hours} 小时后可推送`;
  const days = Math.ceil(diffMs / (24 * 3600 * 1000));
  return `${days} 天后推送`;
}

module.exports = {
  formatDateYMD,
  formatTomorrowYMD,
  formatIsoBeijing,
  formatReadableTime,
  parseBeijingTimestamp,
  describeScheduleHint,
};
