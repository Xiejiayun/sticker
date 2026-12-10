# 贴纸酱 StickerJam — 项目瓶颈诊断与待优化路线图（OPTIMIZATION_BACKLOG）

> **基线提交**：`main` @ `2aa23d3`（已包含 `#96`–`#101` 的生图链路治理、账本安全加固、防溢色智能切缝与微信赞赏物料支持）
> **更新日期**：2026-12-10
> **定位**：汇总当前项目在 **AI 生图吞吐与稳定性、产品留存闭环、商业化增长与防刷、端侧/服务端可扩展性、工程可维护性** 五大维度的核心瓶颈，形成按优先级排序的可执行优化待办清单，作为 [`docs/DESIGN.md`](./DESIGN.md) 与 [`docs/GENERATION_FLOW_OPTIMIZATION.md`](./GENERATION_FLOW_OPTIMIZATION.md) 的落地追踪表。

---

## 目录

- [1. 瓶颈全景总览与优先级矩阵](#1-瓶颈全景总览与优先级矩阵)
- [2. P0 — 上游 AI 生图吞吐、稳定性与长连接架构瓶颈（决定能否对外放量）](#2-p0--上游-ai-生图吞吐稳定性与长连接架构瓶颈决定能否对外放量)
- [3. P1 — 核心产品闭环与复购体验瓶颈（决定留存与转化）](#3-p1--核心产品闭环与复购体验瓶颈决定留存与转化)
- [4. P1/P2 — 商业化、获客漏斗与分布式防刷瓶颈（决定能否起量变现）](#4-p1p2--商业化获客漏斗与分布式防刷瓶颈决定能否起量变现)
- [5. P2 — 客户端主线程与服务端数据可扩展性瓶颈](#5-p2--客户端主线程与服务端数据可扩展性瓶颈)
- [6. P2/P3 — 工程债、代码巨石与边界一致性缺口](#6-p2p3--工程债代码巨石与边界一致性缺口)
- [7. 分阶段推进建议与验收基线](#7-分阶段推进建议与验收基线)

---

## 1. 瓶颈全景总览与优先级矩阵

项目当前已完成核心 MVP 闭环、12 语言静态边缘分发、端侧透明抠图与 8 平台投稿打包以及基础账本并发防护（`#99`），但从“个人/小范围可用”迈向“稳定公测与商业化放量”仍有 **5 层结构性瓶颈**：

| 优先级 | 瓶颈域 | 核心卡点 | 当前影响 | 关键代码定位 |
| :--- | :--- | :--- | :--- | :--- |
| **P0** | **上游 AI 生图吞吐与可靠性** | 中继网关单并发锁、上游 `503` 高发无容灾、同步 HTTP 挂起 5 分钟、缺少 Cron 巡检 | 全站吞吐约 1 次/分钟，并发即 `429`；弱网断连体验差；孤儿单依赖被动触发退款 | `src/lib/ai/openai-relay.ts`、`src/app/api/packs/route.ts`、`wrangler.jsonc` |
| **P1** | **产品留存与局部挽救闭环** | 缺单格 AI 重绘、缺独立角色资产库、AI 绘字与端侧矢量字割裂、`looks/` 对象只写不删 | 一格崩坏需整套重抽；角色难跨套复用导致 One-and-Done；R2 长期泄漏试妆草稿 | `src/components/exporter/StickerPolishModal.tsx`、`src/db/schema.ts`、`src/app/api/characters/explore/route.ts` |
| **P1/P2** | **商业化、登录与全局限流** | 仅 Google OAuth + 默认 2 人白名单、仅 USD Stripe 一次性包、限流仅存单 Isolate 内存 | 国内微信投稿刚需人群无法便捷登录与付费；放开公测后跨节点限流失效；缺少分享/Remix 裂变 | `src/lib/access-control.ts`、`src/lib/auth.ts`、`src/lib/payment/stripe.ts`、`src/lib/studio-request.ts` |
| **P2** | **端侧与服务端扩展性** | 端侧切图/抠图/编码全跑浏览器主线程；管理后台 `listAdminUsers` 6 表全库聚合；认证表无定期清理 | 移动端处理 4×4 大图易掉帧或内存杀进程；用户量上升后管理后台与 Neon 率先退化 | `src/lib/slicer/sticker-processor.ts`、`src/lib/slicer/matte.ts`、`src/lib/admin-service.ts` |
| **P2/P3** | **工程可维护性与剩余边界债** | 超级巨石文件集中（`StudioWorkspace` 3648 行、`sticker-processor` 2964 行）、无 ESLint/CI Lint、手工 SQL 迁移、少量边界缺口 | 改单一特性回归成本高；12 语词条人工维护繁琐；图像完整性校验与异常删图边界未彻底封口 | `package.json`、`src/components/studio/StudioWorkspace.tsx`、`src/lib/ai/openai-relay.ts`、`drizzle/` |

---

## 2. P0 — 上游 AI 生图吞吐、稳定性与长连接架构瓶颈（决定能否对外放量）

这是当前最直接决定“能不能开放公开访问”的头号瓶颈。

### 2.1 上游图像服务单并发与高 503 失效率
- **现状问题**：
  1. 当前线上图像链路经由单一中继网关转发至预览版图像服务，网关侧存在单并发锁（同一时间仅允许 1 个图像任务，其余立即 `429`），全站吞吐上限约 **1 次/分钟**。
  2. 带参考图的正式整包（`POST /images/edits`）普遍耗时 **55~75 秒**，且上游 `503 Service Unavailable` 偶发频率高；适配器 `src/lib/ai/openai-relay.ts` 收到普通 `503` 后直接中止并走退款流程，缺少多 Provider / 多 Key / 备用模型路由容灾。
  3. 当上游遇到通用 `400/422`（非明确字段名报错）时，`tryImagesEndpoint` 仍存在逐项剥离 `image[]` / `quality` / `output_format` / `background` 的级联尝试路径，极端情况下会造成重复上游调用与长尾等待。
- **待优化项**：
  - [ ] **OPT-01：接入稳定可并发的正式图像 API 与多 Provider 路由**
    - 支持配置主/备 Provider（或多个 API Key 池 / 模型池），针对整包（2K/1536）、试妆（1K）与商店物料（1K）独立路由。
    - 解除单并发瓶颈，目标支持 ≥10 路并发生图且 `503` 自动切换备用通道或受控退避重试（需配合总时间预算控制，避免重演 4 分钟死等）。
  - [ ] **OPT-02：收紧 `openai-relay.ts` 参数协商与结果图完整性校验**
    - 严格区分「生成 POST 失败」与「成品 URL GET 下载失败」，避免生成成功后因下载错误触发重复扣费生图。
    - 在 `validateAndDetectImageMime` 中强制魔数校验并解析 PNG `IHDR` / WebP `VP8X` / JPEG `SOF` 真实宽高及尾部完整性，拦截 `1×1` 占位图与截断字节流后再落盘 R2 与提交 `COMPLETED`。
    - 完善结构化观测日志：统一记录 `packId`、`cf-ray`、供应商请求 ID（含 `x-github-request-id` / `x-request-id`）、上游原始状态码与各阶段耗时（失败分支同样记录）。

### 2.2 同步 HTTP 长连接挂起与缺少后台队列/巡检
- **现状问题**：
  1. 受 Cloudflare Workers Free（CPU 上限 10ms、`waitUntil/after` 仅在响应后存活 30 秒）限制，`POST /api/packs`（`src/app/api/packs/route.ts`）必须让浏览器保持单个 HTTP 连接打开最长 **5 分钟** 等待整包生图完成。
  2. 移动端切后台、锁屏或弱网切换 Wi-Fi/5G 时极易断连；虽已有 `clientRequestId` 幂等与前端轮询兜底，但底层任务仍依附于原 HTTP 请求生命周期。
  3. 超过 `STALE_PACK_MS`（6 分钟）的孤儿 `PENDING/PROCESSING` 任务目前仅在用户再次访问列表/详情或重提同请求 ID 时**被动退款**；`wrangler.jsonc` 尚未配置 Cron Trigger 定时巡检。
  4. `POST /api/packs` 异常清理分支在“Neon HTTP 事务已提交 `COMPLETED` 但响应丢包/中止导致未置 `completedPersisted = true`”的极窄窗口中，仍可能先删 R2 母图而退款跳过，留下已扣费但母图 404 的损坏记录。
- **待优化项**：
  - [ ] **OPT-03：修复 `POST /api/packs` 异常清理前终态回查**
    - 在 `catch` 分支准备删除 `uploadedMasterUrl` 前，先向 DB 回查该 `packId` 的真实 `status`；若已为 `COMPLETED` 则严禁删除 R2 母图并直接返回完成态。
  - [ ] **OPT-04：引入 Cloudflare Workers Paid + 异步任务队列（Queues）与 Cron 巡检**
    - 将长耗时整包生图从同步 HTTP 请求解耦为 `POST /api/packs` 秒级入队（返回 `202 Accepted` + `packId`）→ Queue Consumer 后台执行 → 前端 SSE/轮询拉取真实阶段进度（替代当前 `GenerationProgressCard` 的纯本地时间估算）。
    - 新增 Cloudflare Cron Trigger（通过 `mode=full` 审批流程发布基础设施变更），定时扫描并自动退款超过阈值的孤儿 `PENDING/PROCESSING` 任务，并统一业务侧（6 分钟）与后台（10 分钟）的 `STUCK` 阈值口径。

---

## 3. P1 — 核心产品闭环与复购体验瓶颈（决定留存与转化）

对应 [`docs/GENERATION_FLOW_OPTIMIZATION.md`](./GENERATION_FLOW_OPTIMIZATION.md) 中尚未落地的 **Phase 2 / Phase 3**，核心目标是把“抽盲盒一次走人”升级为“可控微调 + 资产复利”。

### 3.1 成图后缺少「单格局部 AI 重绘」
- **现状问题**：
  - `src/components/exporter/StickerPolishModal.tsx` 当前仅支持缩放、平移、抠图容差、白边、矢量字幕和设为封面/图标，**不支持对单个瑕疵格发起 AI 重绘**。
  - 4×4（16 格）里若出现 1~2 格多指、崩脸、动作错位或错别字，用户只能手动放弃该格或花 15 积分整套重抽。
- **待优化项**：
  - [ ] **OPT-05：实现单格定向重绘（`cellOverrides` 非破坏性合并）**
    - 扩展 `sticker_packs.cell_overrides` JSONB 列，新增 `POST /api/packs/[id]/cells/[index]/regenerate`（原子扣 2 积分 + 失败自动退款 + `clientRequestId` 幂等）。
    - 以锁定定妆图 + 原母图/相邻满意格为参考生成 1K 单格图，存入 `packs/{userId}/{packId}/cells/{index}_v{n}.webp`。
    - 在 `sticker-processor.ts` 接入 `cellImageOverrides` 与原格一键对比/撤回，不破坏原有排序、抠图与投稿打包配置。

### 3.2 角色未资产化沉淀，且 `looks/` 对象存在 R2 存储泄漏
- **现状问题**：
  1. 数据库 `src/db/schema.ts` 仅有 `sticker_packs`，没有独立的 `characters` 与 `character_looks` 表；试妆结果仅暂存在浏览器草稿和 `looks/{userId}/{lookId}/sheet.*` 路径下。
  2. 用户做完一套表情包后无法直接从「我的角色库」一键续画节日套/职场套/换画风，只能翻历史作品点 Remix，导致高留存价值无法沉淀。
  3. **R2 泄漏**：`POST /api/characters/explore` 每次试妆都会写入 `looks/`，但无论是重试覆盖、放弃草稿还是 `DELETE /api/packs/[id]`（仅过滤 `refs/` 前缀）都从不清理 `looks/` 对象；且重试同 `clientRequestId` 仅返回 `409 DUPLICATE_REQUEST` 而无法重放已生成的试妆图 URL。
- **待优化项**：
  - [ ] **OPT-06：上线「我的角色库（Character DNA Vault）」与结构化外观卡**
    - 增量新增 `characters`（持久化锁定定妆图 `characters/{userId}/{charId}/anchor.webp` + 可编辑 `visual_spec` + 绑定画风）与 `character_looks` 表。
    - 升级 `enhancer.ts` 的黑盒改写为可见、可点击编辑的「角色外观特征卡（`POST /api/characters/analyze`）」，在 Studio 顶部提供「从我的角色继续创作」入口。
  - [ ] **OPT-07：治理 `looks/` 生命周期与试妆/物料幂等重放**
    - 为 `looks/*` 前缀配置 Cloudflare R2 生命周期自动过期规则（如 14 天清理未锁定临时试妆图），并更新 `DELETE /api/packs/[id]` 与 `scripts/audit-r2-storage.mjs` 纳入 `looks/` 统计与清理。
    - 优化 `POST /api/characters/explore` 与 `POST /api/packs/[id]/assets` 在命中相同 `clientRequestId` 时的行为：若对应 R2 产物已落盘则直接重放签名 URL，避免断网重试被 `409` 卡死。

### 3.3 AI 绘字与端侧零错字矢量字幕割裂
- **现状问题**：
  - Studio 目前默认让 AI 直接把文字画进图里，而 `PackExporter` 又独立提供前端矢量字幕层；一旦 AI 把繁中、日韩、阿拉伯语、印地语或复杂汉字画歪，导出页叠矢量字也无法盖住原错误像素。
- **待优化项**：
  - [ ] **OPT-08：打通「纯无字出图 + 零错字矢量排版」双轨模式**
    - 在 Studio 配文配置中显式提供模式切换：`AI 原生手绘字` vs `纯图 + 零错字矢量字（生图时下发 captionMode=none 并预留底部 18% 留白区）`。
    - 生成完成后自动将用户在 Studio 填写的配文与所选字体同步带入 `PackExporter` 的矢量字幕层，支持生成后零成本无限改文案/改配色。
  - [ ] **OPT-09：修复 AI 主题规划器丢弃英文 `pose` 问题**
    - 修复 `src/lib/prompt/theme-planner.ts` 中 `parseThemePlanResponse` 用非英语界面 `action` 覆盖模型输出的英文 `pose` 的缺陷，分离「UI 展示用本地化动作」与「送入生图 Prompt 的英文视觉动作」，提升 11 个非英语市场的动作还原度。

---

## 4. P1/P2 — 商业化、获客漏斗与分布式防刷瓶颈（决定能否起量变现）

### 4.1 获客门槛与本土化登录/支付缺口
- **现状问题**：
  1. `src/lib/access-control.ts` 默认处于 2 账号白名单模式，且全站仅开放 **Google OAuth**（`src/lib/auth.ts` 已禁用邮箱密码）。海外推广前须验证公测放量配置，而面向国内重度微信表情投稿用户时，纯 Google 登录与 USD 信用卡结算形成硬转化壁垒。
  2. 支付目前仅有 Stripe 一次性 USD 积分包（`src/lib/payment/stripe.ts`），无高毛利复购产品形态（如 Creator Pro 订阅、实体 POD 贴纸页/亚克力挂件）及公开分享裂变链路。
  3. Stripe Webhook 虽已支持 `async_payment_succeeded` 与 `expired`（`#99`），但仍缺少 `async_payment_failed`、退款（`charge.refunded`）与争议（`charge.dispute.created`）事件的自动冲正/冻结账务闭环，以及“渠道事件收件箱去重 + 次日对账脚本”。
- **待优化项**：
  - [ ] **OPT-10：补齐支付事件全闭环与对账能力**
    - 补齐 `checkout.session.async_payment_failed`、退款与拒付事件处理；增加支付事件幂等收件箱与自动对账脚本；修复 `POST /api/billing/checkout` 在创建 Stripe Session 后回写 `externalId` 瞬时失败误将订单置 `FAILED` 的边界情况。
    - 按 [`docs/DESIGN.md`](./DESIGN.md#72-现有-stripe-支付闭环与海内外支付扩展方案) 第 7.2 节选路，在合规主体就绪后优先通过 Stripe 动态支付方式扩展本地钱包（Apple Pay / Google Pay / 获批市场 Alipay & WeChat Pay），按需规划面向大陆用户的邮箱 OTP / 微信登录方案。
  - [ ] **OPT-11：补齐低摩擦体验与社交裂变增长闭环**
    - 引入「作品公开分享页 / 广场 + 用我的照片一键拍同款（Remix）」低成本获客飞轮，提升自然流量转化并降低买量 CAC 依赖。
    - 验证高复购商业形态：Creator Pro 订阅（含月度积分 + 角色库 + 单格重绘优惠）或宠物/情侣实体贴纸 POD 对接。

### 4.2 跨节点分布式限流缺失
- **现状问题**：
  - `src/lib/studio-request.ts` 中的 `checkUserRateLimit` 使用单 Worker Isolate 内存 `Map`（`rateLimitBuckets`），在多节点边缘调度或 Isolate 回收下会重置，无法真正拦截分布式刷接口行为（尤其是零积分但消耗外部付费 LLM 额度的 `POST /api/themes/plan` 与 `POST /api/uploads/presign`）。
- **待优化项**：
  - [ ] **OPT-12：将高成本 API 限流升级为边缘全局限流**
    - 接入 Cloudflare Rate Limiting Binding / Durable Object 计数器，按 `userId` + `IP` 对 `/api/themes/plan`、`/api/uploads/presign`、`/api/characters/explore`、`/api/packs` 实施跨节点日/分钟额度控制与并发上限保护。

---

## 5. P2 — 客户端主线程与服务端数据可扩展性瓶颈

### 5.1 浏览器主线程图像处理阻塞（移动端重点风险）
- **现状问题**：
  - 端侧切图引擎（`src/lib/slicer/sticker-processor.ts` 2964 行 + `src/lib/slicer/matte.ts` 1220 行 + `src/lib/slicer/store-assets.ts` 913 行）涵盖防溢色智能切缝、覆盖率透明抠图、四连通文字孔洞与肢体负空间拓扑分析、2D EDT 抗锯齿白边、预乘 Alpha 渐进下采样及二分体积 PNG/WebP 编码，**全部运行在浏览器 UI 主线程**。
  - 在中低端手机或 iOS Safari 上处理 4×4 高分辨率母图、拖动滑块调参或一键打包 16 张微信投稿包（含主图 + 缩略图 + 封面/图标/横幅/赞赏图）时，容易引起页面卡顿、掉帧乃至内存峰值触发页面重载。
- **待优化项**：
  - [ ] **OPT-13：建立移动端切图性能基准并将重计算迁入 Web Worker**
    - 基于固定 1536×1536 / 2048×2048 4×4 样本建立 Playwright 移动端 CPU 4× 节流性能回归基线（记录首切耗时、调参重绘 P95、ZIP 打包峰值内存）。
    - 将 `matte.ts` 像素运算、2D EDT 距离场与 `png-encoder.ts` 量化编码迁移至 `Web Worker` + `OffscreenCanvas`（带主线程降级兼容），释放 UI 渲染线程。

### 5.2 数据库查询可扩展性与历史表膨胀
- **现状问题**：
  1. `src/lib/admin-service.ts` 中的 `listAdminUsers`（约 476–561 行）在分页查询或按邮箱精确检索单人时，仍先通过 6 个 CTE 对全库 `session`、`account`、`sticker_packs`、`credit_ledger`、`payment_orders` 做无条件下推的全表分组聚合，数据量增长后将出现显著慢查询。
  2. `src/lib/auth.ts` 开启 `storeStateStrategy: "database"`，但全项目无过期 `verification` 与过期 `session` 清理机制，表体积与索引开销会持续增长。
  3. `src/db/schema.ts` 中 `credit_packages` 表长期悬空未使用（运行时完全读 `src/config/pricing.ts`）；`verification.identifier`、`(account.provider_id, account.account_id)` 缺少辅助索引。
  4. 用户态敏感 GET 接口（`GET /api/credits`、`GET /api/packs`、`GET /api/packs/[id]`、`GET /api/packs/[id]/assets`）缺少显式 `Cache-Control: private, no-store` 响应头。
- **待优化项**：
  - [ ] **OPT-14：重构管理后台查询并增加定期数据治理**
    - 重写 `listAdminUsers`：先对 `user` 做过滤/排序/分页拿到当前页 `user_id` 集合（或按排序字段走轻量索引），再仅针对该页用户做统计聚合。
    - 借助 Cron 定期清理过期 `verification` 和历史过期 `session` 记录；明确移除或同步废弃的 `credit_packages` 表。
    - 为所有用户态敏感 GET API 统一附加 `Cache-Control: private, no-store`。

---

## 6. P2/P3 — 工程债、代码巨石与边界一致性缺口

### 6.1 超级巨石文件拆分与模块化重构
当前代码高度集中在极少数大文件中（统计自 `main` @ `2aa23d3`），显著抬高理解成本、Review 难度与合并冲突率：

| 文件 | 当前行数 | 体积 | 建议拆分方向 |
| :--- | ---: | ---: | :--- |
| `src/config/themes.ts` | 3,843 行 | 175.9 KB | 按主题分类拆分数据 JSON/TS 模块，逻辑函数与主题静态数据分离 |
| `src/components/studio/StudioWorkspace.tsx` | 3,648 行 | 148.5 KB | 按步骤与状态域拆为 `useStudioDraft` / `useGenerationJob` Hooks + `StepCharacter` / `StepThemeSlots` / `StepGenerate` 子组件 |
| `src/lib/slicer/sticker-processor.ts` | 2,964 行 | 105.9 KB | 拆分为 `cutout-cache.ts`、`smart-seam.ts`、`border-edt.ts`、`caption-overlay.ts`、`zip-exporter.ts` |
| `src/components/exporter/PackExporter.tsx` | 1,874 行 | 86.3 KB | 拆出预览画布网格、切图控制条、拖拽排序 Hook、商店模式工具条 |
| `src/components/exporter/StoreAssetWorkshop.tsx` | 1,470 行 | 63.5 KB | 按平台物料卡片（封面/图标/横幅/赞赏图）与 AI 生成表单拆分 |
| `src/lib/admin-service.ts` | 1,284 行 | 41.9 KB | 按 `overview` / `users` / `packs` / `billing` 拆分为 4 个独立服务模块 |
| `src/lib/ai/openai-relay.ts` | 1,272 行 | 47.5 KB | 拆出 `image-validator.ts`、`relay-capabilities.ts`、`ssrf-guard.ts`、端点适配层 |

- **待优化项**：
  - [ ] **OPT-15：渐进式拆分 Top 5 巨石文件**（优先从 `StudioWorkspace.tsx` 与 `sticker-processor.ts` 入手，保持现有单测与 Playwright E2E 零行为回归）。

### 6.2 工程门禁、翻译维护与数据完整性细节
- **现状问题**：
  1. `package.json` 定义了 `"lint": "next lint"`，但仓库未安装 ESLint 及配置，无 TTY 环境下直接失败，且 `.github/workflows/sticker-quality.yml` 与 `deploy.yml` 未接入 Lint 门禁。
  2. 12 份语言包（`src/messages/*.json`）各自约 1,980 行，每次新增 UI 文案都需人工维护 12 个文件，缺乏自动提取/差异校验脚本。
  3. 参考图去重键 `refs/${userId}/${sha256}.${ext}` 在 `cloudflare/media.js` 已校验图像魔数（`#99`），但仍未校验上传字节的真实 SHA-256 是否与 URL 中的 `sha256` 一致，且本地开发路由 `src/app/media/[...path]/route.ts` 需与边缘 `cloudflare/media.js` 保持完全一致的校验逻辑。
  4. `drizzle/20261209_ledger_uniqueness_and_indexes.sql` 属于手工参考 SQL，需确保线上 Neon 数据库已执行并验证索引/约束生效，同时建立可审计的数据库 Schema 变更核验清单（遵循不将迁移放入自动 deploy 工作流的红线）。
- **待优化项**：
  - [ ] **OPT-16：补齐 ESLint 配置并接入 PR 质量门禁**
    - 安装并配置 ESLint（Flat Config + Next/React Hooks/TypeScript 规则），确保 `npm run lint` 零错误并在 `sticker-quality.yml` 中作为必过项。
  - [ ] **OPT-17：加强参考图摘要校验与本地/边缘行为一致**
    - 在 `cloudflare/media.js` PUT 写入 R2 时，当键名使用 SHA-256 哈希时同步向 R2 传递 `sha256` 校验参数，防止伪造摘要污染不可变去重键；对齐本地开发 `/media` 路由校验逻辑。
  - [ ] **OPT-18：确认线上数据库约束落地并补齐 i18n 辅助工具**
    - 在 Neon 生产库核验 `20261209_ledger_uniqueness_and_indexes.sql` 已安全应用（含 `credit_wallets_balance_non_negative` 与 `credit_ledger_user_type_ref_uidx`）。
    - 提供 CLI 脚本自动扫描新增 `copy("...")` 词条、检测 12 语缺漏/废弃 key，降低多语言迭代成本。

---

## 7. 分阶段推进建议与验收基线

建议按 **“先扛并发与稳交付 → 再提留存与客单 → 后做架构提效”** 三个波次推进，每波次独立验收、独立灰度：

| 波次 | 目标 | 纳入编号 | 核心退出/验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1：公测稳态（放量前置）** | 消灭单并发与长连接故障，可安全开放白名单 | `OPT-01`、`OPT-02`、`OPT-03`、`OPT-04`、`OPT-12`、`OPT-18` | 10 并发整包压测无网关单锁 429；整包 P95 成功率 ≥95%；断连后后台可完成并可找回；孤儿任务 Cron 自动退款；线上账本唯一约束生效 |
| **Wave 2：体验与增长闭环** | 解决一格崩坏与一次流失，打开变现与自然增长 | `OPT-05`、`OPT-06`、`OPT-07`、`OPT-08`、`OPT-09`、`OPT-10`、`OPT-11` | 支持单格 AI 重绘与撤回；角色库跨套复用可用；纯图+矢量字链路打通；`looks/` 有生命周期回收；支付异步/退款/争议全闭环 |
| **Wave 3：性能与工程提效** | 提升移动端流畅度与团队长期迭代效率 | `OPT-13`、`OPT-14`、`OPT-15`、`OPT-16`、`OPT-17` | 移动端 4×4 切图/导出主线程不卡顿（Web Worker 卸载）；管理后台用户分页查询无全库聚合；`npm run lint` 接入 CI；核心巨石文件完成模块化拆分 |
