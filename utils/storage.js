const {
  createEmptyState,
  normalizeState,
  generateReminderId,
  generateAckToken,
  openChestOnState,
  sortReminders,
} = require('./chest');
const { buyCardPackOnState, resolveCatalog } = require('./cards');
const { formatIsoBeijing } = require('./time');

const STATE_KEY = 'auto_minder_state_v1';
const CONFIG_KEY = 'auto_minder_config_v1';
const REMOTE_CARDS_KEY = 'auto_minder_remote_cards_v1';

const DEFAULT_CONFIG = {
  mode: 'github', // 'github' | 'relay'
  owner: 'kearcer',
  repo: 'auto_minder',
  branch: 'main',
  githubToken: '',
  relayUrl: '',
  relayKey: '',
  defaultTime: '08:00',
  requireUnlockCode: false,
  cardImageBaseUrl: '',
};

function ensureInitialized() {
  const existing = wx.getStorageSync(STATE_KEY);
  if (!existing || typeof existing !== 'object') {
    wx.setStorageSync(STATE_KEY, createEmptyState());
  }
  const cfg = wx.getStorageSync(CONFIG_KEY);
  if (!cfg || typeof cfg !== 'object') {
    wx.setStorageSync(CONFIG_KEY, { ...DEFAULT_CONFIG });
  }
}

function getState() {
  const raw = wx.getStorageSync(STATE_KEY);
  const state = normalizeState(raw);
  state.reminders = sortReminders(state.reminders);
  return state;
}

function saveState(state) {
  const normalized = normalizeState(state);
  normalized.reminders = sortReminders(normalized.reminders);
  wx.setStorageSync(STATE_KEY, normalized);
  return normalized;
}

function getConfig() {
  const raw = wx.getStorageSync(CONFIG_KEY);
  return {
    ...DEFAULT_CONFIG,
    ...(raw && typeof raw === 'object' ? raw : {}),
  };
}

function saveConfig(partial) {
  const next = {
    ...getConfig(),
    ...(partial || {}),
  };
  next.owner = String(next.owner || '').trim();
  next.repo = String(next.repo || '').trim();
  next.branch = String(next.branch || 'main').trim() || 'main';
  next.githubToken = String(next.githubToken || '').trim();
  next.relayUrl = String(next.relayUrl || '').trim().replace(/\/+$/, '');
  next.relayKey = String(next.relayKey || '').trim();
  next.defaultTime = String(next.defaultTime || '08:00').trim() || '08:00';
  next.requireUnlockCode = Boolean(next.requireUnlockCode);
  next.cardImageBaseUrl = String(next.cardImageBaseUrl || '').trim().replace(/\/+$/, '');
  wx.setStorageSync(CONFIG_KEY, next);
  return next;
}

function getRemoteCardManifest() {
  const raw = wx.getStorageSync(REMOTE_CARDS_KEY);
  return Array.isArray(raw) ? raw : [];
}

function saveRemoteCardManifest(cards) {
  wx.setStorageSync(REMOTE_CARDS_KEY, Array.isArray(cards) ? cards : []);
}

function getActiveCardCatalog() {
  const cfg = getConfig();
  return resolveCatalog(getRemoteCardManifest(), cfg.cardImageBaseUrl);
}

function isCloudConfigured(cfg) {
  const c = cfg || getConfig();
  if (c.mode === 'relay') {
    return Boolean(c.relayUrl && c.relayKey);
  }
  return Boolean(c.owner && c.repo && c.githubToken);
}

function addReminder({ title, note, date, time }) {
  const state = getState();
  const nowIso = formatIsoBeijing();
  const reminder = {
    id: generateReminderId(),
    title: String(title || '').trim(),
    note: String(note || '').trim(),
    date: String(date || '').trim(),
    time: String(time || '08:00').trim() || '08:00',
    status: 'pending',
    ackToken: generateAckToken(),
    createdAt: nowIso,
    pushedAt: null,
    openedAt: null,
    chestOpenedAt: null,
    rewardCoins: null,
    pushMessageId: null,
    ackViaRelay: false,
  };
  state.reminders.unshift(reminder);
  state.updatedAt = nowIso;
  return { reminder, state: saveState(state) };
}

function deleteReminder(reminderId) {
  const state = getState();
  state.reminders = state.reminders.filter((item) => item.id !== reminderId);
  if (!state.deletedIds.includes(reminderId)) {
    state.deletedIds.push(reminderId);
  }
  state.updatedAt = formatIsoBeijing();
  return saveState(state);
}

function markReminderStatus(reminderId, status) {
  const state = getState();
  const target = state.reminders.find((item) => item.id === reminderId);
  if (!target) return { ok: false, state };
  const nowIso = formatIsoBeijing();
  target.status = status;
  if (status === 'pushed' && !target.pushedAt) target.pushedAt = nowIso;
  if (status === 'chest_ready') {
    if (!target.pushedAt) target.pushedAt = nowIso;
    target.openedAt = nowIso;
  }
  state.updatedAt = nowIso;
  return { ok: true, reminder: target, state: saveState(state) };
}

function openReminderChest(reminderId) {
  const state = getState();
  const result = openChestOnState(state, reminderId);
  if (result.ok) {
    result.state = saveState(result.state);
  }
  return result;
}

function buyCardPack() {
  const state = getState();
  const catalog = getActiveCardCatalog();
  const result = buyCardPackOnState(state, catalog);
  if (result.ok) {
    result.state = saveState(result.state);
  }
  return result;
}

module.exports = {
  DEFAULT_CONFIG,
  ensureInitialized,
  getState,
  saveState,
  getConfig,
  saveConfig,
  getRemoteCardManifest,
  saveRemoteCardManifest,
  getActiveCardCatalog,
  isCloudConfigured,
  addReminder,
  deleteReminder,
  markReminderStatus,
  openReminderChest,
  buyCardPack,
};
