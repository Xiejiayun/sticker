# StickerJam 登录防刷：发布、启用与回滚

**发布代码不等于开启风控。** 当前应用仅支持 Google OAuth 登录（邮箱密码注册与登录已关闭）。Turnstile 证明一次 Google 登录发起通过了人机验证；白名单控制哪些 Google 账号可登录与持有会话。它们都不代替限额，也不能保证一个人只有一个账号。

| 要做的事 | 是否改数据库 | 用户会看到什么 |
| --- | --- | --- |
| 先通过 GitHub Actions 发布代码，关闭 Turnstile | 不需要 | 仅保留 Google 登录、欢迎积分与支付流程。 |
| 启用 Turnstile | 不需要 | 仅在点击「使用 Google 账号继续」发起登录时验证。进入工作室后，上传参考图和生成表情包均不弹人机验证。 |

## 配置放在哪里

公开构建配置放在 GitHub 仓库 **Settings → Environments → production → Environment variables**。运行时配置放在 Cloudflare **Workers & Pages → sticker → Settings → Variables and Secrets**；标为 Secret 的项目不进 GitHub 构建、仓库或聊天。

| 配置项 | 位置 | 用途 |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET` | Worker Secret；本地 `.env.local` | Google OAuth 凭据（当前唯一登录方式）。 |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | GitHub `production` Variable（构建），本地 `.env.local` | 公开 Site Key；必须在构建静态页面时提供。 |
| `TURNSTILE_SECRET` | Worker Secret；本地 `.env.local` | 只在服务端调用 Siteverify，不可放到构建变量或浏览器。两把钥匙均未配置时关闭，只配一把则拒绝受保护操作。 |
| `BETTER_AUTH_URL` | Worker / 本地运行时 | 固定为当前部署的应用地址；Siteverify 的 `hostname` 必须与之匹配。不信任客户端提交的域名。 |
| `AUTH_ACCESS_ALLOWLIST` | Worker 变量 / 本地运行时 | 访问白名单邮箱列表（逗号分隔）。未设置时默认仅放行 `furnace09@gmail.com`、`furnace2026@gmail.com`；设为 `*` 或 `off` 时关闭白名单、开放 Google 登录。作用于 Google OAuth 回调与已有会话检查。 |
| `CREDITS_VIP_EMAILS`、`CREDITS_VIP_SIGNUP_BONUS` | Worker 变量 / 本地运行时 | 高额欢迎积分名单与额度，默认 `furnace09@gmail.com`、`furnace2026@gmail.com` 各 **1000** 积分（仅对首次初始化/认领钱包生效；已有钱包请使用可逆调账脚本）。 |
| `CREDITS_SIGNUP_BONUS` | Worker 运行时设置；可选同名 GitHub `production` Variable | 非 VIP 用户默认欢迎积分，后端未配置时默认 **100**，`0` 表示不送。本次发布不覆盖生产金额；公开构建值未填时，页面不承诺具体数额。若填写，两处必须一致。 |

## 第一步：通过 GitHub Actions 发布代码

1. 在 Cloudflare 部署历史记录当前承载流量的 Worker 版本 ID，确认生产站点 `/api/health` 返回 200。若未准备好密钥，保持两把 Turnstile 钥匙为空；无需连接生产数据库。
2. 首次启用时，先在仓库关闭 `WORKER_AUTO_RELEASE`、合并已验证的 PR，再在 **Actions → Deploy to Cloudflare → Run workflow** 选择 `main` 和 `version`。确认 `Verify deployed pages and APIs` 成功；它会检查中英文页面、静态资源、禁用邮箱登录返回 `400 EMAIL_PASSWORD_DISABLED`、匿名 API，以及启用 Turnstile 后无令牌发起 Google 登录返回 `403 TURNSTILE_REJECTED`。这不代表真实人机验证成功。
3. 在真实浏览器完成一次验证，点击「使用 Google 账号继续」确认能跳转至 Google OAuth 页面（无需完成授权或生图）。通过后开启自动发布，核对一次实际 `main` push。记录 Actions 运行链接、提交、Summary 里的旧/新 Worker UUID。不要把有真实密钥的 `.env.local` 复制到构建目录。详见[发布与回滚手册](./CLOUDFLARE_DEPLOYMENT.md)。

## 第二步：按需开启 Turnstile

在 Cloudflare Turnstile 创建 Managed Widget，允许域名填 `sticker.jeremyxie.com`（不要写协议或路径）。将 Site Key 放进公开构建变量，Secret Key 放进 Worker Secret。预发布使用独立 Widget，不把 localhost 或测试密钥放入生产。前端页面与服务端密钥要随同一版本切换；如只能分步配置，请安排维护窗口。只有一把钥匙时后端会拒绝操作，而不是放行。

钱包兼容说明：代码兼容生产数据库是否存在 `credit_wallets.signup_bonus_claimed` 列，首次初始化钱包与写入 `SIGNUP_BONUS` 流水在同一条 PostgreSQL 语句中提交，不会重复发放。历史迁移脚本 `drizzle/20261123_verified_signup_bonus.sql` 仅保留作归档参考，无需删除已有列。

## 验收、排错与回滚

验证提示只用于登录页的 Google 登录按钮。快速自动通过时页面不弹窗；需要勾选时立即在屏幕中央提示，等待超过 2.5 秒时先显示等待状态。通过后继续跳转 Google 授权，不用再点按钮。可点击「取消验证」或按 Esc，关闭弹窗并重新尝试。

**复测提示位置：** 在不含生产密钥的工作目录，用 [Cloudflare 官方测试 Site Key](https://developers.cloudflare.com/turnstile/troubleshooting/testing/) 的 *Forces interactive challenge* 模式构建应用（`NEXT_PUBLIC_TURNSTILE_SITE_KEY`），运行 `npm run cf:build`，再用 `npx wrangler dev --local --ip 127.0.0.1 --port 4387` 启动本地 Worker。在 `/auth` 点击「使用 Google 账号继续」，检查宽屏和 320px 宽手机上的提示是否居中、能否取消重试。勾选前即可取消；不需要数据库或服务端密钥。测试钥匙不得配置到生产。

保持本地预览运行，在另一终端用 `npm run test:verification-ui` 检查登录提示及取消重试，再用模拟会话在工作室选择两张测试图、点击生成。工作室不应加载 Turnstile、发送验证令牌或弹出验证框。测试需要 Edge（Windows）或 Chrome（其他系统），只允许回环预览（默认 `http://localhost:4387`，可设 `VERIFICATION_UI_ORIGIN`）。浏览器测试模拟存储和生图响应，不调用生产服务、不消耗积分；配置了 Site Key 的发布会在切流前运行此检查。这不能代替真实登录验证的人工验收。

