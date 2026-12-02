# 后续所需外部资源与获取配置指南

本项目采用**零固定成本起步**架构，除 AI 生图 API 按量付费外，托管、数据库、对象存储、认证和支付平台均提供免费额度或零月费方案。以下是每一项资源的获取方式与配置步骤。

---

## 资源总览清单

| 序号 | 资源 | 是否必需 | 免费额度 / 费用 | 对应环境变量 |
| :--- | :--- | :--- | :--- | :--- |
| 1 | **Neon PostgreSQL** | 必需（注册/任务/积分） | 0.5 GB 存储、190 计算小时/月免费 | `DATABASE_URL` |
| 2 | **Better Auth 密钥** | 必需 | 本地随机生成，完全免费 | `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` |
| 3 | **Cloudflare 账号（Workers + 私有 R2）** | 上线必需（本地开发自动使用模拟桶） | Workers 10万次/天免费；R2 10GB 存储 + **零出站流量费** | `R2_SIGNING_SECRET`（桶通过 `wrangler.jsonc` 绑定为 `STICKER_IMAGES`，**无需** S3 密钥或公网桶） |
| 4 | **AI 4K 生图 API（中转/官方）** | 正式生图必需（测试可用 `mock`） | 按次计费（本地调试可先设 `AI_IMAGE_PROVIDER=mock` 免费跑通） | `AI_IMAGE_PROVIDER`, `AI_IMAGE_API_BASE`, `AI_IMAGE_API_KEY`, `AI_IMAGE_MODEL` |
| 5 | **Google OAuth** | 必需（唯一登录方式） | 完全免费 | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| 6 | **Stripe** | 收费上线必需 | 无月费，仅成交手续费 | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` |
| 7 | **LLM 润色 API** | 可选（默认关闭） | 按 Token 计费（极低） | `LLM_ENHANCE_ENABLED`, `LLM_ENHANCE_API_BASE`, `LLM_ENHANCE_API_KEY`, `LLM_ENHANCE_MODEL` |

---

## 1. Neon PostgreSQL（数据库）

1. 访问 [https://neon.tech](https://neon.tech) 并使用 GitHub / Google 登录。
2. 点击 **Create Project**，选择离目标用户较近的区域（如 `Singapore` 或 `US East`）。
3. 在 Dashboard 点击 **Connect**，复制 **Connection string**（格式类似 `postgresql://user:pass@ep-xxx.aws.neon.tech/neondb?sslmode=require`）。
4. 填入 `.env.local` 的 `DATABASE_URL`。
5. 在项目根目录执行以下命令自动创建全部数据表：
   ```bash
   npm run db:push
   ```

---

## 2. Better Auth 密钥（本地生成）

在终端生成一个 32 位以上随机字符串填入 `BETTER_AUTH_SECRET`：
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```
本地开发设置 `BETTER_AUTH_URL=http://localhost:3000`；部署上线后改为你的正式域名（如 `https://sticker.yourdomain.com`）。

---

## 3. Cloudflare R2（私有对象存储）与 Workers 部署

> 现行存储架构与安全约束以 [R2 私有存储说明 (`docs/R2_STORAGE.md`)](./R2_STORAGE.md) 为准，生产发布流程以 [Cloudflare 部署与运行说明 (`docs/CLOUDFLARE_DEPLOYMENT.md`)](./CLOUDFLARE_DEPLOYMENT.md) 为准。

