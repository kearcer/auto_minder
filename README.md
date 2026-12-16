# Auto Minder（安卓离线自用版 · GitHub CI/CD 自动发版 & App 内覆盖升级）

纯本机运行的安卓 App，**无需服务器、无需 PushPlus、无需备案**：
- **本地秒级精准定时提醒**：`AlarmManager.setExactAndAllowWhileIdle` + `BootReceiver` 开机自动恢复，电脑关机、手机断网都能准点响铃弹窗。
- **点开通知 → 待办秒变发光宝箱**：点击状态栏通知进入 App 自动变身宝箱，开箱随机获得 **30 ~ 100 金币**并累计。
- **100 金币 10 连抽卡（10,809 张全量中文高清实卡）**：离线内置全部 10,809 张 `en-us/l` 无字高清 WebP 卡图 + 独立矢量中文卡名与完整效果全文，第 10 张保底 SR/UR，支持搜索与分页加载。
- **记住上次视图 + 设置内「提 Bug 记录本」**：自动记忆首页/卡册筛选标签与上次页面；随时记录 Bug 并一键复制全部。
- **GitHub CI/CD 自动发版 + App 内一键覆盖升级**：推送代码到 `kearcer/auto_minder` 即自动编译签名并发布最新 Release；在 App「设置 → 在线检查更新」一键下载并覆盖安装。

---

## 一次性启用 GitHub CI/CD（2 步）

代码已直接托管在本仓库 `kearcer/auto_minder`（轻量源码仓库，80 MB 卡图走 Release 缓存）：

1. **上传一次卡图资源包 `cards-bundle.zip`**：
   - 打开 `https://github.com/kearcer/auto_minder/releases/new`
   - Tag 填 `cards-v1`，勾选 **Set as a pre-release**
   - 上传本机 `E:\workplace\auto_minder\dist\cards-bundle.zip` 并发布（只需传这一次，后续改代码自动缓存复用）。
2. **填入统一签名 Secret `ANDROID_KEYSTORE_BASE64`**（确保 CI 打出的包可直接覆盖安装不丢数据）：
   - 在电脑执行：
     ```powershell
     powershell -NoProfile -ExecutionPolicy Bypass -File E:\workplace\auto_minder\scripts\export_keystore_b64.ps1
     ```
   - 在 `https://github.com/kearcer/auto_minder/settings/secrets/actions` 新建 Repository Secret `ANDROID_KEYSTORE_BASE64`，粘贴即可。

*(提示：若本仓库保持 Private 私有，请在 App「设置 → 在线检查更新」里填入你的 GitHub PAT；若将仓库改为 Public 公开，则 App 检查更新和下载完全免 PAT 且 Actions 无月额度限制。)*

---

## 本地重新编译命令

```powershell
# 导出卡池（--count 0 为全部 10,809 张）
python E:\workplace\auto_minder\scripts\export_android_cards.py --count 0

# 重新打包卡图资源包
python E:\workplace\auto_minder\scripts\pack_cards_bundle.py

# 编译并签名 dist\auto-minder.apk
powershell -NoProfile -ExecutionPolicy Bypass -File E:\workplace\auto_minder\scripts\build_apk.ps1
```
