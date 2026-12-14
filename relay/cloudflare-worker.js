/**
 * Auto Minder Free Relay (Cloudflare Worker)
 *
 * Responsibilities:
 * 1. GET /pixel?id=...&sig=...  -> Embedded 1x1 image in PushPlus HTML message.
 *    Automatically marks the reminder as `chest_ready` in GitHub data/state.json when opened.
 * 2. GET /ack?id=...&sig=...    -> Explicit button in PushPlus HTML message.
 *    Marks the reminder as `chest_ready` and renders a mobile confirmation page.
 * 3. GET /api/state & PUT /api/state (Header: X-Relay-Key: <ACK_SECRET>)
 *    Optional fast proxy for the WeChat Mini Program so the phone does not need direct api.github.com access.
 *
 * Required Environment Secrets in Cloudflare Worker:
 *   GITHUB_OWNER   e.g. "kearcer"
 *   GITHUB_REPO    e.g. "auto_minder"
 *   GITHUB_BRANCH  e.g. "main" (optional, defaults to "main")
 *   GITHUB_TOKEN   Fine-grained PAT with Contents: Read & Write on auto_minder
 *   ACK_SECRET     Shared secret string (must match GitHub Secret ACK_SECRET)
 */

const PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function nowBeijingIso() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}` +
    `T${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}+08:00`
  );
}

function base64ToBytes(b64) {
  const clean = b64.replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function encodeUtf8Base64(str) {
  return bytesToBase64(new TextEncoder().encode(str));
}

function decodeUtf8Base64(b64) {
  return new TextDecoder().decode(base64ToBytes(b64));
}

async function computeHmacHex24(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  const hex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return hex.slice(0, 24);
}

function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function githubApiUrl(env) {
  const owner = env.GITHUB_OWNER;
  const repo = env.GITHUB_REPO;
  const branch = env.GITHUB_BRANCH || 'main';
  return {
    base: `https://api.github.com/repos/${owner}/${repo}/contents/data/state.json`,
    branch,
  };
}

function githubHeaders(env) {
  return {
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'auto-minder-relay/1.0',
  };
}

async function fetchGithubState(env) {
  const { base, branch } = githubApiUrl(env);
  const res = await fetch(`${base}?ref=${encodeURIComponent(branch)}`, {
    headers: githubHeaders(env),
  });
  if (!res.ok) {
    throw new Error(`GitHub GET failed: ${res.status} ${await res.text()}`);
  }
  const payload = await res.json();
  const state = JSON.parse(decodeUtf8Base64(payload.content));
  return { state, sha: payload.sha };
}

async function putGithubState(env, state, sha, message) {
  const { base, branch } = githubApiUrl(env);
  const content = encodeUtf8Base64(JSON.stringify(state, null, 2) + '\n');
  const res = await fetch(base, {
    method: 'PUT',
    headers: githubHeaders(env),
    body: JSON.stringify({ message, content, sha, branch }),
  });
  return res;
}

async function unlockReminderChest(env, reminderId, sig) {
  if (!reminderId || !sig || !env.ACK_SECRET) {
    return { ok: false, status: 400, reason: '缺少必要参数或服务端未配置 ACK_SECRET' };
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const { state, sha } = await fetchGithubState(env);
    const reminders = Array.isArray(state.reminders) ? state.reminders : [];
    const target = reminders.find((r) => String(r.id) === String(reminderId));
    if (!target) {
      return { ok: false, status: 404, reason: '未找到对应的待办记录' };
    }

    const expected = await computeHmacHex24(env.ACK_SECRET, `${reminderId}:${target.ackToken || ''}`);
    if (!timingSafeEqual(expected, sig)) {
      return { ok: false, status: 403, reason: '签名校验失败' };
    }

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

    const putRes = await putGithubState(
      env,
      state,
      sha,
      `chore: unlock chest for ${reminderId} [skip ci]`
    );
    if (putRes.ok) {
      return { ok: true, unlocked: true, title: target.title };
    }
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

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Relay-Key',
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (url.pathname === '/health') {
      return Response.json({ ok: true, service: 'auto-minder-relay' }, { headers: corsHeaders() });
    }

    if (url.pathname === '/pixel') {
      const id = url.searchParams.get('id') || '';
      const sig = url.searchParams.get('sig') || '';
      if (id && sig) {
        ctx.waitUntil(unlockReminderChest(env, id, sig).catch(() => {}));
      }
      return new Response(base64ToBytes(PIXEL_PNG_BASE64), {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
          Pragma: 'no-cache',
        },
      });
    }

    if (url.pathname === '/ack') {
      const id = url.searchParams.get('id') || '';
      const sig = url.searchParams.get('sig') || '';
      let result;
      try {
        result = await unlockReminderChest(env, id, sig);
      } catch (err) {
        result = { ok: false, status: 500, reason: err.message };
      }
      return new Response(renderAckHtml(result), {
        status: result.ok ? 200 : result.status || 500,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    if (url.pathname === '/api/state') {
      const key = request.headers.get('X-Relay-Key') || '';
      if (!env.ACK_SECRET || !timingSafeEqual(key, env.ACK_SECRET)) {
        return Response.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
      }
      try {
        if (request.method === 'GET') {
          const data = await fetchGithubState(env);
          return Response.json(data, { headers: corsHeaders() });
        }
        if (request.method === 'PUT') {
          const body = await request.json();
          const res = await putGithubState(
            env,
            body.state,
            body.sha,
            body.message || 'chore: sync state from miniprogram [skip ci]'
          );
          if (!res.ok) {
            return Response.json(
              { error: await res.text() },
              { status: res.status, headers: corsHeaders() }
            );
          }
          const updated = await res.json();
          return Response.json(
            { ok: true, sha: updated.content && updated.content.sha },
            { headers: corsHeaders() }
          );
        }
      } catch (err) {
        return Response.json({ error: err.message }, { status: 500, headers: corsHeaders() });
      }
    }

    return new Response('Auto Minder Relay', { status: 200 });
  },
};
