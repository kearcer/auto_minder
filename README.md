# Auto Minder — 微信小程序定时提醒 · PushPlus 云端推送 · 开宝箱攒金币

原生微信小程序 + GitHub Actions 零服务器定时推送方案：**电脑关机也能按期通过 PushPlus 推送到手机微信**；收到并点开推送消息后，再打开微信小程序，该待办项会变成一个**神秘宝箱**，点开随机获得 **30 ~ 100 金币**并永久累计。

---

## 核心功能

1. **极简新建待办**：选一个日期（默认 `08:00`，也可自选时刻）并写上一件事情，自动同步到本 GitHub 仓库的 `data/state.json`。
2. **电脑关机也能自动推送**：由 GitHub Actions 定时任务每小时巡检到期项，通过 PushPlus (`https://www.pushplus.plus/send`) 发送 HTML 提醒到手机微信（与本地 `PushPlusDailyDigest` 同通道）。
3. **点开消息 → 待办变身宝箱**：
   - 推送消息内置 **隐式已读像素 (`<img src=".../pixel">`)** + **「🎁 确认已查收 · 立即解锁宝箱」按钮**。
   - 手机微信点开推送后，云端自动将该待办状态更新为 `chest_ready`。
   - 重新打开微信小程序，该待办项会直接渲染为**发光宝箱**卡片！
4. **随机 30~100 金币 + 累计宝库**：
   - 点击宝箱触发开箱动效，均匀随机开出 `30 ~ 100` 金币，实时累计到总金币并记录在「金币宝库」收支明细页，同步回云端防丢失。
5. **游戏王 10 连卡包抽卡 & 卡册图鉴（100 金币 / 包，10 张卡）**：
   - 基于 `E:\workplace\duel_links_cards` 导出的中文正版游戏王决斗链接卡面资源：
     - **开箱即用**：已通过 [scripts/export_card_pool.py](scripts/export_card_pool.py) 内置 **120 张精选中文实卡**（含青眼白龙、黑魔导、星尘龙、红莲魔龙、希望皇霍普、纳祭魔、死者苏生、融合、圣防护罩等经典 UR/SR 卡，比例已校正为标准游戏王 `59:86`，整包体积约 1.4 MB，满足微信小程序 2 MB 限制，完全离线可用）。
     - **抽卡规则**：`100 金币` 购买 `1 包（10 张卡）`，前 9 张概率 `UR 6% / SR 16% / R 33% / N 45%`，**第 10 张保底 SR 或 UR（UR 20% / SR 80%）**；支持逐张点击翻卡、一键全翻、点击查看大图、按稀有度筛选图鉴，全部收藏自动同步到 `data/state.json`。
     - **可选扩展至全部 12,677 张卡**：执行 `python scripts/export_card_pool.py --mode full` 可将 `E:\workplace\duel_links_cards\zh-cn\m` 全量 12,677 张卡转为压缩卡图 + `manifest.json`，上传至任意静态图床后在「云端设置 → 游戏王卡池图床」填入地址即可解锁全图鉴。

---

## 工作原理

```text
微信小程序 (添加日期+事情)
        │  同步 data/state.json
        ▼
GitHub 私有仓库 (kearcer/auto_minder)
        │  GitHub Actions 每小时巡检 (电脑无需开机)
        ▼
PushPlus 推送到手机微信 (内嵌已读像素 + 解锁按钮)
        │  微信点开消息 → 触发免费 Relay (/pixel 或 /ack)
        ▼
data/state.json 中该待办状态变为 chest_ready
        │  再次打开微信小程序
        ▼
待办项变成发光宝箱 → 点开随机获得 30~100 金币并累计！
```

---

## 快速部署指南（约 5 分钟，0 成本）

### 第 1 步：推送本地仓库到 GitHub

在 `E:\workplace\auto_minder` 执行（若本地使用代理 `127.0.0.1:7890`）：

```powershell
Set-Location E:\workplace\auto_minder
git -c http.proxy=http://127.0.0.1:7890 -c https.proxy=http://127.0.0.1:7890 push -u origin main
```

### 第 2 步：在 GitHub 仓库配置 PushPlus Token

打开 `https://github.com/kearcer/auto_minder/settings/secrets/actions`，点击 **New repository secret**：

