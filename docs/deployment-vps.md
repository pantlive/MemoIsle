# VPS 部署

小内存服务器使用 FastAPI + SQLite、React 静态产物和 Caddy。运行依赖由 conda
管理，关闭本地 OCR 和服务端 TTS，不上传本地数据库、图片、录音或密钥。

## 目录与服务

- `/opt/memoisle`：代码、浏览器扩展运行文件与 `web/dist`。
- `/opt/memoisle/.conda`：Python 3.13 运行环境。
- `/etc/memoisle/memoisle.env`：生产环境配置，属主 root，权限 0600。
- `/var/lib/memoisle`：数据库、附件、持久化密钥及邮件授权，属主 memoisle，权限 0700。
- `memoisle.service`：独立账号运行 API，仅监听 `127.0.0.1:8000`。
- `caddy.service`：静态前端、API 反向代理与自动续期证书。

新建运行环境时，在已安装 conda 的服务器执行：

```bash
cd /opt/memoisle/deploy
conda env create --prefix /opt/memoisle/.conda --file environment-vps.yml
```

上传内容应包含 `backend/app`、`backend/scripts`、`backend/requirements.txt`、
`extension` 的运行文件、`deploy` 和本地执行 `cd web && npm ci && npm run build`
生成的 `web/dist`。扩展文件不可遗漏，Web 的扩展下载接口会直接读取它们。
扩展下载包会按 `MEMOISLE_WEB_BASE_URL` 自动生成正式 Web/API 地址和内容脚本
匹配范围，保留 9443 等端口；源码中的本机开发地址不会作为正式下载包的回退地址。
更新扩展后，需在浏览器扩展管理页重新加载，再刷新已登录的网站以同步登录状态。
上传后将源码与静态目录设为 0755、文件设为 0644，确保 memoisle 和 caddy
可以读取；私有环境配置和数据目录继续使用上述独立权限。

将 `deploy/memoisle.service` 安装到 `/etc/systemd/system/memoisle.service`，
按 `deploy/memoisle.env.example` 创建私有配置，准备服务账号和数据目录，然后执行：

```bash
systemctl daemon-reload
systemctl enable --now memoisle
curl --fail http://127.0.0.1:8000/api/v1/health
```

## hw 的端口与域名

`hw` 的 IP 是 `113.45.59.172`。443 保留给现有 DERP，8443 不用于 MemoIsle。
本项目使用 `deploy/Caddyfile.hw`，目标地址为 `https://memo.17115859.xyz:9443`。
环境配置中的 `MEMOISLE_WEB_BASE_URL` 和 `MEMOISLE_CORS_ORIGINS` 要包含该端口。

DNS 控制台需添加 A 记录：`memo` → `113.45.59.172`。云平台安全组和主机防火墙
需允许 TCP 80、9443；8000 仅供本机访问。Caddy 通过 80 的 HTTP-01 验证域名，
避免使用已被 DERP 占用的 443 完成证书验证。解析生效前，证书申请会失败并自动重试。
可通过 `http://113.45.59.172` 检查前端和 API；录音、密码库等浏览器功能需使用 HTTPS。

```bash
caddy validate --config /opt/memoisle/deploy/Caddyfile.hw --adapter caddyfile
install -m 644 /opt/memoisle/deploy/Caddyfile.hw /etc/caddy/Caddyfile
systemctl reload caddy
```

本次检查发现云厂商下发的 DNS `100.125.1.250` 无响应，已在服务器的
`/etc/systemd/resolved.conf.d/60-memoisle-dns.conf` 配置可用的公共解析器。
原 DHCP 配置保留，删除此新增文件并重启 `systemd-resolved` 可撤回该调整。

## 注册与找回密码邮件

`agent.qq.com` 邮箱使用 AgentlyMail OAuth，不需要填写普通 QQ 邮箱的 SMTP 授权码。
CLI 安装于 `/opt/memoisle/mail`，须以实际运行后端的 memoisle 用户完成授权：

