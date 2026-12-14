const { formatIsoBeijing, parseBeijingTimestamp } = require('./time');

const MIN_COINS = 30;
const MAX_COINS = 100;

const STATUS_RANK = {
  pending: 0,
  pushed: 1,
  chest_ready: 2,
  opened: 3,
};

function randomHex(length) {
  const chars = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function generateReminderId() {
  return `rem_${Date.now()}_${randomHex(6)}`;
}

function generateAckToken() {
  return randomHex(16);
}

function getUnlockCode(reminder) {
  const token = String((reminder && (reminder.ackToken || reminder.id)) || '0000');
  const cleaned = token.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return (cleaned.slice(0, 4) || '8888').padEnd(4, '8');
}

function rollChestCoins(rng) {
  const rand = typeof rng === 'function' ? rng() : Math.random();
  const clamped = Math.max(0, Math.min(0.9999999, rand));
  return MIN_COINS + Math.floor(clamped * (MAX_COINS - MIN_COINS + 1));
}

function getRewardTier(coins) {
  if (coins >= 95) return { label: '传说暴击！', emoji: '👑', tone: 'legend' };
  if (coins >= 81) return { label: '欧气满满！', emoji: '✨', tone: 'epic' };
  if (coins >= 55) return { label: '手气不错！', emoji: '🌟', tone: 'rare' };
  return { label: '小有收获！', emoji: '🪙', tone: 'normal' };
}

function createEmptyState() {
  return {
    version: 1,
    coins: 0,
    totalChestsOpened: 0,
    updatedAt: formatIsoBeijing(),
    reminders: [],
    coinHistory: [],
    deletedIds: [],
  };
}

function normalizeState(raw) {
  const base = createEmptyState();
  if (!raw || typeof raw !== 'object') return base;
  const reminders = Array.isArray(raw.reminders) ? raw.reminders.filter((r) => r && r.id) : [];
  const coinHistory = Array.isArray(raw.coinHistory) ? raw.coinHistory.filter((h) => h && h.id) : [];
  const deletedIds = Array.isArray(raw.deletedIds) ? Array.from(new Set(raw.deletedIds.map(String))) : [];

  const historySum = coinHistory.reduce((acc, item) => acc + (Number(item.coins) || 0), 0);
  const declaredCoins = Number(raw.coins) || 0;
  const coins = coinHistory.length > 0 ? Math.max(historySum, declaredCoins) : declaredCoins;
  const totalChestsOpened = Math.max(Number(raw.totalChestsOpened) || 0, coinHistory.length);

  return {
    version: 1,
    coins,
    totalChestsOpened,
    updatedAt: raw.updatedAt || base.updatedAt,
    reminders,
    coinHistory,
    deletedIds,
  };
}

function openChestOnState(state, reminderId, rng) {
  const next = normalizeState(JSON.parse(JSON.stringify(state)));
  const target = next.reminders.find((item) => item.id === reminderId);
  if (!target) {
    return { ok: false, reason: '未找到该宝箱', state: next };
  }
  if (target.status !== 'chest_ready') {
    return { ok: false, reason: '该待办尚未解锁为宝箱或已开启', state: next };
  }

  const reward = rollChestCoins(rng);
  const nowIso = formatIsoBeijing();
  target.status = 'opened';
  target.rewardCoins = reward;
  target.chestOpenedAt = nowIso;

  const historyEntry = {
    id: `hist_${target.id}`,
    reminderId: target.id,
    title: target.title || '待办事项',
    coins: reward,
    openedAt: nowIso,
  };
  const exists = next.coinHistory.some((h) => h.reminderId === target.id || h.id === historyEntry.id);
  if (!exists) {
    next.coinHistory.unshift(historyEntry);
  }

  next.coins = next.coinHistory.reduce((sum, h) => sum + (Number(h.coins) || 0), 0);
  next.totalChestsOpened = next.coinHistory.length;
  next.updatedAt = nowIso;

  return {
    ok: true,
    reward,
    tier: getRewardTier(reward),
    reminder: target,
    state: next,
  };
}

function mergeReminder(localItem, remoteItem) {
  if (!localItem) return { ...remoteItem };
  if (!remoteItem) return { ...localItem };

  const localRank = STATUS_RANK[localItem.status] ?? 0;
  const remoteRank = STATUS_RANK[remoteItem.status] ?? 0;
  const winner = localRank >= remoteRank ? localItem : remoteItem;
  const other = winner === localItem ? remoteItem : localItem;

  return {
    ...other,
    ...winner,
    pushedAt: winner.pushedAt || other.pushedAt || null,
    openedAt: winner.openedAt || other.openedAt || null,
    chestOpenedAt: winner.chestOpenedAt || other.chestOpenedAt || null,
    rewardCoins: winner.rewardCoins != null ? winner.rewardCoins : (other.rewardCoins != null ? other.rewardCoins : null),
    pushMessageId: winner.pushMessageId || other.pushMessageId || null,
    ackViaRelay: Boolean(winner.ackViaRelay || other.ackViaRelay),
  };
}

function mergeStates(localRaw, remoteRaw) {
  const local = normalizeState(localRaw);
  const remote = normalizeState(remoteRaw);

  const deletedSet = new Set([...(local.deletedIds || []), ...(remote.deletedIds || [])]);
  const reminderMap = new Map();

  for (const r of remote.reminders) {
    if (!deletedSet.has(r.id)) reminderMap.set(r.id, { ...r });
  }
  for (const l of local.reminders) {
    if (deletedSet.has(l.id)) continue;
    if (reminderMap.has(l.id)) {
      reminderMap.set(l.id, mergeReminder(l, reminderMap.get(l.id)));
    } else {
      reminderMap.set(l.id, { ...l });
    }
  }

  const historyMap = new Map();
  for (const h of [...remote.coinHistory, ...local.coinHistory]) {
    const key = h.reminderId || h.id;
    if (!historyMap.has(key)) historyMap.set(key, { ...h });
  }

  // Ensure every opened reminder has a history entry
  for (const item of reminderMap.values()) {
    if (item.status === 'opened' && item.rewardCoins != null && !historyMap.has(item.id)) {
      historyMap.set(item.id, {
        id: `hist_${item.id}`,
        reminderId: item.id,
        title: item.title || '待办事项',
        coins: Number(item.rewardCoins) || MIN_COINS,
        openedAt: item.chestOpenedAt || formatIsoBeijing(),
      });
    }
  }

  const coinHistory = Array.from(historyMap.values()).sort((a, b) =>
    String(b.openedAt || '').localeCompare(String(a.openedAt || ''))
  );
  const coins = coinHistory.reduce((sum, item) => sum + (Number(item.coins) || 0), 0);

  const reminders = sortReminders(Array.from(reminderMap.values()));

  return {
    version: 1,
    coins,
    totalChestsOpened: coinHistory.length,
    updatedAt: formatIsoBeijing(),
    reminders,
    coinHistory,
    deletedIds: Array.from(deletedSet).slice(-200),
  };
}

function sortReminders(reminders) {
  const priority = {
    chest_ready: 0,
    pushed: 1,
    pending: 2,
    opened: 3,
  };
  return [...reminders].sort((a, b) => {
    const pa = priority[a.status] ?? 9;
    const pb = priority[b.status] ?? 9;
    if (pa !== pb) return pa - pb;
    const ta = parseBeijingTimestamp(a.date, a.time);
    const tb = parseBeijingTimestamp(b.date, b.time);
    if (a.status === 'opened') {
      return String(b.chestOpenedAt || '').localeCompare(String(a.chestOpenedAt || ''));
    }
    return ta - tb;
  });
}

module.exports = {
  MIN_COINS,
  MAX_COINS,
  STATUS_RANK,
  generateReminderId,
  generateAckToken,
  getUnlockCode,
  rollChestCoins,
  getRewardTier,
  createEmptyState,
  normalizeState,
  openChestOnState,
  mergeStates,
  sortReminders,
};