| Secret 名称 | 是否必填 | 说明 |
| --- | --- | --- |
| `PUSHPLUS_TOKEN` | **必填** | 你的 PushPlus Token（与电脑端 `PushPlusDailyDigest` 相同） |
| `ACK_BASE_URL` | 推荐 | 免费 Relay 地址（如 `https://你的项目.vercel.app`，不填则进入纯 GitHub 模式） |
| `ACK_SECRET` | 推荐 | 自定义随机密钥字符串（例如 `am_9f8e7d6c5b4a`），需与 Relay 保持一致 |

> **Actions 免费额度说明**：GitHub Free 私有仓库每月有 2,000 分钟免费额度。`.github/workflows/push-reminders.yml` 默认每小时整点运行一次（`0 * * * *`，约 744 分钟/月），完全免费且留有充足余量。如果将仓库设为公开，可按需改为 `*/15 * * * *`。

### 第 3 步（推荐）：免费部署 Relay，实现「点开消息自动解锁 + 免翻墙同步」

因为 GitHub API 本身不接受无鉴权 `GET` 请求，且国内手机直连 `api.github.com` 可能不稳定，仓库内置了 0 成本单文件 Relay（**Vercel** 与 **Cloudflare Workers** 二选一）：

#### 方式 A：Vercel 一键部署（最简单）
1. 登录 [Vercel](https://vercel.com) → **Add New Project** → 导入 `kearcer/auto_minder`。
2. 将 **Root Directory** 设为 `relay/vercel`。
3. 在 **Environment Variables** 中添加：
   - `GITHUB_OWNER` = `kearcer`
   - `GITHUB_REPO` = `auto_minder`
   - `GITHUB_BRANCH` = `main`
   - `GITHUB_TOKEN` = 你的 GitHub Fine-grained PAT（仅需本仓库 `Contents: Read and write` 权限）
   - `ACK_SECRET` = 与第 2 步 GitHub Secret 相同的自定义密钥
4. 点击 Deploy，获得免费域名 `https://xxx.vercel.app`，将其填入第 2 步的 `ACK_BASE_URL` 即可！

#### 方式 B：Cloudflare Workers 部署
1. 进入 `relay/` 目录，使用 `wrangler deploy` 部署 `cloudflare-worker.js`。
2. 执行 `wrangler secret put GITHUB_TOKEN` 与 `wrangler secret put ACK_SECRET`。
3. 将 Worker URL 填入第 2 步的 `ACK_BASE_URL`。

> **不部署 Relay 也能用吗？** 可以！纯 GitHub Actions 模式下，PushPlus 推送仍会按时发到微信，并在消息正文附上 **4 位宝箱口令**；打开小程序后点击「我已点开消息 › 变宝箱」即可解锁宝箱（可在设置中开启是否校验 4 位口令）。

### 第 4 步：在微信开发者工具运行小程序

1. 打开微信开发者工具，导入项目目录 `E:\workplace\auto_minder`（测试可使用内置 `touristappid`，正式真机体验可替换为自己的小程序 AppID）。
2. 在小程序底部切换到 **「云端设置」**：
   - 若已部署 Relay：选择 **「中继 Relay（免翻墙）」**，填入 Relay 地址与 `ACK_SECRET`。
   - 若纯 GitHub 直连：选择 **「直连 GitHub API」**，填入 `kearcer` / `auto_minder` / `main` 和 Fine-grained PAT。
3. 点击 **「保存配置」** → **「测试云端连接」**。
4. 想先体验开宝箱？在「云端设置」页面点击 **「直接模拟已点开宝箱」**，3 秒体验发光宝箱与 30~100 金币累计！

> **真机网络说明**：个人未配置 ICP 备案域名时，在微信开发者工具中勾选「不校验合法域名」，或在手机预览版 / 体验版点击右上角 `...` 开启「打开调试」即可正常读写云端接口。

---

## 本地测试

```powershell
# 运行 Python 后端与 PushPlus / 解锁签名单元测试
python -m unittest discover -s E:\workplace\auto_minder\scripts -p "test_*.py" -v

# 运行小程序核心工具（UTF-8 Base64、宝箱 30-100 随机、冲突合并）单元测试
& "C:\Program Files\nodejs\node.exe" E:\workplace\auto_minder\tests\chest-and-sync.test.js
```