```bash
npm install --prefix /opt/memoisle/mail --omit=dev --no-audit --no-fund @tencent-qqmail/agently-cli
runuser -u memoisle -- /opt/memoisle/mail/node_modules/.bin/agently-cli auth login
runuser -u memoisle -- /opt/memoisle/mail/node_modules/.bin/agently-cli +me
```

在浏览器使用预期的发件邮箱完成授权。不要复制其他机器或其他账号的授权文件。
在私有环境配置中设置：

```dotenv
MEMOISLE_EMAIL_PROVIDER=agently
MEMOISLE_AGENTLY_CLI_PATH=/opt/memoisle/mail/node_modules/.bin/agently-cli
```

若改用 SMTP，则填写服务商提供的 SMTP 地址、发件邮箱及授权码。
465 通常对应 `MEMOISLE_SMTP_USE_SSL=true`、`MEMOISLE_SMTP_USE_TLS=false`；
587 通常对应 `MEMOISLE_SMTP_USE_SSL=false`、`MEMOISLE_SMTP_USE_TLS=true`。
配置文件不可提交到仓库。更改环境配置后执行 `systemctl restart memoisle`。

## 验证、更新与备份

```bash
systemctl status memoisle caddy
journalctl -u memoisle -n 50 --no-pager
journalctl -u caddy -n 50 --no-pager
curl --fail http://113.45.59.172/api/v1/health
curl --fail https://memo.17115859.xyz:9443/api/v1/health
```

更新前按[后端备份说明](../backend/README.md#数据备份与恢复)备份数据库、媒体及
两个持久化密钥。备份进程需要与服务相同的 `MEMOISLE_*` 环境变量。
更新代码时不要覆盖 `/etc/memoisle`、`/var/lib/memoisle` 或现有 conda 环境；
依赖有变更才更新运行环境，然后重启 `memoisle` 并再次检查健康接口。

从引入 Alembic 之前的版本升级时，`backend/requirements.txt` 新增了 `alembic`，
必须先在现有环境里安装新依赖，再重启服务，否则服务会因缺少模块无法启动：

```bash
/opt/memoisle/.conda/bin/python -m pip install -r /opt/memoisle/backend/requirements.txt
```

服务启动时自动把数据库升级到最新版本；已是最新版本时不做任何改动。
升级前会在数据库同目录的 `migration-backups/` 下生成快照（保留最近 3 份），
升级失败时事务整体回滚，原库校验不通过才用快照恢复，服务启动失败，日志里会写明快照位置；
快照与失败现场都只保留最近 3 份，systemd 反复重启也不会占满磁盘。代码回滚到比数据库旧的版本时，
服务会报“数据库版本不在迁移脚本里”，需要重新部署对应代码或从快照恢复。
这些快照不含密钥和附件，不能代替上面的完整备份。

## Android 安装包分发

登录页、桌面顶栏和设置页的下载入口指向 `/api/v1/android/download`，无需登录。
有版本信息时，浏览器保存的文件名带版本号（如 `MemoIsle-android-v0.1.5.apk`），
否则仍为 `MemoIsle-android.apk`。
生产签名 APK 独立保存在 `/opt/memoisle/downloads/memoisle-android.apk`，由后端直接
提供下载，支持 HEAD 和 Range。签名脚本同时生成的版本信息 `memoisle-android.json`
要一起放到同一目录，安卓端通过公开接口 `/api/v1/android/latest` 读取它来提示自动更新；
自定义位置可设置 `MEMOISLE_ANDROID_APK_METADATA_PATH`。缺少 JSON 或 JSON 里的大小
与 APK 不一致时接口返回 404，手机端不提示更新。更换安装包时先完整上传为临时文件，
再原子替换，先换 APK 再换 JSON；不需要重启服务。网站发布时保留 `downloads`，私钥与签名配置只保存在构建机器，
不要上传到 Web 目录。构建与签名流程见 [Android 说明](../android/README.md#网站下载安装包)。