| 检查 | 预期 / 处置 |
| --- | --- |
| 预发布：Google 首次登录 → 领欢迎积分 | 首次登录自动创建账号并记录一笔 `SIGNUP_BONUS`（金额大于零时）；并发或重复访问不增加余额。已有钱包和购买积分不变。 |
| 预发布：登录后上传两张图、生成一套 | 上传和生图均不弹窗；正常生成只扣该套所需积分，余额不足返回 `402` 且不调用 AI。使用独立数据库、R2 和 `AI_IMAGE_PROVIDER=mock`，不要花生产积分测试。 |
| `TURNSTILE_REJECTED` (403) / `TURNSTILE_UNAVAILABLE` (503) | 只适用于 Google 登录发起（`POST /api/auth/sign-in/social`）。前者检查令牌是否过期、重复，或 action/域名不匹配；后者核对两把钥匙、构建与 Worker 是否同版、Siteverify 是否可达。 |
| 发布后关键流程异常 | 按发布手册回滚到记录的 Worker 版本，匹配原来的公开配置及 Secret。**不要删列或倒回余额。** |

## 请求边界

- 仅 Google 登录发起（`POST /api/auth/sign-in/social`）使用 Turnstile action `google` 并通过 `x-turnstile-token` 交给后端验证。邮箱密码登录/注册接口已关闭（返回 `400`）。OAuth 回调和工作室不要求 Turnstile 令牌。
- 工作室的上传预签名和生图 POST 仍由服务端检查登录会话：会话失效返回 `401`。这两个接口只接受 `application/json`（否则 `415`）；浏览器提供的 `Origin` 必须与应用同源（否则 `403`）。它们不依赖登录时的 Turnstile 令牌。
- 上传只签发当前账号名下 JPEG、PNG、WebP 的限时 PUT 地址（10 分钟，单张最多 10 MiB），不能覆盖已有图片。生图只接受当前账号的有效参考图，先预扣积分再调用 AI。单图大小和积分检查不等于按账号限流；本次未新增上传次数配额。
- 钱包更新与奖励流水在同一 PostgreSQL 语句中完成，多次回调或并发读余额不会重复发放。
- 启用了哪项防护，应以对应的真实登录验收为准；本地模拟和 Actions 绿色都不能代替这一检查。
