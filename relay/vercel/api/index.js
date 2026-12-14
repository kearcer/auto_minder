/**
 * Auto Minder Free Relay (Vercel Serverless Function)
 * Deploy the `relay/vercel` folder to Vercel (free Hobby tier) and set env vars:
 *   GITHUB_OWNER   = kearcer
 *   GITHUB_REPO    = auto_minder
 *   GITHUB_BRANCH  = main
 *   GITHUB_TOKEN   = <Fine-grained PAT with Contents Read/Write on auto_minder>
 *   ACK_SECRET     = <Same secret as GitHub Actions secret ACK_SECRET>
 */

const crypto = require('crypto');

const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

function nowBeijingIso() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}` +
    `T${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}+08:00`
  );
}

function computeHmacHex24(secret, message) {
  return crypto.createHmac('sha256', secret).update(message, 'utf8').digest('hex').slice(0, 24);
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function ghHeaders() {
  return {
    Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'auto-minder-vercel-relay/1.0',
  };
}

function ghUrl() {
  const owner = process.env.GITHUB_OWNER;
  const repo = process.env.GITHUB_REPO;
  const branch = process.env.GITHUB_BRANCH || 'main';
  return {
    base: `https://api.github.com/repos/${owner}/${repo}/contents/data/state.json`,
    branch,
  };
}

async function fetchGithubState() {
  const { base, branch } = ghUrl();
  const res = await fetch(`${base}?ref=${encodeURIComponent(branch)}`, { headers: ghHeaders() });
  if (!res.ok) throw new Error(`GitHub GET failed: ${res.status} ${await res.text()}`);
  const payload = await res.json();
  const state = JSON.parse(Buffer.from(payload.content, 'base64').toString('utf8'));
  return { state, sha: payload.sha };
}

async function putGithubState(state, sha, message) {
  const { base, branch } = ghUrl();
  const content = Buffer.from(JSON.stringify(state, null, 2) + '\n', 'utf8').toString('base64');
  return fetch(base, {
    method: 'PUT',
    headers: ghHeaders(),
    body: JSON.stringify({ message, content, sha, branch }),
  });
}

async function unlockReminderChest(reminderId, sig) {
  const secret = process.env.ACK_SECRET || '';
  if (!reminderId || !sig || !secret) {
    return { ok: false, status: 400, reason: '缺少必要参数或服务端未配置 ACK_SECRET' };
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const { state, sha } = await fetchGithubState();
    const target = (state.reminders || []).find((r) => String(r.id) === String(reminderId));
    if (!target) return { ok: false, status: 404, reason: '未找到对应的待办记录' };

    const expected = computeHmacHex24(secret, `${reminderId}:${target.ackToken || ''}`);
    if (!safeEqual(expected, sig)) return { ok: false, status: 403, reason: '签名校验失败' };

    if (target.status === 'opened') {
      return { ok: true, alreadyOpened: true, title: target.title, rewardCoins: target.rewardCoins };
    }
    if (target.status === 'chest_ready') {
      return { ok: true, alreadyReady: true, title: target.title };
    }

    const nowIso = nowBeijingIso();
    target.status = 'chest_ready';
    target.openedAt = nowIso;
    if (!target.pushedAt) target.pushedAt = nowIso;
    state.updatedAt = nowIso;

    const putRes = await putGithubState(state, sha, `chore: unlock chest for ${reminderId} [skip ci]`);
    if (putRes.ok) return { ok: true, unlocked: true, title: target.title };
    if (putRes.status !== 409) {
      throw new Error(`GitHub PUT failed: ${putRes.status} ${await putRes.text()}`);
    }
  }
  return { ok: false, status: 409, reason: '云端写入冲突，请稍后重试' };
}

function renderAckHtml(result) {
  const success = result.ok;
  const title = escapeHtml(result.title || '待办提醒');
  let heading = '🎁 宝箱已解锁！';
  let desc = '请返回微信小程序「Auto Minder」，这条待办已经变成闪亮的宝箱，点开可随机领取 30~100 金币并累计！';

  if (!success) {
    heading = '⚠️ 解锁失败';
    desc = escapeHtml(result.reason || '请稍后重试');
  } else if (result.alreadyOpened) {
    heading = '✨ 宝箱已开启过';
    desc = `这条提醒的宝箱此前已开启，获得了 +${escapeHtml(result.rewardCoins || 0)} 金币。`;
  }

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Auto Minder 宝箱状态</title>
<style>
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
         background:linear-gradient(160deg,#fffbeb,#fef3c7 55%,#ffedd5);
         font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif; padding:24px; box-sizing:border-box; }
  .card { width:100%; max-width:420px; background:#fff; border-radius:24px; padding:32px 24px;
          text-align:center; box-shadow:0 20px 50px rgba(180,83,9,.14); }
  .icon { font-size:64px; line-height:1; margin-bottom:12px; }
  h1 { margin:0 0 10px; font-size:24px; color:#101828; }
  .todo { display:inline-block; margin:6px 0 14px; padding:6px 14px; border-radius:999px;
          background:#fff7ed; color:#c2410c; font-weight:700; font-size:14px; }
  p { margin:0; font-size:15px; color:#475467; line-height:1.7; }
</style>
</head>
<body>
  <div class="card">
    <div class="icon">${success ? '🎁' : '🔒'}</div>
    <h1>${heading}</h1>
    ${success ? `<div class="todo">${title}</div>` : ''}
    <p>${desc}</p>
  </div>
</body>
</html>`;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Relay-Key');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (pathname === '/health') {
    res.status(200).json({ ok: true, service: 'auto-minder-vercel-relay' });
    return;
  }

  if (pathname === '/pixel') {
    const id = url.searchParams.get('id') || '';
    const sig = url.searchParams.get('sig') || '';
    if (id && sig) {
      try {
        await unlockReminderChest(id, sig);
      } catch (_) {}
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.status(200).send(PIXEL_PNG);
    return;
  }

  if (pathname === '/ack') {
    const id = url.searchParams.get('id') || '';
    const sig = url.searchParams.get('sig') || '';
    let result;
    try {
      result = await unlockReminderChest(id, sig);
    } catch (err) {
      result = { ok: false, status: 500, reason: err.message };
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.status(result.ok ? 200 : result.status || 500).send(renderAckHtml(result));
    return;
  }

  if (pathname === '/api/state') {
    const key = req.headers['x-relay-key'] || '';
    const secret = process.env.ACK_SECRET || '';
    if (!secret || !safeEqual(String(key), secret)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    try {
      if (req.method === 'GET') {
        const data = await fetchGithubState();
        res.status(200).json(data);
        return;
      }
      if (req.method === 'PUT') {
        const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
        const putRes = await putGithubState(
          body.state,
          body.sha,
          body.message || 'chore: sync state from miniprogram [skip ci]'
        );
        if (!putRes.ok) {
          res.status(putRes.status).json({ error: await putRes.text() });
          return;
        }
        const updated = await putRes.json();
        res.status(200).json({ ok: true, sha: updated.content && updated.content.sha });
        return;
      }
    } catch (err) {
      res.status(500).json({ error: err.message });
      return;
    }
  }

  res.status(200).send('Auto Minder Vercel Relay');
};