### 3.1 创建私有 R2 Bucket（无需公网访问，无需 S3 密钥）
1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/)（首次开通 R2 需绑定信用卡/PayPal 验证，10GB 以内不扣费）。
2. 左侧菜单进入 **R2 Object Storage** → 点击 **Create bucket**，创建与 `wrangler.jsonc` 中 `r2_buckets` 一致的私有桶（生产环境为 `sticker`，绑定名 `STICKER_IMAGES`）。
3. **保持 Bucket 私有**：**不要**开启 `R2.dev` 公开访问，也**不要**绑定公开自定义域名或创建 S3 Access Key（旧版 `R2_PUBLIC_URL` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` 方案已废弃，仅为历史配置）。
4. 本地生成一个至少 32 字符的随机签名密钥作为 `R2_SIGNING_SECRET`：
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
   - 本地开发：写入 `.env.local`（`npm run dev` 会自动使用 OpenNext 本地模拟 R2 桶，图片不会写入线上桶）。
   - 生产环境：作为加密 Secret 配置在目标 Worker 中，绝不提交进代码仓库或 `.env` 构建目录。

### 3.2 同源签名读写说明（无需配置 R2 公网 CORS）
浏览器上传参考图（`PUT /media/refs/...`）与 Canvas 读取原图切图（`GET /media/packs/...`）均通过同源 Worker 的 `/media/*` 路由进行 HMAC 限时验签后直连 R2 Binding 完成，未签名访问会返回 `403`。因此无需暴露公网 R2 域名，也无需在 R2 Bucket 上配置公网 CORS。

完成配置后，可在本地运行 `npm run test:storage` 与 `npm run test:references` 验证签名上传、重放拦截、授权读取及未签名 `403` 拒绝。

### 3.3 部署到 Cloudflare Workers
- **日常发布（唯一推荐路径）**：合并 PR 至 `main` 分支后，由 [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) 在干净环境自动执行测试、OpenNext 构建、版本上传、确切版本 ID 推广与线上验收（见 [Cloudflare 部署与运行说明](./CLOUDFLARE_DEPLOYMENT.md)）。
- **切勿从包含 `.env.local` 的本地目录直接运行 `npm run cf:deploy`**：本地密钥文件可能被打包进构建产物，且会绕过版本核对与基础设施变更保护。
- 如需手动变更域名、路由或绑定，须走带审批的 `workflow_dispatch`（`mode=full`）；数据库 Schema 变更需单独审慎执行，绝不放入部署工作流。

---

## 4. AI 4K 图像生成 API（可插拔 Provider）

项目内置 3 种模式，通过 `AI_IMAGE_PROVIDER` 一键切换：

### 模式 A：本地零成本调试（默认）
```env
AI_IMAGE_PROVIDER=mock
```
无需任何 API Key，会生成一张纯白背景的示例宫格图，可直接完整测试注册、扣积分、切图、可选透明背景和 ZIP 导出流程。

### 模式 B：OpenRouter / OpenAI 兼容中转（推荐）
1. 注册 [OpenRouter](https://openrouter.ai/) 或你自己的中转站（OneAPI / NewAPI 等），在 Keys 页面生成 API Key。
2. 在环境变量中配置：
   ```env
   AI_IMAGE_PROVIDER=openai-relay
   AI_IMAGE_API_BASE=https://openrouter.ai/api/v1
   AI_IMAGE_API_KEY=sk-or-v1-xxxx
   AI_IMAGE_MODEL=google/gemini-3-pro-image-preview
   ```

### 模式 C：Google Gemini 官方 API（或 Gemini 格式中转）
1. 访问 [Google AI Studio](https://aistudio.google.com/apikey) 创建 API Key。
2. 在环境变量中配置：
   ```env
   AI_IMAGE_PROVIDER=gemini-relay
   AI_IMAGE_API_BASE=https://generativelanguage.googleapis.com/v1beta
   AI_IMAGE_API_KEY=AIzaSyxxxx
   AI_IMAGE_MODEL=gemini-3-pro-image-preview
   ```

---

## 5. Google OAuth 登录（必需）

1. 访问 [Google Cloud Console](https://console.cloud.google.com/apis/credentials)。
2. 创建项目 → 配置 **OAuth consent screen** → 创建 **OAuth client ID（Web application）**。
3. 在 **Authorized redirect URIs** 中添加：
   - 本地：`http://localhost:3000/api/auth/callback/google`
   - 线上：`https://你的正式域名.com/api/auth/callback/google`
4. 将获得的 Client ID 与 Secret 填入 `GOOGLE_CLIENT_ID` 和 `GOOGLE_CLIENT_SECRET`。

---

## 6. Stripe 积分支付与 Webhook

1. 注册 [Stripe](https://dashboard.stripe.com/)，先在右上角开启 **Test mode（测试模式）** 调试。
2. 进入 **Developers → API keys**：
   - 复制 `Publishable key` → `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`
   - 复制 `Secret key` → `STRIPE_SECRET_KEY`
3. 配置 Webhook：
   - **线上环境**：进入 **Developers → Webhooks → Add endpoint**
     - Endpoint URL：`https://你的正式域名.com/api/webhooks/stripe`
     - 监听事件勾选：`checkout.session.completed`
     - 复制 Signing secret（`whsec_...`）→ `STRIPE_WEBHOOK_SECRET`
   - **本地调试**：安装 [Stripe CLI](https://stripe.com/docs/stripe-cli) 并执行：
     ```bash
     stripe listen --forward-to localhost:3000/api/webhooks/stripe
     ```
     将命令行输出的 `whsec_...` 填入 `.env.local` 的 `STRIPE_WEBHOOK_SECRET`。

---

## 本地快速启动验证流程

```bash
# 1. 安装依赖
npm install

# 2. 复制环境变量模板并填入 DATABASE_URL、BETTER_AUTH_SECRET 与 R2_SIGNING_SECRET（32+ 字符随机串）
cp .env.example .env.local

# 3. 推送数据库表结构到 Neon
npm run db:push

# 4. 启动本地开发服务器（自动使用本地模拟 R2 桶，无需公网桶或 S3 密钥）
npm run dev
```

打开 [http://localhost:3000](http://localhost:3000)。新用户通过 Google 登录后自动获得欢迎积分（取自 `CREDITS_SIGNUP_BONUS` / VIP 额度）。参见[防刷配置](./ANTI_ABUSE.md)。使用 `AI_IMAGE_PROVIDER=mock` 可在不调用付费生图接口的情况下测试参考图签名上传、生成与导出；运行 `npm run test:storage` 可直接验证签名读取与匿名 `403` 拦截。
