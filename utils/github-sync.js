const { encodeBase64, decodeBase64 } = require('./base64');
const { mergeStates, normalizeState } = require('./chest');
const storage = require('./storage');

const STATE_PATH = 'data/state.json';

function wxRequest(options) {
  return new Promise((resolve, reject) => {
    wx.request({
      timeout: 15000,
      ...options,
      success(res) {
        resolve(res);
      },
      fail(err) {
        reject(new Error((err && err.errMsg) || '网络请求失败'));
      },
    });
  });
}

async function fetchRemoteState(cfg) {
  if (cfg.mode === 'relay') {
    const res = await wxRequest({
      url: `${cfg.relayUrl}/api/state`,
      method: 'GET',
      header: {
        'X-Relay-Key': cfg.relayKey,
      },
    });
    if (res.statusCode !== 200) {
      throw new Error(`中继读取失败 (${res.statusCode}): ${JSON.stringify(res.data || '')}`);
    }
    return {
      state: normalizeState(res.data.state),
      sha: res.data.sha || '',
    };
  }

  const url =
    `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}` +
    `/contents/${STATE_PATH}?ref=${encodeURIComponent(cfg.branch || 'main')}`;
  const res = await wxRequest({
    url,
    method: 'GET',
    header: {
      Authorization: `Bearer ${cfg.githubToken}`,
      Accept: 'application/vnd.github+json',
    },
  });

  if (res.statusCode === 404) {
    return { state: normalizeState(null), sha: '' };
  }
  if (res.statusCode !== 200) {
    const msg = (res.data && res.data.message) || `HTTP ${res.statusCode}`;
    throw new Error(`GitHub 读取失败: ${msg}`);
  }

  const decoded = decodeBase64(res.data.content || '');
  const parsed = JSON.parse(decoded);
  return {
    state: normalizeState(parsed),
    sha: res.data.sha || '',
  };
}

async function pushRemoteState(cfg, state, sha, commitMessage) {
  const message = commitMessage || 'chore: sync reminders from miniprogram [skip ci]';

  if (cfg.mode === 'relay') {
    const res = await wxRequest({
      url: `${cfg.relayUrl}/api/state`,
      method: 'PUT',
      header: {
        'Content-Type': 'application/json',
        'X-Relay-Key': cfg.relayKey,
      },
      data: { state, sha, message },
    });
    if (res.statusCode === 409) {
      return { conflict: true };
    }
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`中继写入失败 (${res.statusCode}): ${JSON.stringify(res.data || '')}`);
    }
    return { ok: true, sha: res.data && res.data.sha };
  }

  const url =
    `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}` +
    `/contents/${STATE_PATH}`;
  const body = {
    message,
    content: encodeBase64(JSON.stringify(state, null, 2) + '\n'),
    branch: cfg.branch || 'main',
  };
  if (sha) body.sha = sha;

  const res = await wxRequest({
    url,
    method: 'PUT',
    header: {
      Authorization: `Bearer ${cfg.githubToken}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    data: body,
  });

  if (res.statusCode === 409) {
    return { conflict: true };
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    const msg = (res.data && res.data.message) || `HTTP ${res.statusCode}`;
    throw new Error(`GitHub 写入失败: ${msg}`);
  }
  return { ok: true, sha: res.data && res.data.content && res.data.content.sha };
}

async function pullAndMerge() {
  const cfg = storage.getConfig();
  if (!storage.isCloudConfigured(cfg)) {
    return { skipped: true, state: storage.getState() };
  }
  const { state: remoteState } = await fetchRemoteState(cfg);
  const localState = storage.getState();
  const merged = mergeStates(localState, remoteState);
  storage.saveState(merged);
  return { skipped: false, state: merged };
}

async function syncStateToCloud(commitMessage) {
  const cfg = storage.getConfig();
  if (!storage.isCloudConfigured(cfg)) {
    return { skipped: true, state: storage.getState() };
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const { state: remoteState, sha } = await fetchRemoteState(cfg);
    const localState = storage.getState();
    const merged = mergeStates(localState, remoteState);
    const putResult = await pushRemoteState(cfg, merged, sha, commitMessage);
    if (putResult.ok) {
      storage.saveState(merged);
      return { skipped: false, state: merged };
    }
    if (!putResult.conflict) {
      throw new Error('云端同步失败');
    }
  }
  throw new Error('云端文件存在并发写入冲突，请稍后重试');
}

async function testConnection(customCfg) {
  const cfg = customCfg || storage.getConfig();
  if (!storage.isCloudConfigured(cfg)) {
    throw new Error('请先填写完整的云端连接配置');
  }
  const { state } = await fetchRemoteState(cfg);
  return {
    ok: true,
    reminderCount: (state.reminders || []).length,
    coins: state.coins || 0,
  };
}

module.exports = {
  fetchRemoteState,
  pushRemoteState,
  pullAndMerge,
  syncStateToCloud,
  testConnection,
};
