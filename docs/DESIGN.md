# 贴纸酱 StickerJam — 产品需求设计、技术架构与运维总览（DESIGN）

> 本文档是 **贴纸酱 StickerJam**（`https://sticker.jeremyxie.com`）的单一权威设计文档，完整汇总产品需求定义、内容与全球本土化策略、系统架构、数据库与原子事务、AI 生图与私有 R2 存储、浏览器端切图与透明抠图引擎、防刷与海内外支付、本地开发测试、Cloudflare 生产发布与回滚手册，以及长期战略路线图。

## 目录

- [1. 产品需求设计、业务边界与内容体系](#1-产品需求设计业务边界与内容体系)
- [2. 全球化、12 语言架构与区域市场本土化设计](#2-全球化12-语言架构与区域市场本土化设计)
- [3. 系统架构、边缘路由与代码组织](#3-系统架构边缘路由与代码组织)
- [4. 数据模型与原子积分/订单事务实现](#4-数据模型与原子积分订单事务实现)
- [5. AI 生图、提示词工程与私有 R2 存储管线](#5-ai-生图提示词工程与私有-r2-存储管线)
- [6. 浏览器端切图、透明抠图与多平台投稿导出引擎](#6-浏览器端切图透明抠图与多平台投稿导出引擎)
- [7. 认证、防刷风控与海内外支付体系](#7-认证防刷风控与海内外支付体系)
- [8. 外部资源配置、本地开发与质量验收测试](#8-外部资源配置本地开发与质量验收测试)
- [9. Cloudflare 生产发布、验收与回滚手册](#9-cloudflare-生产发布验收与回滚手册)
- [10. 商业模式、竞争护城河与长期演进路线图](#10-商业模式竞争护城河与长期演进路线图)

---

## 1. 产品需求设计、业务边界与内容体系

### 1.1 产品定位与核心用户旅程

StickerJam 是面向个人消费者与跨平台贴纸创作者的 AI 表情包创作 SaaS，核心闭环为：

1. **匿名浏览与登录转化**：游客可在首页浏览 18 种画风预览、示例效果与定价；点击创作或登录后进入 Studio 工作台。当前唯一登录方式为 **Google OAuth**（邮箱密码接口已关闭）。
2. **Studio 创作配置（`src/components/studio/StudioWorkspace.tsx`）**：
   - 标题区的积分余额和登录入口随可用宽度换行。余额数字保持在同一行，在从右向左排版的界面中仍按从左到右的顺序显示。
   - 进度栏按可用宽度和字号排列三个步骤。空间较小时将编号放在名称上方，再窄时每个步骤独占一行。步骤名称和显示的辅助说明均可换行。
   - 底部操作栏只在工作台内吸附，滚至页脚时不会盖住链接。可用宽度或视口高度不足时，操作栏随页面滚动。长按钮文案和费用可换行。
   - 在工作台用 Tab 或 Shift+Tab 移动焦点时，按导航和底栏的实际位置为控件与焦点框留出空间。已经完整可见的控件不触发额外滚动，弹窗自行管理内部焦点。
   - 未填写角色或照片仍在上传时，尝试进入后续步骤会停留在当前步骤并聚焦提示。重复尝试会重新显示提示。补充描述或照片后清除缺少角色的提示，最后一张照片结束上传或被移除后清除上传中的提示。提示消失时，若焦点仍在提示区内，将焦点移到照片用途或添加照片按钮。已移到其他控件的焦点保持不变。
   - 第二、三步的角色摘要在窄屏下限制缩略图和徽标的占位，保留画风、锁定与折抵信息。编辑和试画操作可独占一行，试画价格的数字保持在一起。单行摘要按描述本身的文字方向保留开头，返回第一步可查看全文。
   - 在第三步尝试生成时，访客会看到带登录入口的提示。自定义主题未填完时，提示会显示剩余空格数。重复尝试会聚焦对应提示，编辑中的数量变化不会抢走焦点。补齐空格或离开第三步后清除提示。
   - 上传 **0~4 张参考图**（支持标注用途：`character` 主角人像 / `pet` 萌宠 / `outfit` 服装穿搭 / `prop` 道具配饰），或纯文字描述角色（≤600 字符）。工作台根据可用宽度和字号并排或上下排列照片和描述。照片用途选择框按选项宽度留位，照片数和字数各自保持在一行。
   - 第一步的画风卡片和预览图使用当前语言的画风名，说明文字作为卡片的辅助描述。分类和画风分别标明选中状态，切换分类时保留已选画风。
   - 选择 **18 种锁定画风**、**3×3（9 张）或 4×4（16 张）宫格**、**24 套预设主题或自定义主题**、**配文模式（12 种语言或无字模式 `none`）**。
   - 有试画抵扣时，宫格按钮保留划线原价。按钮的无障碍名称只包含应付积分，描述单独说明该规格的实际抵扣额，避免把两个金额连读为一个数字。
   - 宫格选项与字幕字体按可用宽度和字号调整列数，显示当前选中项。字幕语言保留原生选择菜单，当前语言、字体样例、名称和说明可换行。
   - 支持单格自定义动作（≤60 字符）、自定义配文（≤24 个可见字符 / grapheme clusters）、3 组动作变体轮换、跨主题单格替换、随机混搭、批量粘贴动作清单，以及基于 LLM 的 **AI 主题一键策划**（`POST /api/themes/plan`）。
   - 从动作库替换单格时，后台刷新积分不会清空搜索词或改变“同时更新配文”的选择。关闭动作库后重新打开会恢复默认搜索和选项。
   - 动作库和单格精修共用原生模态对话框。打开时焦点分别落到搜索框和关闭按钮，后台页面暂时不能操作或滚动。由浏览器处理输入法和 Esc，关闭后焦点回到原来的入口。精修窗口和按钮获得焦点时，可用左右方向键按导出顺序切换贴纸。输入框、滑块、底色下拉框、文件滚动区、输入法和带修饰键的快捷操作保留原有按键行为。
   - 工作台保留 16 格草稿。AI 策划按当前 3×3 或 4×4 发起；同一主题下，策划、粘贴、补空、清空、混搭、轮换和重置只改当前可见的 9 或 16 格。切回 4×4 时第 10–16 格保留原编辑。策划期间更改输入会取消旧结果，残缺结果不覆盖草稿。
   - 自定义主题的创意、语气、批量粘贴原文和展开状态随当前草稿保存。刷新只恢复编辑内容，不会自动发起 AI 策划或将粘贴内容写入格子。新建 Remix 不沿用上个项目的策划输入。
   - 试画、微调和整套生成提交当前编辑者的 `expectedUserId`。服务端核对最新会话，换号时在查重、读取素材和扣款之前返回 `409 ACCOUNT_CHANGED`。工作台保留原账号草稿，清空过期余额并提示刷新，不自动重提。旧客户端可省略该字段，作者和扣款账号始终来自服务端会话。
   - 退出、换号或离开工作台时取消原编辑器的参考图上传，停止后续提交。已发出的付费请求沿用各自的超时和按原账号找回机制，离开页面不表示订单已取消或积分已退回。
   - 照片、定妆锁定及微调底图共用上传流程，预签和上传共限 60 秒。只有预签明确返回 `alreadyExists: true` 才可省略 PUT。上传成功或媒体 Worker 确认文件已存在（409）后，引用才可入稿和提交。上传失败的照片暂留在当前页面，生成前会先重试上传。
   - 从选中照片到确认上传前，工作台提示离开风险，刷新或关闭时请求浏览器提醒。失败的照片可单独重试或移除，重试沿用压缩后的文件和当前用途。所有照片均已上传或移除后解除这项提醒。
   - 每张参考照片的操作按当前序号分组。重试后焦点回到该照片的用途选择，移除后优先聚焦下一张，末尾则聚焦上一张。清空后回到添加照片按钮。
   - 无字模式只隐藏配文。草稿保留手写内容和上次的配文语言，重新启用时可恢复；预览和生成不使用隐藏配文或由它派生的动作。自定义主题中只有配文的格子需补选动作。显式清空、重置或替换格子仍然生效。
   - 同一标签页的 `sessionStorage` 按账号和访客分别保存草稿（`src/lib/studio-draft.ts`）。退出或切换账号时重建工作台，切回后恢复本人编辑并重新获取参考图预览。账号暂无草稿时可接续访客草稿，接续后首次成功保存才移除访客副本。直接从作品库开始 Remix 不会接续或删除访客草稿。账号已有草稿时优先恢复本人内容，访客编辑保留到下次退出。旧版共享键下的草稿按归属读取，成功保存后迁移。
   - 标签页存储暂时不可读时，工作台暂停自动保存，可重试恢复或明确选择临时草稿。临时草稿在存储恢复后仍不覆盖原稿，离开或刷新会丢失本次编辑，关闭或刷新前会请求浏览器提醒。
   - 写入失败时，工作台保留当前页面的最新编辑，显示保存失败提示和重试按钮。继续编辑会再次自动保存。刷新或关闭前会立即尝试写入，仍失败时请求浏览器提醒。访客登录提示不承诺草稿已保存。
   - 恢复草稿时按数组位置确定格子编号，保留有效的动作、配文和主动留白。残缺字段按自定义动作、所选动作库来源或当前主题补齐，保留暂时隐藏的第 10–16 格。
   - 试画结果按可用宽度和字号显示一、二或四列。每张卡片在方形预览下显示完整名称、说明和候选编号，为选中标记预留位置。切换选中项不遮挡图片或改变行高。
   - 已登录用户的定妆试画历史随同一标签页的账号草稿保存。刷新或切换语言后，进入试画步骤时只为当前版本续签、切图，切换历史版本时再加载其他图片。草稿保存原图地址、画风、所选候选和剩余抵扣信息，排除临时签名、图片内容和本地预览链接。服务端仍核验图片归属与实际抵扣资格。
   - 选图后，微调和锁定按钮在窄屏可分行显示。微调面板根据可用宽度和字号排列文字输入框与提交按钮，空间不足时将按钮放在下一行。
   - 已锁定角色的状态标记放在标题旁。卡片较窄时，画风、抵扣说明移到缩略图下方，重新试画、解除锁定与继续按钮可分别占一行。
   - 角色微调按试画版本和候选格分别保存文字、快捷选项和展开状态。切换步骤、刷新或报价变化时保留输入，恢复时不会自动提交。只有对应的新结果成功显示后才清除该次微调。Remix 不带入上一项目尚未提交的微调。
   - 第二步按面板宽度和字号并排或分行展示两种试画方式。画风名、比较清单和费用操作可换行，窄屏下登录、余额不足和试画按钮各自可占满一行。
   - 画风对比默认选好 4 种画风。手动移除后，需要选满 4 种才能付费预览，提交顺序与界面编号一致。单一画风的四格变体和单张微调不受此限制。
   - 同一草稿保留试画模式、手选画风及顺序、选择器展开状态。切步骤或刷新不会补回已移除的画风，也不会自动提交。未手选时按当前主画风推荐。新开的画风预设链接或 Remix 使用新入口的默认选择。
   - 直接完成的试画和按原请求找回的试画使用同一套切图规则。核对试画 ID 和图片路径后，按提交时选择的模式和画风切出四格对比图、四格变体或单张微调图。回执中的重复字段不会覆盖原选择。
   - 试画成功回执需要提供非负整数余额，并确认扣分与抵扣金额均等于用户提交的报价。金额或抵扣资格异常时，保留原余额，只查询这次试画的状态。查询返回的可用抵扣可以为零，例如已用于其他作品。
   - 画风、主题和 Remix 链接只在新打开时指定初始选择。同一浏览器历史条目刷新时恢复本次编辑的画风、主题、格子和步骤。退出或切换账号后，旧入口不会覆盖新身份的草稿。重新打开链接仍按链接选择。历史记录仅保存用于匹配草稿的随机标识，不添加到网址。
3. **一次成图与交付**：提交后在单次 HTTP 请求内完成积分原子预扣、AI 宫格生成与私有 R2 落盘；预扣后生成失败会尝试全额退款，结算未确认时按原请求查询状态。生成完成后由 `StudioWorkspace.tsx` 直接展示 `PackExporter.tsx`，无需经过中间页，反复切图调参不二次扣费。成功提示只确认原图已生成，并说明单张贴纸显示后可进行的操作。切图进度在画布内单独显示。原图读取失败时，即使刚进入作品也会显示重试入口。重试先读取同一作品的最新详情，再加载图片，不重新提交生成。
4. **端侧切图精修与多平台打包（`src/components/exporter/PackExporter.tsx`）**：
   - 默认原像素切格，支持一键柔边透明抠图、背景容差（0–80）、浅色材质保护、文字内部孔洞清理、像素风硬边、EDT 抗锯齿贴纸白边（0–24px）、单格平移缩放精修（`StickerPolishModal.tsx`）、矢量字幕叠加层、拖拽重排导出顺序。
   - 抠图和字幕设置根据画布工具栏的可用宽度定位。空间有限时在整行工具栏下展开，宽屏时在对应按钮下展开。字体名称可换行显示。设置按钮标明展开状态和对应面板。按 Esc 收起并将焦点还给按钮，点击外部或用 Tab 离开时收起且保留新的焦点。
   - 全局抠图和单格精修的滑块使用界面上的名称，白边读数以像素为单位，缩放和位移读数以百分比为单位。字幕输入框标明当前导出序号，投稿说明框标明对应素材。输入文字后仍可通过辅助技术识别这些字段。
   - 抠图和文字按钮用开关图标和按下状态同步显示设置。字幕样式、字体、位置和预览背景各自标明当前选项。画布和精修窗口共用预览背景，检查实际编码文件时只显示独立的成品底色选择，返回预览后保留原选择。
   - 内置 8 大平台投稿规格检查与一键 ZIP 打包，以及按需付费生成的 AI 投稿辅助物料（封面、详情页横幅、聊天图标，`StoreAssetWorkshop.tsx`）。
5. **个人作品库与同款复用（`src/components/packs/PacksGallery.tsx`）**：支持服务端关键词搜索、状态筛选、游标分页、私有 WebP 缩略图加速加载、重新导出、删除（存储优先可重试）以及一键 **Remix（沿用同角色与配置再创作）**。
   - 同一账号刷新会话时保留搜索和筛选。退出或切换账号时取消旧列表、删除和 Remix 请求，清空筛选、分页与确认状态。新账号从无筛选的第一页开始。
   - Remix 从目标作品读取角色、参考图、文案和动作，保存为第 3 步的整套编辑草稿。即使保存后跳转中断，重新打开工作台也能从第 3 步继续。同时保留当前账号在本标签页中的付费角色历史、选中项、待确认收据与未用抵扣。打开角色步骤才按需加载历史预览，抵扣资格仍以服务端流水为准。

### 1.2 静态宫格与端侧剧情动图

**一次生图，每格仍是可单独使用的静态贴纸。** 服务端根据已校验的主题 ID 提示模型按顺序设计独立表情，不要求逐帧绘制，也不让模型绘制转场或分格线。沿用原有的 `themeId`、动作快照和按宫格扣费流程，不新增动画资源存储或计费接口。

- **分组**：创作和导出共用 `src/lib/stories.ts`，按展示顺序从左到右跨行分组。反转每 2 张一组（9 / 16 张生成 4 / 8 个 GIF），漫画每 3 张一组（3 / 5 个 GIF）。不足一组不补帧，全部原贴纸仍可静态导出。
- **加载时的布局**：打开作品时按宫格数量先排好剧情分组，并为母图和单格尺寸预留位置。首批贴纸和 GIF 预览就绪时，已打开的抠图和字幕设置保持原位。预览和下载使用实际切片，按当前排序取帧。
- **合成**：`StoryWorkshop.tsx` 为剧情主题自动打开，旧作品可手动切换。`src/lib/slicer/story-gif.ts` 按需加载，复用精修、抠图和字幕参数，采用共享调色板与独立透明索引，把斜角卷页或漫画切镜和冲击线编码为 `240×240` 循环 GIF。预览和单张下载共用同一 Blob；批量按组依次编码打包。排序或精修改变时取消旧合成并释放预览 URL。聊天动图不作为商店投稿素材。

不恢复旧版 AI 逐帧动图主题，原因如下：

- **经济与延迟代价过高**：Sprite Sheet 动图按 8/16 帧生成时单张成本为静态贴纸的 4×–16×（16 张流畅 8 帧微信专辑需串行 8 次 4×4 调用、耗费 120 积分与 4–8 分钟等待，移动端极易断连且跨批画风/角色漂移）。
- **底层模型上限**：静态文生图模型缺乏时序注意力（Temporal Attention），极易出现换脸、多指与重心跳动，迫使导出端堆叠 5,000+ 行稳像/配准/回程采样代码兜底。
- **未来真动图演进路径**：若未来商业化需要高质量真动图，将采用 **「静态成套定稿 → 选中最满意的 1~3 张静态单图 → 轻量图生视频（I2V 首尾同帧无缝循环）抽帧导出」** 的高毛利加购形态（Upsell），彻底消灭盲抽风险并保证 100% 角色一致。

### 1.3 限定内容体系（Config-Driven）

#### 18 种精选画风（`src/config/styles.ts`）

所有预览图均为优化后的 WebP 资源（`public/styles/*.webp`），默认生成兜底画风 ID 为 `chibi-handdrawn`（展示排序与区域默认由 `src/config/markets.ts` 驱动）：

| ID | 中文名 | 英文名 | 预览图资源 |
| :--- | :--- | :--- | :--- |
| `doodle-meme` | 魔性简笔画 | Meme Doodle | `/styles/doodle-meme.webp` |
| `chibi-handdrawn` | 日系 Q 版手绘 | Chibi Hand-Drawn | `/styles/chibi-handdrawn.webp` |
| `flat-vector` | 扁平矢量贴纸 | Flat Vector Sticker | `/styles/flat-vector.webp` |
| `photo-cutout` | 写实照片抠图 | Photo Cutout | `/styles/photo-cutout.webp` |
| `american-bold` | 美式粗线条卡通 | Retro Bold Cartoon | `/styles/american-bold.webp` |
| `3d-blindbox` | 3D 盲盒粘土 | 3D Blind Box Clay | `/styles/3d-blindbox.webp` |
| `plush-felt` | 羊毛毡毛绒 | Cozy Wool Felt | `/styles/plush-felt.webp` |
| `anime-cel` | 日系动漫赛璐璐 | Anime Cel-Shaded | `/styles/anime-cel.webp` |
| `paper-collage` | 立体纸艺拼贴 | Paper Collage | `/styles/paper-collage.webp` |
| `monochrome-manga` | 黑白漫画网点 | Monochrome Manga | `/styles/monochrome-manga.webp` |
| `watercolor-cute` | 治愈水彩插画 | Soft Watercolor | `/styles/watercolor-cute.webp` |
| `pixel-retro` | 复古像素风 | Retro Pixel Art | `/styles/pixel-retro.webp` |
| `guochao-ink` | 国潮水墨萌趣 | Guochao Ink Cute | `/styles/guochao-ink.webp` |
| `crayon-storybook` | 童趣蜡笔涂鸦 | Crayon Storybook | `/styles/crayon-storybook.webp` |
| `embroidered-patch` | 精致刺绣布贴 | Embroidered Patch | `/styles/embroidered-patch.webp` |
| `y2k-glossy` | Y2K 糖果果冻 | Y2K Glossy Jelly | `/styles/y2k-glossy.webp` |
| `retro-woodcut` | 复古木刻版画 | Retro Woodcut | `/styles/retro-woodcut.webp` |
| `low-poly-3d` | 低多边形 3D | Low-Poly 3D | `/styles/low-poly-3d.webp` |

#### 24 套预设主题与自定义主题（`src/config/themes.ts`）

分为 7 大分类（`story` / `regional` / `daily-chat` / `care` / `work-study` / `relationships` / `lifestyle`），每套固定包含 **16 个槽位 × 3 组差异化中英文动作变体**（3×3 取前 9 格，4×4 取全部 16 格），另内置 `custom` 自定义主题模式：

- **剧情动图套组（2 套）**：`story-flip`、`story-comic`。

- **通用场景套组（15 套）**：`daily-essentials`、`meme-chaos`、`polite-etiquette`、`reaction-faces`、`family-check-in`、`comfort-cheer`、`office-worker`、`student-study`、`gamer-squad`、`couple-love`、`bestie-vibes`、`cute-pet`、`foodie-life`、`chill-sloth`、`festive-celebration`。
- **区域原生套组（7 套）**：`en-reaction-memes`、`ja-keigo-daily`、`ko-k-meme`、`zh-tw-sassy`、`latam-zoeira`、`warm-hospitality-festive`、`euro-dry-wit`。

#### 主题选型依据（2026-12-18）

公开资料里的发送行为、搜索量和问卷结果不能合并成全球排名，也不代表 StickerJam 用户的选择。以下按聊天用途补缺，不调整各市场的默认主题或画风。

| 公开信号 | 现有覆盖与决策 |
| :--- | :--- |
| [LINE 对日、台、泰、印尼 2025 年使用情况的总结](https://www.lycorp.co.jp/ja/story/20260717/line15th_stamp.html)：共同特点是日常好用、情绪易读、角色熟悉。日本用户尤其喜欢微妙的表情反应。 | 日常通用、礼貌客套、萌宠和本地热梗已覆盖常见用途，角色由用户自选，不再增加近义问候包。 |
| [西语 WhatsApp 贴纸研究](https://benjamins.com/online/prag/articles/prag.24063.lin/print)：作者收集的 1,450 张贴纸中，852 张（58.76%）只有图像。此为样本构成，不是发送占比。 | 「聊天斗图」新增 `reaction-faces`，用眼神、眉毛和嘴形区分反应。服务端按主题指定脸部特写；配文可关闭，不改变用户原有选择。 |
| [LINE 台湾 2026 年发送数据](https://www.linecorp.com/tw/pr/news/2026/1201)：年轻用户偏好少字接梗，另有大笑、确认及致谢等常用回复。台风假公告当天，贴图也用于提醒亲友、祈愿平安。 | 新增「亲友关怀」分类，`family-check-in` 将报平安延伸到日常出行和吃饭，把「到家了吗 / 平安到家」「吃了吗 / 吃过啦」放进前 9 格。日常问答是产品假设，并非榜单名次。 |
| [LINE 泰国 2026 年披露的搜索数据](https://linenewsroom.com/press-release/line-stickers-webtoon-joined-panel-tcex2026)：前十个关键词合计搜索超过 80 亿次，报道举例包括谢谢、收到、加油等。[英语 Messenger 用户研究](https://academic.oup.com/jcmc/article/25/3/217/5850044)发现，相比 emoji，贴纸更常发给关系亲近的人。 | 原有「抱抱」「加油」分散在情侣和职场场景。「亲友关怀」中的 `comfort-cheer` 提供非恋爱语境下的倾听、陪伴和鼓励，例如「你说我听」「为你骄傲」。 |

后续可按同一观察窗口比较各主题的成功生成用户数和重复创作比例，再决定是否调整推荐位。管理页的 `topThemes` 是累计创建量前八，包含未成功的记录，不能直接作为复用率或聊天发送量。

### 1.4 积分与定价规则（`src/config/pricing.ts`）

- 导航栏、Studio 和定价页按当前账号共用余额。余额须为非负安全整数，零表示已用完，未知时不据此禁用生成。余额无效的摘要不会更新缓存、报价或管理入口。定价页只接受正整数报价。
- 摘要和定价页完整响应按同一账号同步余额、报价和管理入口显示状态。两次读取重叠时，只有同条 SQL 返回的数据库读取时间 `readAtMicros` 较新的响应才能覆盖已收到的结果。退出、换号和交易直接更新余额时，废弃之前启动的读取。管理接口仍在服务端独立鉴权。
- 钱包接口在摘要和完整响应中都返回当前服务端会话的 `userId`。另一个标签页换号后，如果返回的账号与界面不符，清除共享余额、报价和管理入口，定价页隐藏流水、收据和购买操作并提示刷新。只由会话切换当前用户，兼容旧版本未带账号的响应。
- 钱包读取和创建支付订单都核对当前服务端会话。摘要、查单或购买返回 401 时，清除该账号的缓存并隐藏流水、回执和购买操作，提供重新登录入口。已取消或被替代的请求不影响新会话，暂时断线或 503 不清除已核实的余额和流水。
- 定价页逐条核对流水编号、类型、整数变动、备注和日期。同一编号只显示首条有效记录。记录缺损或请求失败时提示明细未完整加载，仍可查看有效流水、独立核实的付款回执和余额。零额调整不展示，没有可见流水时隐藏标题。
- 定价页按账号和结账参数隔离积分流水、付款结果和购买状态。退出、换号或离开时终止页面的查单和结账等待，迟到的响应不得触发跳转。终止浏览器请求不会撤销服务端已创建的订单。创建结账会话时最多等待 30 秒（含响应正文），超时后提示用户手动重试，不自动发起下一笔请求。
- 收到结账地址后，跳转期间继续禁用所有套餐的购买按钮。从浏览器缓存返回时恢复操作。若跳转取消、30 秒后仍停留在原页，则提示连接失败并允许手动重试。
- 结账失败提示显示在所选套餐的购买按钮下方，并与按钮关联。仍在该操作区时恢复按钮焦点，便于键盘重试。等待期间转去其他链接或滚离购买区时，保留用户的位置。
- 付款回跳后按原订单号查单。每次读取钱包（含响应正文）最多等待 20 秒。网络失败、非成功响应或结果无法核实时可手动重查，不据此判定未到账。只有连续 15 次收到匹配订单的待付状态，才提示仍在处理。
- **一次性永不过期积分包**（当前结算币种为 USD）：
  - `pack-starter`（Starter Pack）：50 积分 / `$4.99`（约 `$1.00` / 套 3×3）
  - `pack-creator`（Creator Pack，主推）：150 积分 / `$12.99`（约 `$0.87` / 套 3×3）
  - `pack-studio`（Studio Pack）：400 积分 / `$29.99`（约 `$0.75` / 套 3×3）
- **默认消耗标准**（由服务端配置与构建变量保持一致，定价页经 `formatCreditPackageSummary` 动态换算套数与单价）：
  - 3×3 宫格生成：`CREDITS_COST_3X3`（默认 **10** 积分）
  - 4×4 宫格生成：`CREDITS_COST_4X4`（默认 **15** 积分）
  - 角色预览：`CREDITS_COST_LOOK_EXPLORE`（默认 **2** 积分）。每次付费预览的抵扣资格按 `lookId` 记录，一次生成最多使用一笔抵扣，至少扣 1 积分。作品完成后仍可重新锁定历史角色，但不可再次使用同一抵扣；其他未使用的预览仍可选。作品失败退款后保留抵扣资格，最终资格以服务端流水为准。
  - 试画查单、抵扣和草稿使用同一小写 UUID。请求中的大小写差异不影响原图、待确认记录或微调内容的匹配。账号 ID 和图片路径仍按原值严格核对。
  - 角色预览和投稿素材接口在报价过期、试画源图无法读取或预扣未成功时，按用户及本次请求对应的 `HOLD` 流水识别重复提交。已受理的同一请求即使价格变动、源图失效或余额归零也返回 `409 DUPLICATE_REQUEST`，客户端按原单查结果，不重复生成或扣分。新请求余额不足仍返回 `402 INSUFFICIENT_CREDITS`。
  - Studio 优先使用 `GET /api/credits?summary=1` 的运行时报价。角色预览和整套生成随 POST 提交按钮显示的 `expectedCreditCost`（整套为抵扣后净价，旧客户端可省略）。服务端先恢复已受理的同 ID 作品；新请求按服务端价格核算，含抵扣时在预扣的同一条 SQL 内核对净价。价格上涨、下降或抵扣失效导致净价不符时，返回 `409 CREDIT_COST_CHANGED` 和最新报价，不预扣、不建作品、不调用模型。页面保留草稿，更新价格及抵扣资格，由用户再次确认，不自动重提。
  - 不同作品同时使用同一笔抵扣时，若首笔扣完余额，其他请求在预扣失败后只读复核抵扣资格。抵扣已用则返回新报价，报价未变才返回 `402 INSUFFICIENT_CREDITS`。复核期间余额增加也不会自动重试预扣。
  - AI 投稿辅助物料（单次生成封面、横幅、图标或赞赏图）：`CREDITS_COST_STORE_ASSET`（默认 **5** 积分）。投稿页仅在 `GET /api/packs/[id]/assets` 返回有效 `creditCost` 后开放 AI 生成；加载失败或 15 秒超时可手动重试，仍可用贴纸和模板打包。生成时客户端随 POST 提交展示的 `expectedCreditCost`（兼容未传此字段的旧客户端）。若新请求的报价与服务端现价不符，在预扣前返回 `409 CREDIT_COST_CHANGED`；只刷新报价，不自动重新生成。
  - 新用户欢迎积分：`CREDITS_SIGNUP_BONUS`（未配置时后端默认 **50**，`0` 表示关闭；VIP 名单 `CREDITS_VIP_EMAILS` 默认 **1000** 积分）

---

## 2. 全球化、12 语言架构与区域市场本土化设计

### 2.1 12 语言注册与无前缀路由（`src/i18n/`）

- **单一语言注册源**：`src/i18n/locales.json` 定义全部 12 种支持语言（默认 `en`）：
  `en`、`zh`、`zh-TW`、`ja`、`ko`、`es`、`fr`、`de`、`pt`、`ar`（`direction: "rtl"`）、`hi`、`id`。
  Next.js 中间件、Cloudflare 静态 Worker、静态页构建脚本、导航栏选择器与部署验收脚本全部共用同一注册源。
  静态页面中的语言选择器、移动菜单按钮和 Google 登录按钮在客户端接管后才启用。仅对这三个控件关闭浏览器自动恢复，防止 Firefox 重载时恢复过期语言或提前启用控件。普通链接可直接访问。
- **首页创作入口** 根据首屏文字栏的宽度调整标题、标记和按钮。窄屏大字号下图标与文字可上下排布，阿语页面的前进箭头指向左侧。从键盘聚焦创作或试用入口时，若按钮被吸顶导航或视口边缘遮挡，页面会将它移到可见区域内。
- **首页样例卡** 按地区推荐顺序展示九张方图和独立图注。常规宽度排三列，空间不足时改为每行一张、图注在旁。卡片变窄或字号放大时把试用入口移到说明下方，完整显示创作说明，访客仍可直接进入工作台。
- **首页主题卡** 根据可用宽度和字号调整列数，窄卡片把图标移至标题上方。分类、标题和六条示例配文可换行，简介仍最多显示两行。选择卡片后工作台沿用对应主题。
- **站内导航按需预取**，适用于导航栏、移动菜单、页脚、首页、登录页、隐私政策、服务条款、作品库和导出页的站内链接。获得焦点或开始触摸时立即预取。鼠标在链接内移动后停留 80 毫秒才预取，每次停留只安排一次。点击、移出、关闭菜单或更换目标会取消待发的悬停预取。链接进入视口不会触发预取，管理后台入口保持禁用预取。首页风格和主题卡片按各自的预设地址预取工作台。已登录用户访问首页时仍会携带原查询参数自动进入工作台。
- **服务条款与隐私政策** 在窄屏和大字号下缩小卡片留白，标记、标题和联系邮箱可换行。邮箱在从右向左的页面上也按从左向右的顺序显示，保留完整的邮件链接。页脚长链接允许换行，避免较宽的系统字体把条款和隐私入口推到屏幕外。
- **移动导航**：导航栏根据容器宽度和页面字号选择布局。文字放大后空间不足时，品牌和语言选择放在第一行，完整余额或登录入口与菜单按钮放在第二行。菜单在固定导航栏下方展开，不推移正文。屏幕高度不足时，菜单在导航栏下方的可用区域内独立滚动，让键盘焦点能够到达首尾两项。按 Esc 收起并将焦点还给菜单按钮。点击菜单外、焦点移出菜单及其按钮、切换页面或进入桌面布局时收起，保留用户对外部控件的操作。
- **语言协商优先级**：`NEXT_LOCALE` Cookie（有效期 1 年） > 浏览器带权重的 `Accept-Language` > 兜底 `en`。繁体中文地区或显式 `Hant` 映射至 `zh-TW`，`Hans` 映射至 `zh`。
- **无前缀公共 URL 与隐私缓存**：
  - 公共路径保持无语言前缀（`/`、`/studio`、`/auth`、`/packs`、`/packs/view`、`/privacy`、`/terms`；付费页 `/pricing` 默认隐藏）。访问带前缀链接（如 `/ja/studio`）会写入 `NEXT_LOCALE` Cookie 并 `307` 重定向至 `/studio`（保留查询参数）。
  - 静态 HTML / RSC 响应设置 `Cache-Control: private, no-cache, must-revalidate` 与 `Vary: Cookie, Accept-Language, RSC, ...`，严防跨访客缓存串语言。
  - 阿拉伯语（`ar`）启用文档级 RTL 布局，同时保持贴纸宫格物理索引顺序与图像编辑控件方向不被反转。精修窗口的序号先显示当前编号，再显示总数。上一张在左，下一张在右，与方向键一致。标题与关闭按钮的位置随界面语言排列。
- **翻译维护与路由级裁剪**：
  - 词条位于 `src/messages/<locale>.json`，由 `src/i18n/route-messages.ts` 按页面路由仅下发必需命名空间，降低前端水合体积。
  - 客户端通过 `useCopy()`、服务端通过 `createCopy(messages)` 消费词条，使用 `copyKey(sourceText)` 哈希英文模板并在翻译后再做命名插值。严禁翻译稳定 ID、金额、模型英文指令或用户输入。

### 2.2 贴纸配文语言与 `MarketProfile` 区域默认配置

UI 语言与贴纸内配文语言完全解耦：

- 12 种语言均可作为独立贴纸配文模式（外加 `none` 无字模式），由 `src/config/captions.mjs` 统一校验长度上限（**24 个 grapheme clusters**，确保 Emoji 序列、变音符与天城文连字不被截断；API 同时限制原始字节大小）。
- `src/config/preset-captions.json` 为 24 套主题的 359 条不同英文配文提供 10 种扩展语言的本地化表达（简中与英文保留在 `themes.ts`）。
- **`src/config/markets.ts`** 作为区域化体验单一事实源，为每个 `locale` 定义 `defaultStyleId`、`recommendedStyleIds`、`defaultThemeId`、`recommendedThemeIds`、`defaultExportPlatform`、`exportPlatformOrder`、`preferNoTextOption`、`culturalPromptGuidance` 及 `typographyAndSafetyHint`，直接驱动首页画风排序、Studio 新草稿默认值、导出页默认平台排序，以及 AI 主题规划/生图提示词的文化语境注入。

### 2.3 全球 12 大市场全景基准与文化合规红线

| 市场 | 主力平台 | 默认画风与推荐 Top 3 | 默认主题 | 核心文化策略与排版/合规要点 |
| :--- | :--- | :--- | :--- | :--- |
| **`zh`** | 微信、抖音、小红书 | `doodle-meme`、`3d-blindbox`、`chibi-handdrawn` | `daily-essentials` | 简中 2–4 字热梗与职场情绪共鸣；微信 16/24 张投稿物料刚需。 |
| **`zh-TW`** | LINE、IG | `chibi-handdrawn`、`doodle-meme`、`crayon-storybook` | `zh-tw-sassy` | 严禁用大陆网络词机械繁化；强调純繁體字形与台味賤萌/社畜口語。 |
| **`ja`** | LINE、X | `chibi-handdrawn`、`watercolor-cute`、`crayon-storybook` | `ja-keigo-daily` | 低压力社交润滑；严格区分敬語与タメ口；强调高对比大字（デカ文字）。 |
| **`ko`** | KakaoTalk、IG | `doodle-meme`、`crayon-storybook`、`plush-felt` | `ko-k-meme` | 松弛涂鸦与社畜反差幽默；区分존댓말/반말；清晰圆润韩文；适配 KakaoTalk 360px。 |
| **`en`** | WhatsApp、iMessage、Discord、Slack | `photo-cutout`、`american-bold`、`pixel-retro` | `en-reaction-memes` | 反应优先（Reaction-first）、1–2 词极简梗，突出**无字纯表情模式**（`preferNoTextOption: true`）。 |
| **`es`** | WhatsApp | `photo-cutout`、`american-bold`、`anime-cel` | `latam-zoeira` | 高情绪戏剧感（吃瓜/戏精/温暖祝福），采用泛拉美与西班牙通用表达。 |
| **`pt`** | WhatsApp | `photo-cutout`、`doodle-meme`、`american-bold` | `latam-zoeira` | 巴西 `Figurinhas` 文化、Zoeira 整活、周五 `Sextou!` 与真实照片抠图。 |
| **`fr`** | WhatsApp、iMessage | `watercolor-cute`、`flat-vector`、`retro-woodcut` | `euro-dry-wit` | 克制冷幽默（Bof / La flemme）、咖啡与绘本审美，突出无字选项。 |
| **`de`** | WhatsApp、Signal | `flat-vector`、`crayon-storybook`、`plush-felt` | `euro-dry-wit` | 简洁直球回复、下班 `Feierabend` 仪式感、极重照片隐私与合规声明。 |
| **`ar`** | WhatsApp、Telegram | `3d-blindbox`、`flat-vector`、`watercolor-cute` | `warm-hospitality-festive` | 热情待客、咖啡/茶、斋月/开斋节；RTL 连写 1–3 短词；**严禁猪、酒精、暴露服饰或歧义手势**。 |
| **`hi`** | WhatsApp | `american-bold`、`photo-cutout`、`3d-blindbox` | `warm-hospitality-festive` | 茶歇（Chai）、宝莱坞戏剧感与排灯节/洒红节；天城文严控 1–2 短词防断笔，后续可扩展 Hinglish 双轨。 |
| **`id`** | WhatsApp、LINE | `chibi-handdrawn`、`doodle-meme`、`anime-cel` | `warm-hospitality-festive` | 幽默缩写（Wkwkwk/Santuy/Mager）、圆润萌系与斋月/开斋节；遵循清真文化敏感度。 |

**跨市场红线与后续扩展**：
- **宗教与饮食**：`ar`/`id` 严禁猪、酒精碰杯（改用咖啡/茶）、赌博与暴露着装；`hi` 避免不当恶搞宗教意象。
- **手势安全**：避免巴西语境敏感的 OK 手势或中东歧义手势，优先采用挥手、比心、击掌、举咖啡/星星等全球正向动作。
- **IP 合规**：区域风格仅吸收视觉质感与情绪结构，绝不抄袭具体知名 IP 造型或受版权保护肖像。
- **后续储备规划**：新增 5 种高潜区域画风（`korean-lazy-doodle`、`line-big-text`、`rubberhose-retro`、`ligne-claire-bd`、`desi-pop-vibrant`），以及 Phase 3 新语种扩展（第一顺位 **泰语 `th`** 直连 LINE 生态，其次 **越南语 `vi`** 与 **俄语 `ru`**）。核心验证 KPI 包括分语种首单转化率、预设文案保留率（目标 ≥65%）、画风命中率（≥75%）与平台导出完成率（≥80%）。

---

## 3. 系统架构、边缘路由与代码组织

### 3.1 总体架构图

采用 **Cloudflare Workers（边缘静态入口 + OpenNext API）+ 私有 Cloudflare R2 + Neon PostgreSQL + 浏览器端 Canvas 图像处理** 架构，将高 CPU/高内存的图像切分、透明抠图、白边渲染与 ZIP 打包完全卸载至客户端，兼享 R2 零出站流量费与全球边缘分发。

```mermaid
flowchart LR
    Browser["浏览器 (Next.js UI · 12 语 i18n · Canvas 切图/抠图/EDT/JSZip)"]
    Edge["Cloudflare Worker 入口 (cloudflare/worker.js)"]
    Assets["Workers Static Assets (12 语预渲染 HTML/RSC)"]
    Media["同源签名媒体路由 (/media/* · cloudflare/media.js)"]
    OpenNext["OpenNext Next.js API Routes (/api/*)"]
    R2["Cloudflare R2 私有桶 (STICKER_IMAGES)"]
    DB["Neon PostgreSQL (Drizzle ORM + Better Auth)"]
    AI["可插拔 AI Provider (mock / openai / openai-relay) + LLM"]
    Pay["支付适配层 (Stripe Checkout & Webhook)"]

    Browser -->|"公共页 GET/HEAD"| Edge
    Edge -->|"零 SSR 直出 (0–2ms CPU)"| Assets
    Edge -->|"Cookie-less get-session 快速路径"| Browser
    Browser -->|"限时签名 PUT/GET"| Media
    Media -->|"HMAC 验签 + ETag 304"| R2
    Edge -->|"/api/*"| OpenNext
    OpenNext -->|"单条 SQL 原子事务 / 认证"| DB
    OpenNext -->|"直连 R2 Binding 读写"| R2
    OpenNext -->|"生图 / 主题策划 / 润色"| AI
    OpenNext -->|"结账下单 / 幂等回调"| Pay
```

### 3.2 核心技术栈

| 层级 | 技术选型 | 关键说明 |
| :--- | :--- | :--- |
| **前端与全栈** | Next.js 15 (App Router) · React 19 · TypeScript 5.8 · Tailwind CSS v4 · Lucide Icons | 公共页静态预渲染 + 动态 API Routes，路由级按需加载 i18n |
| **边缘运行时** | Cloudflare Workers (`@opennextjs/cloudflare` + `wrangler`) | 自定义边缘入口 `cloudflare/worker.js`，`nodejs_compat` |
| **对象存储** | Cloudflare R2（私有桶 `sticker`，Binding `STICKER_IMAGES`） | 无需 S3 Key 或公网桶，HMAC-SHA256 限时同源签名读写 |
| **数据库与认证** | Neon PostgreSQL (`@neondatabase/serverless`) · Drizzle ORM · Better Auth | HTTP Serverless Driver 兼容 Workers；仅开放 Google OAuth |
| **国际化** | `next-intl` v4 + 自研 `copyKey` 静态目录 | Cookie + `Accept-Language` 无前缀 12 语切换 |
| **端侧图像处理** | HTML5 Canvas · 自定义 PNG/WebP 编码与压缩 · gifenc · JSZip | 覆盖率透明抠图、孔洞清理、2D EDT 白边、渐进缩放、剧情 GIF、8 平台打包 |
| **AI 与支付** | OpenAI `/images/*` 适配器 + 可选 LLM · Stripe SDK | 支持 `mock` 零成本全流程本地调试 |

### 3.3 边缘静态路由与性能边界

- **静态公共页白名单（`cloudflare/public-routes.json`）**：`""`、`/studio`、`/auth`、`/packs`、`/packs/view`、`/privacy`、`/terms`（`/pricing` 付费页默认隐藏并返回 404）。`npm run cf:build` 通过 `scripts/prepare-static.mjs` 为 12 种语言逐一校验并复制静态 `.html`/`.rsc` 产物到 `.open-next/assets`（若某公共页退化为动态渲染则构建直接失败）。
- **边缘直出与快速路径（`cloudflare/worker.js`）**：
  - 公共页由 `env.ASSETS` 直接响应（实测仅 0–2 ms CPU），不加载 OpenNext SSR 包；公共页不含任何个人数据，用户态通过前端调用 `/api/*` 获取；不支持 Server Actions；未知路径返回 404 不触发 SSR。
  - **游客会话快速路径**：无 `session_token=` Cookie 的 `GET /api/auth/get-session` 直接在边缘返回 `null` JSON（标记 `X-Sticker-Auth-Fastpath: 1`），跳过 OpenNext 冷启动与 Neon 查询。
  - 作品详情统一使用静态壳 `/packs/view?id=...`，历史 `/packs/{id}` 路径自动 `307` 重定向至 `/packs/view?id=...`。
  - 详情页确认当前账号后才查询作品，访客看到登录入口。切换账号时关闭原编辑器和精修弹窗，按新账号重新查询。离开编辑器后完成的本地编码不会再触发下载、复制或分享。已经交给浏览器的下载不受影响。
- **Workers Free 限制边界**：Workers Free 单次调用 CPU 上限为 10 ms，且响应结束后 `after()/waitUntil()` 仅存活 30 秒。因此长耗时生图必须保持在 `POST /api/packs` 请求连接内完成；对于高并发或重度动态 API 负载，生产保障建议升级 Workers Paid。

### 3.4 仓库目录结构

```text
.
├── .github/workflows/
│   ├── deploy.yml               # main 受控发布流水线（version 日常晋级 / full 审批制基础设施变更）
│   └── sticker-quality.yml      # PR 质量门禁（单测、typecheck、浏览器切图与本地 Worker E2E）
├── cloudflare/
│   ├── worker.js                # Cloudflare Worker 边缘入口（媒体签名、auth 快速路径、12 语静态直出）
│   ├── media.js                 # /media/* HMAC 限时验签、防重放上传、ETag 304 与安全头
│   └── public-routes.json       # 允许静态直出的公共页面白名单
├── docs/DESIGN.md               # 本文档（唯一需求与技术设计总览）
├── drizzle/                     # 归档参考迁移脚本（不参与自动部署工作流）
├── public/                      # 品牌图标与 18 张画风 WebP 预览图（public/styles/*.webp）
├── scripts/                     # 静态产物准备、切图回归服务、部署验收、版本发布、R2 审计与历史清理脚本
├── src/
│   ├── app/[locale]/            # App Router 页面（首页、Studio、作品库、详情、定价、登录、隐私/条款）
│   ├── app/api/                 # 全部后端 API（auth、packs、uploads、themes/plan、credits、billing、webhooks、health）
│   ├── components/              # Studio、PackExporter、StickerPolishModal、StoreAssetWorkshop、PacksGallery、Pricing、Auth
│   ├── config/                  # 品牌、18 画风、24 主题、12 市场配置、配文规则、积分套餐
│   ├── db/                      # Drizzle PostgreSQL Schema 与数据库连接
│   ├── i18n/ & messages/        # 12 语言注册表、路由级消息裁剪、copy 辅助与 12 份词条 JSON
│   └── lib/                     # 原子积分、访问控制、Turnstile、R2、AI Provider、Prompt、端侧 Slicer 引擎、Payment
└── tests/                       # Node 回归测试（含 PGlite 真实 SQL 原子性测试）与 Playwright 浏览器 E2E
```

---

## 4. 数据模型与原子积分/订单事务实现

### 4.1 数据库 Schema（`src/db/schema.ts`）

基于 Neon PostgreSQL + Drizzle ORM：

- **Better Auth 核心表**：`user`、`session`、`account`、`verification`。
- **积分钱包与账本**：
  - `credit_wallets`：`user_id`（PK）、`balance`、`signup_bonus_claimed`、`updated_at`。
  - `credit_ledger`：`id`（UUID）、`user_id`、`delta`、`type`（`SIGNUP_BONUS` | `PURCHASE` | `HOLD` | `REFUND` | `ADJUSTMENT`）、`ref_id`、`note`、`created_at`（建有 `(user_id, created_at)` 索引）。
  - 后台用户详情只读。钱包余额仅含已入账积分，`pendingSignupBonus` 按开户时相同的普通或 VIP 规则返回待发注册赠分。未开户或未领取的用户在调账前先领取赠分，增减和设置目标两种预览均以发放后的余额为起点。旧版钱包没有领取标记时视为已领取。
  - 后台调账按用户和 `admin:<requestId>` 去重。设为当前余额时记录一笔 `delta = 0` 的 `ADJUSTMENT`，不更新钱包。重放已成功的请求返回当前余额和 `changed: false`，不会覆盖后续充值或再次扣减。新请求若会导致负余额则拒绝，且不记账。
  - 调账面板提交预览的起始余额 `expectedBalance`（含待发注册赠分）。开户和领取赠分后，数据库锁定钱包再比较余额。若新请求与预览不符，返回 `409 BALANCE_CHANGED` 和当前余额，不写调账流水。页面刷新详情，保留模式、金额、原因和请求 ID，由管理员再次确认。已成功的原单仍优先按请求 ID 去重，旧客户端可省略该字段。
  - 调账面板在等待响应时锁定表单。若结果未确认，保持面板打开并按原内容重试会沿用请求 ID。确认成功后再次提交、改动内容后提交或重新打开面板都视为新操作。关闭面板或刷新后，请先核对积分流水。
  - 调账成功回执须包含变动标记、变动前后的非负整数余额和相符的差额。实际变动必须与提交的增减额或目标余额一致。重放时差额为零，余额可能包含之后的其他交易。回执缺失或矛盾时，保留表单和原请求 ID，提示在当前面板原样重试。
  - 用户详情和调账表单按所选用户 ID 隔离。切换用户时取消旧详情读取，清空旧表单和待确认请求号。响应的用户 ID 不匹配时不展示详情及操作控件。离开面板不会撤回已经提交的调账。
  - 面板内的调账、会话及作品操作结果显示在标题下方，滚动详情时仍可查看，直到下一条结果替换或关闭面板。切换用户时清除原提示，列表页的独立提示仍定时消失。
- **套餐与支付订单**：
  - `credit_packages`：`id`、`name_zh`、`name_en`、`credits`、`price_cents`、`currency`、`active`、`sort_order`。
  - `payment_orders`：`id`（UUID）、`user_id`、`package_id`、`provider`（`stripe` | `wechat` | `alipay`）、`external_id`（Unique）、`amount_cents`、`currency`、`credits_granted`、`status`（`PENDING` | `PAID` | `FAILED`）、`created_at`、`paid_at`。
- **表情包任务表 `sticker_packs`**：
  - `id`（UUID）、`user_id`、`status`（`PENDING` | `PROCESSING` | `COMPLETED` | `FAILED`）、`grid_size`（`3x3` | `4x4`）、`style_id`、`theme_id`、`caption_mode`、`user_prompt`、`slots_config`（JSONB `StickerSlotSnapshot[]`）、`reference_keys`（ORM 映射 `referenceImages`，存 `{url, role, mimeType}[]`）、`final_prompt`、`master_image_key`（ORM 映射 `masterImageUrl`，存稳定 `/media/...` URL，保留物理列名以兼容回滚）、`credits_cost`、`error_message`、`created_at`、`updated_at`。

### 4.2 单条 SQL CTE 原子事务与幂等保障（`src/lib/credits.ts`）

为彻底消除“已扣费未记流水”或“订单已转 `PAID` 但积分未到账”的失败窗口，所有核心账务均通过**单条 PostgreSQL CTE 语句**实现原子提交与幂等去重（AI 与 R2 网络调用严格留在事务之外），并由 `tests/credits-atomicity.test.mjs` 与 `tests/anti-abuse.test.mjs` 在 PGlite 中实测验证：

1. **欢迎积分原子发放（`ensureWalletWithSignupBonus`）**：
   - 兼容线上表是否包含 `signup_bonus_claimed` 列（通过 `to_jsonb` 检测），在同一条 SQL 中完成建钱包/标记领取并写入唯一 `SIGNUP_BONUS` 流水，并发登录不重复发分。
2. **创建任务 + 余额检查预扣 + `HOLD` 流水（`holdCreditsAndCreatePack`）**：
   - 在单条 SQL 中校验 `balance >= cost`、扣减余额、插入作品并写入 `credit_ledger(HOLD)`。生成接口直接创建 `PROCESSING` 作品。预扣因余额不足返回 `null` 时，若请求带有 `clientRequestId`，先按当前用户和作品 ID 复查并发请求是否已受理。命中时返回原任务，未命中才返回 `402`，两种情况都不再调用 AI。
   - 配合前端传递的 `clientRequestId`（UUID），服务端经 `derivePackIdFromRequest`（`src/lib/pack-request-id.ts`）按用户确定性派生 `packId`：断线重试命中同一 `packId` 时直接返回既有任务状态（处理中/已完成/失败），避免重复扣费。
   - 母图写入后若完成更新的回执丢失，先通过带状态条件的退款操作等待数据库确认结果。作品已完成时保留母图及缩略图并按原单返回。只有确认失败或完成更新尚未发出时才清理本次上传。数据库仍不可用时保留图片，按同一作品 ID 复查。重放更新命中零行时也先读取作品状态再决定清理。
   - 完成写入出现异常时，接口与作品历史使用固定提示，退款状态单独核对。详情、重试和后台读取旧记录时，将以 `Failed query:` 开头的驱动错误替换为同一提示，原记录保持不变。日志按作品 ID、操作阶段、错误类别和重试次数排查，避免记录查询文本及参数。
   - 工作台核对生成回执的内外作品 ID、格数、状态和非负整数余额。成功响应缺少回执或回执不匹配时，只按原派生 ID 查询，不采用返回的余额或退款状态。断线找回和轮询也核对作品 ID、格数和状态，确认终态后才清理待确认记录。
   - 工作台遇到断线、408 或网关错误时按派生 ID 查询。原请求可能仍在读取参考图，查询暂时返回 404 或重试被限流都不能证明原请求未受理。同一标签页内保留待确认的请求号至多 2 小时，刷新后只查询，原样重试复用请求号，修改生成内容后才使用新号。确认完成或失败后清除该记录。
   - 另一页面已删除原作品时，查单和重试仅在同一数据库快照内确认本人有该作品的 HOLD 流水且作品不存在后，返回 HTTP 410、`PACK_DELETED` 和小写 `packId`。工作台核对请求 ID 与回执，提示再次生成会消耗积分，仅在用户再次点击时创建新请求。普通 404、缺字段或矛盾的删除回执均保留原单。
   - 每个账号分别保存一条待确认的整套生成记录。旧版共享记录只对原账号生效，保存新记录后才移除本人的旧记录。迟到的响应只能清除对应账号和作品的记录。
   - 浏览器禁用存储或空间不足时，当前页面在内存中保留请求号，沿用相同的账号、内容与过期检查。断线或超时后若仍无法确认结果，提示在本页原样重试。此时刷新或关闭页面可能丢失记录。
3. **失败终态 + 全额退款 + `REFUND` 流水（`failPackAndRefundCredits`）**：
   - 仅当 `status IN ('PENDING', 'PROCESSING')` 且不存在同 `ref_id` 的 `REFUND` 流水时，在单条 SQL 中置为 `FAILED`、退回余额并记账，确保最多退款一次。
   - 后台手动退款只在本次实际退还积分时返回成功。若读取后作品已完成或另一请求先退款，返回 `409`。页面刷新列表，并提示核对作品状态和流水。回执中的作品 ID、退款标记或余额异常时，提示结果未确认。
4. **支付结算 + 钱包入账 + `PURCHASE` 流水（`settlePaidOrderAndGrantCredits`）**：
   - 仅当订单 `status = 'PENDING'` 且无同 `ref_id` 的 `PURCHASE` 流水时，在单条 SQL 中将订单置 `PAID`、记录 `external_id` 与 `paid_at`、增加钱包余额并写入 `PURCHASE` 流水。
   - `GET /api/credits` 在同一条 SQL 中读取余额、最近 30 条流水和所查订单。首次开户或补发欢迎积分后重新读取，避免把旧余额和新流水拼成一次响应。摘要模式省略近期流水，指定订单时独立核对对应的购买记录，即使它已不在最近 30 条内。
5. **通用 `holdCredits` / `addCredits`**：同样采用单条 CTE 并按 `(user_id, type, ref_id)` 幂等防重（用于 AI 投稿物料生成等场景）。
   - 角色预览与投稿物料生成失败时，以原流水引用退回积分。首次退款和一次重试均未确认时，接口保留生成错误的 HTTP 状态、`code` 和 `creditsCost`，返回 `refundPending: true`，不返回 `remainingBalance`。前端提示核对余额并联系支持，刷新钱包但不自动重试生成。余额查询不证明某笔退款已到账，需按原流水对账。

浏览器端的积分缓存（`src/lib/credits-client.ts`）由导航栏按当前登录会话选定账号。换号或退出后清空余额、生成报价和管理入口标记，忽略前一账号迟到的回执和查单请求。同账号的并发查询共享请求，强制刷新时只采纳最后发起的查询。管理权限仍由服务端判断。

整套生成、角色预览和管理员为自己调账的回执携带的是交易时的余额。若等待回执时已更新钱包或切换账号后又切回，客户端只重新查询当前余额，不把旧值写回缓存，也不重提交易。

### 4.3 作品库游标分页、搜索与缩略图（`src/lib/packs-list.ts`）

- 每页读取单独限时 20 秒。首屏失败可重试，搜索或筛选失败可直接修改条件。加载更多失败时保留当前结果与游标，可从同一页继续。
- 列表在展示前检查卡片字段、同页重复 ID、计数与游标。数据异常或游标未前进时可重试当前页，已加载的跨页重复项只显示一次。旧画风和主题仍可按原 ID 展示。
- 删除请求同样限时 20 秒。仅在成功响应明确返回 `ok: true` 时直接更新列表。超时、断线、作品已找不到或回执异常时提示结果未确认，按当前搜索条件重新读取列表，不自动重复删除。生成中或云存储清理失败时保留原分页与对应提示。
- 作品链接允许 UUID 字母大小写混用。缩略图上传、作者删除和后台删除均用数据库查出的标准小写作品 ID 定位 R2 中的缩略图和投稿物料，避免同一作品对应不同路径。
- `GET /api/packs` 支持 `limit`（默认 24）、`status` 过滤、`q` 关键词检索（匹配提示词、槽位文案及画风/主题名称）以及基于 `(createdAt, id)` 稳定排序的 Base64 游标 `cursor`，彻底解决固定只取前 50 条的问题。
- 列表响应剔除参考图数组与冗余提示词大字段，优先签发私有 WebP 缩略图（`packs/{userId}/{packId}/thumb.webp`）。Worker 可在写入母图后异步生成缩略图。作品库的缩略图加载失败时，客户端显示母图，并通过 `POST /api/packs/[id]/thumb` 尝试补图。两条路径均校验 WebP 文件头与 `MAX_THUMB_BYTES`，只在文件不存在时写入。
- 每次打开作品库，每件作品最多补图一次，最多并发两件。离开作品库或切换账号时清空队列、取消上传，尚在编码的图片不会继续上传。重新进入时可再次尝试。
- 工作台生成成功后，复用切图所需的母图预先上传一张 480×480 的白底 WebP。同一作品打开期间刷新当前用户信息不重复上传。退出、切换账号或离开该作品时，取消上传并丢弃迟到的编码结果。上传限时 20 秒，失败不影响切图和导出。
- 新缩略图写入后核对母图是否仍在，Worker 异步任务同时核对母图版本。若校验失败，清理前检查缩略图版本，避免误删别的任务写入的新图。客户端上传遇到母图已删除时返回 409，存储异常时返回 503。重复上传保留原图，无额外母图查询。

---

## 5. AI 生图、提示词工程与私有 R2 存储管线

### 5.1 核心 API 清单与请求安全边界

| 路由 | 方法 | 鉴权与边界要求 | 核心职责 |
| :--- | :--- | :--- | :--- |
| `/api/auth/[...all]` | GET/POST | Better Auth；邮箱密码接口强制返回 `400 EMAIL_PASSWORD_DISABLED`；`sign-in/social` 按配置验 Turnstile | Google OAuth 登录、回调、登出与会话读取 |
| `/api/uploads/presign` | POST | 已登录 + `application/json` + 同源 `Origin` | 校验 MIME/大小（≤10 MiB），签发 10 分钟限时 `PUT /media/refs/{uid}/{uuid}.{ext}` |
| `/api/uploads/preview` | POST | 已登录 + `application/json` + 同源 `Origin` | 为本人的参考图或定妆试画续签 1 小时的读取链接。试画生成成功后，即使图片加载或切图失败，仍保留抵扣。点击重试只会重新读取、切图，不会再次生成或扣分。 |
| `/api/characters/explore` | GET / POST | 已登录，POST 需 `application/json` 和同源 `Origin` | POST 付费试画。断线或回执不匹配时，通过 `GET ?lookId=…` 只读查询本人原请求。已生成返回原图和抵扣，已退款返回退款状态，尚未出图返回 202。未确认时重试只查询，不再发起付费生成。 |
| `/api/packs` | GET / POST | 已登录；POST 需 `application/json` + 同源 `Origin` | GET 游标分页检索作品库；POST 原子扣费并同步等待 AI 生图落盘 R2 |
| `/api/packs/[id]` | GET / DELETE | 已登录 + 所有权 + UUID 校验 | GET 签发 1 小时母图/参考图读链接；DELETE 拒绝删除进行中任务（409），存储优先可重试删除 |
| `/api/packs/[id]/thumb` | POST | 已登录 + 同源 `Origin` + `image/webp` | 上传作品库轻量 WebP 缩略图至 R2 |
| `/api/packs/[id]/assets` | GET / POST | 已登录且拥有作品，POST 需 `application/json` + 同源 `Origin` | 列出或付费生成投稿物料（封面 `cover`、横幅 `banner`、图标 `icon`、赞赏引导图 `reward_guide` 和致谢图 `reward_thanks`）。无参数 GET 成功时返回 `assets` 和 `creditCost`，存储未配置或查询失败返回 503。`GET ?kind=…&clientRequestId=…` 仅读取该笔生成结果，见 §6.3。 |
| `/api/themes/plan` | POST | 已登录 + `application/json` + 同源 `Origin` | 调用 LLM 按市场文化语境规划 9/16 格自定义动作与配文 |
| `/api/credits` | GET | 已登录 | 返回钱包余额、最近账本流水及当前用户订单状态（用于结账回跳核实入账） |
| `/api/billing/checkout` | POST | 已登录 | 按服务端套餐报价创建 `PENDING` 订单并跳转 Stripe Checkout（透传当前语言） |
| `/api/webhooks/stripe` | POST | 原始请求体 Stripe 签名校验 | 验签并调用 `settlePaidOrderAndGrantCredits` 原子入账 |
| `/api/health` | GET | 公开 | 服务健康检查与部署探活 |

### 5.2 生图执行流、提示词安全与可插拔 Provider

1. **请求内同步生图（5 分钟截止）**：
   - `POST /api/packs` 保持 HTTP 连接开放，依次执行：校验参考图归属与存在性 → 原子预扣并建 `PENDING` 任务 → 置为 `PROCESSING` → 可选 LLM 角色描述润色（`src/lib/prompt/enhancer.ts`） → 组装宫格提示词 → 通过 R2 Binding 直读参考图字节 → 调用 AI Provider（最长 5 分钟期限，监听请求中断 `request.signal`）→ 写入 `packs/{userId}/{packId}/master.{ext}` → 更新 `COMPLETED` 返回 `201`。
   - **禁止迁移到 `after()` / `waitUntil()`**：Cloudflare Workers 会在响应结束后 30 秒强行取消后台任务。
   - 浏览器最多等待整套生成响应 6 分钟，超时后按原请求查询，不自动重新提交。每次查单最多等待 20 秒，断线后最多立即查两次。常规轮询从开始起累计 6.5 分钟，排队转为处理中不重置计时，超时后可手动继续查单。浏览器超时不能证明生成失败或积分已退回。
2. **提示词约束与防注入（`src/lib/prompt/builder.ts` & `src/config/themes.ts`）**：
   - 服务端通过 `resolveSlotsForGeneration` 严防客户端伪造 `pose` 注入指令：未修改配文的槽位强制还原配置表动作；用户编辑配文或提供 `customPose` 时做字符清洗并用安全模板封装。
   - 明确约束纯色干净背景、每格 **10% 安全边距**、均匀网格等分、**禁止绘制不透明场景底板**、**禁止贴纸白边与字符/主体内部白色分隔光晕（inner white separator halos）**。
   - **亮/暗聊天背景配文可读性**：彩色画风要求文字采用高饱和彩色填充（避免纯黑实心字在深色聊天底消失）；黑白漫画画风（`monochrome-manga`）特化为中浅灰填充配深色描边，兼顾黑白背景可读性。
   - 结合 `MarketProfile.typographyAndSafetyHint` 注入繁简约束、日文大字、韩文圆体、阿拉伯文 RTL（且不反转网格坐标）及天城文简洁词指令。
3. **可插拔 AI Provider（`src/lib/ai/`）**：
   - `mock`：默认生成透明底合成宫格/物料/定妆照 SVG（可用 `AI_IMAGE_BACKGROUND=opaque` 切回纯白底；Banner 始终为彩色插画底），零成本完整跑通上传、扣费、切图与导出。
   - `openai` / `openai-relay`：标准 OpenAI `/images/generations`（纯文字）与 `/images/edits`（multipart 传参考图）图像生成适配器；单次直连不加客户端短超时也不做瞬态重试（交由上游超时与外层请求信号控制）；`gpt-image-2.5-*` 与通用 2K 宫格默认使用 `1536×1536`（不再支持 `2048×2048`，旧配置自动归一化为 `1536×1536`），`gpt-image-1*` 默认直连 `1024×1024`；官方 `gpt-image-1*`/`2.5-*` 默认成套 `quality="medium"`、1K 定妆 `quality="low"`，并默认传 `background="transparent"` 与 `output_format="webp"`（可用 `AI_IMAGE_BACKGROUND=opaque`、`AI_IMAGE_QUALITY`、`AI_IMAGE_SIZE` 覆写），支持隔离实例级参数能力缓存与可选 `AI_IMAGE_FAST_MODEL`。
   - **AI 主题策划（`src/lib/prompt/theme-planner.ts`）**：支持独立配置 `LLM_THEME_PLAN_*`（缺省回退至 `LLM_ENHANCE_*`），输出界面语言动作说明 + 目标配文语言地道短句，并自动注入区域文化指导与安全约束。

### 5.3 私有 Cloudflare R2 存储架构与运维安全（`cloudflare/media.js` & `src/lib/r2.ts`）

- **私有桶与零密钥原则**：生产环境绑定账号 `9198bde6a94accd267e7ead951ed037e` 下的私有桶 `sticker`（Binding `STICKER_IMAGES`）。**严禁**开启 `R2.dev` 公开访问、绑定公网桶域名或创建 S3 Access Key；不再支持 Base64 落库回退（未配置 R2 时显式返回 `503`）。
- **同源 HMAC 限时签名数据流**：
  1. 客户端压缩参考图至 ≤1536px JPEG → `POST /api/uploads/presign` 校验 MIME（JPEG/PNG/WebP）与字节数（≤10 MiB）→ 签发绑定精确 `key`、MIME 与 `size` 的 **10 分钟** `PUT` URL。
  2. 浏览器流式 `PUT /media/refs/{userId}/{uuid}.{ext}`，`cloudflare/media.js` 校验 `R2_SIGNING_SECRET`（≥32 字符随机 Secret）签名，使用 `onlyIf: { etagDoesNotMatch: "*" }` 写入 R2，禁止重放覆盖已有对象（冲突返回 `409`）。
  3. 成品母图由 Worker 写入 `packs/{userId}/{packId}/master.{ext}`，数据库仅保存不含签名的稳定 URL（`https://sticker.jeremyxie.com/media/...`）。
  4. 鉴权读取接口签发 **1 小时**有效期的 `GET` 签名 URL；`/media/*` 验签后直接从 R2 流式吐出（不触发 Next/DB），未签名访问返回 `403`。
  5. 安全与缓存响应头：支持 `ETag` / `If-None-Match` 返回 `304`、私有缓存策略（`mediaCacheControlForKey`）、`X-Content-Type-Options: nosniff`、`Content-Security-Policy: sandbox; default-src 'none'`、`Referrer-Policy: no-referrer`。`wrangler.jsonc` 开启 `observability.redact_query_string: true` 防止观测日志记录签名参数。
  6. 生图时 Worker 直接通过 `STICKER_IMAGES` Binding 读取参考图字节，避免同 Zone `fetch()` 绕过 Worker 触发 522 错误。
- **存储优先可重试删除与共享参考图保护（`DELETE /api/packs/[id]`）**：
  - 拒绝删除 `PENDING`/`PROCESSING` 状态任务（返回 `409`）。
  - 先删除 R2 母图、缩略图、`packs/{userId}/{packId}/assets/*` 物料，以及**未被该用户其他任何作品（如 Remix 作品）引用的独占参考图**，全部成功后才删除数据库 `sticker_packs` 行；若任意 R2 删除失败则保留数据库行并返回 `502`（`retryable: true`），依托 R2 删除幂等性安全重试。
- **运维审计与历史清理脚本**：
  - **只读 R2 + Neon 存储对账审计**：`npm run audit:r2`（`scripts/audit-r2-storage.mjs`）严格只读，按 `active_master` / `orphan_master` / `referenced_ref` / `orphan_ref` 等 9 类统计 R2 与数据库差异及容量分布，绝不读取 `.env.local` 或打印密钥。
  - **历史内联数据清理/恢复**：`scripts/cleanup-legacy-packs-20261120.mjs` 支持 `--backup` / `--apply`（SHA-256 校验 + 临时表恢复演练 + 行指纹比对）/ `--restore`（仅补缺不覆盖新记录）。

---

## 6. 浏览器端切图、透明抠图与多平台投稿导出引擎

核心引擎位于 `src/lib/slicer/`，完全运行于用户浏览器 Canvas，零服务端算力开销。

### 6.1 网格切分与单格精修管线（`grid.ts` & `sticker-processor.ts`）

- **共享整数边界切分（`getGridCellRect`）**：按 3×3 或 4×4 精确整数边界无漏像素切分母图（如 2048px 的 3×3 单格为 682/683px，4×4 为 512px）。默认保留原像素、不强制抠图、不强加白边。
- **可选智能切缝与自动居中**：支持 `smartSeam` 避让主体边界寻找低能量切缝，以及 `autoCenter` 基于主体包围盒居中排版（同时保留软边与独立字幕/汗滴，避免硬裁发梢）。保留纸张背景时，逐行查找首尾前景像素，大图也保留与主体分离的单像素线条和小点。每格仅保留最近一次测量的边界和底色，切换母图、网格、智能切缝或容差时重新测量。开启自动居中时，先按未调整的主体确定画布，再按画布宽高平移、围绕主体中心缩放。关闭抠图也保留这些调整，缩放不会改变原尺寸导出的画布大小。关闭自动居中时，精修以切缝和遮罩处理后的单格为取样范围。母图或单格边缘透明时，平移或缩小后露出的空白保持透明。其他情况下只给这些空白补纸张底色，保留图内透明孔洞、半透明细节和固定规格的外侧透明留白。
- **单格增量缓存与预览性能**：维护基于 `WeakMap<HTMLImageElement, Map>` 的单格抠图 LRU 缓存（每张母图上限 32 项，释放时置零 canvas 宽高回收内存）；编辑单格参数时经 `computeDirtyPreviewCells` 仅重算受影响格子，避免整套重复编码。未自动居中时，按母图和实际裁剪矩形缓存单格边缘是否透明。连续调整缩放、位移或导出规格时复用这个布尔值，缓存不保留原始像素。母图被淘汰后，在途任务仍向调用方交付结果，但不再写入该图的预览或抠图缓存。
- **预览构图**：宫格与精修共用按输出宽高区分的缩略图。聊天模式先按原图导出尺寸排版，投稿模式先按目标平台尺寸排版，再等比缩小到最长边不超过 384px。1:1 文件检查始终读取实际编码结果。停止播放或启用减少动态效果时，剧情 GIF 显示同一份 240×240 编码的首帧。只切换静态贴纸规格不重启剧情预览或打断剧情打包。
- **预览恢复**：宫格或精修预览编码、解码失败时可原位重试，保留编辑与排序，不重新生成作品或扣费。解码失败只淘汰对应的缩略图地址。批量切图中断时释放尚未交付的地址引用。
- **逐格微调、矢量字幕与拖拽重排**：
  - `StickerPolishModal.tsx` 支持单格 `offsetX/Y`（−25% 至 25%）、`zoom`（75% 至 150%）及独立抠图/容差/白边覆写。缩放与平移均按 1 个百分点调整，与切图和预览缓存共用范围。缩放回到 100%、平移归零且未启用单格覆写时，宫格的已精修标记与弹窗的重置按钮一同消失。预览提供透明网格、浅色、深色及 1:1 真实文件验收视图。
  - `CaptionOverlayOptions` 支持前端叠加 `bold-pop` / `bubble` / `neon-dark` 三种样式的顶部/底部矢量字幕（经 `text-direction.ts` 自动识别阿拉伯语 RTL 方向）。
  - `src/lib/slicer/order.ts` 支持拖拽调整贴纸导出顺序，并同步作用于预览网格、ZIP 编号命名及投稿包。触屏从贴纸编号拖动排序，从图片其他位置滑动可滚动页面。轻点打开精修，电脑仍可拖动整张卡片，也可用前移和后移按钮调整顺序。只有当前网格内发起的拖动可以排序。按住鼠标滚动页面后开始拖动，仍移动最初按下的贴纸。拖入外部文本或文件不会改变顺序。

### 6.2 透明抠图、边缘反混色与抗锯齿白边算法（`matte.ts` & `sticker-processor.ts`）

针对白底母图在深色聊天背景产生不透明灰边、浅色衣物被抠穿、中文/拉丁文字闭合孔洞残留白块以及下采样锯齿等核心画质痛点，引擎实现了分层处理：

1. **边缘一致性背景采样（`sampleBorder` / `sampleNeutralPaper`）**：沿单格四边均匀采样 128 个点，计算通道中位数与 70% 一致性共识，并测量中性白纸（`min >= 235`、色偏 `<= 8`）的 95 分位噪声基线。
2. **默认柔边覆盖率恢复（`matteMode: "coverage"`，可选切回 `"classic"`）**：
   - 保留原图已自带的有效透明通道；对纯色底图先由四边做连通背景标记，确定背景与主体内侧确定前景之间构建未知过渡带。
   - 在未知带内沿 8 方向/跳步射线寻找可靠邻近前景色 $F$ 与背景色 $B$，依据混合模型 $C \approx \alpha F + (1 - \alpha)B$ 求解连续覆盖率 $\alpha$ 并反混色剥离底色，从根源消除深色底上的灰线与毛刺（低 $\alpha$ 区域抑制噪声放大）。
3. **浅色材质保护（`protectPaleColors`）**：对高亮度低饱和画风（如 `3d-blindbox` 的奶油沙发/浅灰云雾）在稳定中性白底上按纸面实测噪声自动收紧亮度容差并区分带色调材质，避免抠穿前景。
4. **独立配文闭合孔洞清理（`clearEnclosedStrokeHoles`）**：先对前景连通域标记面积，严格排除最大主体连通域（100% 保护主角眼睛、牙齿、高光与衣物），仅针对面积较小的独立深色/彩色文字笔画连通域内部封闭的背景残孔（如「口」「目」「O」「A」内部）进行定向清理。
5. **二维欧氏距离场（2D EDT）平滑模切白边**：按 512px 归一化空间支持 `0–24px` 抗锯齿平滑白边（基于覆盖率与平滑距离场，消除阶梯锯齿）；同时为 `pixel-retro` 等画风提供 `pixelEdges` 硬边/最近邻保留选项。
6. **预乘 Alpha 渐进式下采样（Progressive Downscaling）**：先在源单格完成抠图与描边，再通过多级预乘 Alpha 渐进缩小至目标平台尺寸（如 240px / 128px），杜绝白底透明像素插值渗色与一次性剧烈缩小的混叠失真。

### 6.3 8 大平台投稿规范与物料工坊（`platform-specs.ts` & `store-assets.ts`）

| 平台 ID | 主图规格与格式 | 单图上限 | 数量要求 | 配套物料（自动生成 / AI 工坊） |
| :--- | :--- | :--- | :--- | :--- |
| `wechat` | `240×240` 透明 PNG | ≤100 KB | 16 / 24 张 | 120×120 缩略图(≤50KB) · 240×240 封面(≤80KB) · 50×50 图标(≤30KB) · 750×400 无字横幅 JPG(≤80KB) · 750×560 赞赏引导图 / 750×750 赞赏致谢图 JPG(≤500KB，可选打包) |
| `line` | `370×320` 透明 PNG | ≤1 MB | 8/16/24/32/40 张 | 240×240 Main 主图 · 96×74 Tab 图标 |
| `kakaotalk` | `360×360` 透明 PNG | ≤200 KB | 24 / 32 张 | 透明底 + 抗深色模式白边建议 |
| `whatsapp` | `512×512` 透明 WebP | ≤100 KB | 3–30 张 | 96×96 Tray 托盘图标 PNG(≤50KB) |
| `imessage` | `408×408` 透明 PNG | ≤500 KB | 1–60 张 | Apple iMessage Medium 贴纸规范 |
| `telegram` | `512×512` 透明 PNG | ≤512 KB | 1–120 张 | 100×100 可选贴纸包图标 |
| `discord` | `128×128` Emoji / `320×320` 贴纸 PNG | 256 / 512 KB | 不限 | 双模式切换 |
| `slack` | `128×128` PNG | <128 KB (127KB) | 不限 | 严格单文件体积控制 |

- **编码后真实合规检查**：`exportStoreSubmissionZip` 在完成实际 PNG/WebP 编码与体积优化后，逐文件核验字节数，明确报告是否存在超限文件（绝不把超限包伪装为已达标），且不破坏半透明边缘平滑度。
  - 合规提示、超限草稿下载和打包错误仅适用于发起导出时的作品与设置。编码期间可切换平台、修改贴纸或配套物料。原包合规时仍按原选择下载，更新后的配置需重新打包才能显示实测结果。
- **手动裁剪投稿图标**：1:1 预览按目标文件的像素宽高占用相同数量的 CSS 像素。切换平台时立即隐藏上一规格的图像，同一规格下拖动滑块则保留上次预览直到新图就绪。垂直位置可在 −25% 至 25% 之间按图标高度的 1% 调整。选择完整居中后位移归零，按相反方向键各一次也能回到原位置。
- **AI 投稿物料工坊（`POST /api/packs/[id]/assets`）**：以已完成母图为参考图，调用 `buildStoreAssetPrompt` 单独生成符合平台无字/构图要求的封面、图标、横幅以及微信赞赏引导图（`reward_guide`，750×560 ≤500KB，4:3）与赞赏致谢图（`reward_thanks`，750×750 ≤500KB，1:1），保持与表情包风格一致且无无关内容（均支持纯贴纸模板合成或 AI 生成，并在打包导出时默认包含、支持开关切换）；AI 物料结果持久化在 `packs/{userId}/{packId}/assets/` 供反复打包复用。
  - `/packs/view?id=…` 和 `/packs/[id]` 均以小写 UUID 请求详情并匹配作品。进入投稿模式后才读取已保存的素材和报价，原链接可含大写字母。
  - 发起付费请求前，页面在当前标签页的 `sessionStorage` 按账户和作品保存物料类型与请求 UUID。断线、重复请求、响应不完整或刷新后重进工坊时，按原 ID 查询。等待确认期间仍可手动裁剪、切换模板和打包。点击重试只发 GET，确认结果或主动关闭提示后恢复付费按钮。存储不可用时仅当前页面保留请求。
  - 生成成功或已确认退款的 POST 回执须包含与提交报价一致的正整数 `creditsCost` 和有效余额。金额缺失或矛盾时，页面忽略该回执中的图片、余额和退款提示，按原请求号查询。查询依据该笔预扣记录核实结果，不使用当前报价推断历史扣费。
  - 变价、余额不足或退款待确认时，工坊将提示和可用的查单操作滚动到固定导航栏下方的可见区域。用户已在其他控件中操作时保留当前焦点和阅读位置。
  - 查询先核对本人预扣流水。未查到返回 404，已全额退款返回 `REFUNDED`。只有精确匹配该请求的 R2 文件存在时才返回 `COMPLETED` 和可读地址，两种已确认状态均附当前余额。已预扣但查不到文件时返回 `202 PENDING`，包括文件已被后续生成替换的情况。此状态无法证明已退款或生成成功。
  - 物料预览读取失败时移除旧图。点击预览旁的重试可免费恢复，已生成的 AI 图片共用一次物料列表查询来更新失效链接，手工模板只在本地重绘。刷新不会覆盖在此期间生成的新物料或用户选择的手工裁剪。
  - 若所选 AI 物料正在生成或等待确认，且当前投稿包会包含这张图片，暂停打包，避免误用旧图或模板。切回手工来源、改选无需该图片的平台、取消包含相应赞赏图或切换到聊天包，均可直接导出。
  - 新物料以 `{kind}-{clientRequestId}.{ext}` 存储，回执返回对应的请求 ID。旧客户端未提供 ID 时由服务端生成 UUID。生成和列表接口的读取地址都带有 R2 对象版本 `v`，让浏览器和导出器在同一签名时间段内也会读取新图。
  - 同一作者、作品、素材类型和请求 UUID 只预扣一次。作品和请求 UUID 按标准小写写入，大小写不同的并发重试也共用同一笔预扣。查询历史记录时优先按原大小写匹配，只有一笔匹配的预扣时可用其他大小写查单。退款流水和图片文件名必须对应那笔预扣的原始标识。若历史上已有多笔仅大小写不同的预扣，缺少精确匹配时不确认其中任何一笔，也不重新扣费。
  - 生图前，在读取母图的同时记录该用户、作品和物料类型下的旧键。写入并生成读取地址成功后，仅清理之前记录的键。记录旧键失败会跳过清理。并发生成的结果可以共存，下一次成功替换或删除作品时清理。回滚应选择支持两种文件名的版本（从 `e49c9e6` 起）。
  - 用户和管理员删除作品时，先删除母图，再列举并清理配套物料。每次付费物料写入 R2 后，用一次 HEAD 核对生成前读取的母图版本。母图已删除、已替换或校验失败时，尝试移除本次写入，按原请求退还积分，保留旧物料。退款结果未确认时仍按待确认处理。
  - 列表兼容 `{kind}.{ext}` 和 `{kind}-{requestId}.{ext}`，逐页按物料类型选择上传时间最新的对象。旧文件清理失败时，文件名排序不影响选择。上传时间精确到毫秒仍相同时，按对象键降序取首项。
  - 首次选择投稿模式时才加载工坊。同一作品内切回聊天模式会释放投稿预览，保留提示词、氛围、生成进度和结果。请求结束前保留离页提醒并禁用再次生成，不影响聊天 ZIP 下载。切换作品或离开页面不保留这份临时编辑状态。

---

## 7. 认证、防刷风控与海内外支付体系

### 7.1 认证、白名单与 Turnstile 人机验证

**核心原则：发布代码不等于开启风控。** 当前应用仅支持 Google OAuth（邮箱密码注册/登录接口已关闭，返回 `400 EMAIL_PASSWORD_DISABLED`）。

#### 关键配置分布

- 公开构建变量：GitHub **Settings → Environments → production → Environment variables**
- 敏感运行时 Secret：Cloudflare **Workers & Pages → sticker → Settings → Variables and Secrets**（绝不进 Git、构建产物或日志）

| 配置项 | 存放位置 | 行为与边界 |
| :--- | :--- | :--- |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Worker Secret / 本地 `.env.local` | Google OAuth 凭据（当前唯一登录方式） |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | GitHub `production` Variable / `.env.local` | 公开 Site Key，构建静态页时注入 |
| `TURNSTILE_SECRET` | Worker Secret / `.env.local` | 仅服务端调用 Siteverify；**两钥均空则关闭，只配其一则拒绝受保护操作（Fail-Closed）** |
| `BETTER_AUTH_URL` | Worker Vars / 本地运行时 | 固定为部署域名，Siteverify 校验的 `hostname` 必须与之严格匹配 |
| `AUTH_ACCESS_ALLOWLIST` | Worker 变量 / 本地运行时 | 可选逗号分隔放行邮箱；未设置或设为 `*`/`off` 时默认开放全量 Google 登录；填入具体邮箱则重新收紧为白名单模式 |
| `CREDITS_VIP_EMAILS` / `CREDITS_VIP_SIGNUP_BONUS` | Worker 变量 / 本地运行时 | VIP 欢迎积分名单与额度（默认 `furnace09@gmail.com,furnace2026@gmail.com` 各 **1000** 积分，仅首次建钱包生效） |
| `CREDITS_SIGNUP_BONUS` | Worker 变量（可选同名构建变量） | 新账号默认欢迎积分（未设默认 **50**，`0` 不送）；静态页默认展示 50，构建变量显式覆盖时按构建值展示 |

#### 请求边界与 Turnstile 启用/验收规范

- **作用范围**：仅 `POST /api/auth/sign-in/social`（action=`google`，请求头 `x-turnstile-token`）校验 Turnstile。OAuth 回调与进入 Studio 后的上传、生图均不弹人机验证（由会话、同源 `Origin` 与 `application/json` 边界保护）。
- **交互体验**：Managed Widget 快速自动通过时不弹窗；需交互勾选时屏幕居中提示（超过 2.5 秒显示等待态），支持点击「取消验证」或 `Esc` 关闭重试；通过后自动续跳 Google 授权。
- **登录等待与重试**：验证完成后，登录页最多等待 20 秒发起 Google 跳转。只处理本次请求返回的 Google 授权地址。超时或回执不完整时提示重试，重新点击会重新验证。离开登录页后，旧响应不能再触发跳转。
- **退出确认**：同一会话的桌面和移动入口共用一次退出请求。断网、回执不完整或等待超过 20 秒时，导航栏提示未能确认退出，允许手动重试。退出接口确认成功后，当前页收起菜单并立即切换到访客视图。即使会话刷新延迟或失败，也不再展示刚退出会话的作品、草稿或余额。同一账号重新登录后使用新会话，不受旧回执影响。
- **启用与排错**：在 Cloudflare Turnstile 创建生产专用 Managed Widget（允许域名仅填 `sticker.jeremyxie.com`，不含协议/路径；严禁把测试密钥或 localhost 放入生产）。前后端两把钥匙须随同一版本上线。
  - `403 TURNSTILE_REJECTED`：核查令牌过期/重放、action 或 hostname 不匹配。
  - `503 TURNSTILE_UNAVAILABLE`：核查双钥是否配齐、前后端版本一致、Siteverify 连通性。
- **本地弹窗验收**：在不含生产密钥的目录设置 Cloudflare 测试 Site Key（*Forces interactive challenge*），运行 `npm run cf:build` 与 `npx wrangler dev --local --ip 127.0.0.1 --port 4387`，执行 `npm run test:verification-ui` 验证登录弹窗、取消重试及 Studio 不触发 Turnstile。生产首次启用后仍需在真实浏览器完成一次 Google 登录跳转人工验收。

### 7.2 现有 Stripe 支付闭环与海内外支付扩展方案

#### 当前实现（`src/lib/payment/`）

- 定价页提交购买时带上当前显示的 `expectedUserId`。若与服务端会话不符，返回 `409 ACCOUNT_CHANGED`，不创建订单或支付会话。页面隐藏原钱包并提示刷新，不自动重试。旧版客户端可省略该字段，订单归属始终由服务端会话决定。
- `POST /api/billing/checkout` 校验登录态与服务端套餐 ID，创建 `payment_orders(PENDING)` 快照后由 `StripePaymentProvider` 创建一次性 Checkout Session，透传当前 `locale`（Arabic/Hindi 由 Stripe 自动协商支持语言），并把 `orderId` 写入 metadata。
- `POST /api/webhooks/stripe` 对原始请求体做 Stripe Webhook 验签，确认 `checkout.session.completed` 且 `payment_status === "paid"` 后，调用 `settlePaidOrderAndGrantCredits` 原子转 `PAID` 并入账积分。定价页回跳后轮询 `GET /api/credits` 核实真实 `PURCHASE` 流水后再提示到账。
- 订单号按标准 UUID 小写形式核对。仅当前用户的 `PAID` 订单与同一订单的正数购买流水等额时，接口才标记已入账。页面同时核对回执订单号、状态和积分数。只有待付款时自动轮询，回执缺失或矛盾时可手动重查原订单。已确认的订单金额与当前可用余额分开显示。

#### 海内外商业化扩展方案（分主体选路与账务规范）

面向一次性永不过期积分包的合规扩区策略：

1. **按收款主体选路（不先盲目开发三套收银台）**：
   - **路线 A（首选，具备 Stripe 支持地区经营主体）**：复用 Stripe 托管 Checkout + 动态支付方式（国际卡、Apple Pay / Google Pay）；若主体与商品类目在商户后台获批，可在同一 Stripe 收银台开启支付宝 / 微信支付（无需新增入账逻辑，仍由 Stripe 统一收单）。
   - **路线 B（仅中国大陆主体或硬性要求境内人民币结算）**：以本商户直签微信支付 API v3（PC Native / 外部手机浏览器 H5 / 微信内 JSAPI，注意生成 6–32 位商户单号替代 36 位带连字符 UUID、平台公钥验签与 API v3 解密）或支付宝（`alipay.trade.page.pay` / `wap.pay` + RSA2 验签 + `alipay.trade.query` 补查）。
   - **准入红线**：未获主体/类目书面批准的「主体 × 市场 × 支付方式 × 币种」组合默认关闭；不借用主体、不用个人收款码、不篡改商品名规避审核。
2. **定价核算公式**：单笔贡献 = 买家实付 − 代收税款 − 渠道比例与固定手续费 − 跨境/换汇费 − 预计生图成本 − 退款/拒付损耗。每档套餐（尤其最便宜的 Starter 包）须用合同实价重算，确保正贡献。界面语言不等于计费币种（`zh` 不代表 CNY），新增币种须使用服务端版本化价目表。
3. **全渠道通用账务规则**：
   - **订单幂等与主动查单**：客户端携购买请求号防重复下单；渠道超时不直接判 `FAILED`，保持待确认并主动查单；仅以验签后的渠道实收通知/查单为准，不采信浏览器回跳或截图。
   - **两层去重**：增设渠道事件收件箱以「渠道 + 商户 + 环境 + 事件号」唯一去重，配合内部订单唯一 `PURCHASE` 流水，与现有单条 SQL 原子结算合并提交；补充监听 `checkout.session.async_payment_succeeded/failed`、`checkout.session.expired` 及退款/争议事件。
   - **现金退款与拒付分账**：与生图失败退积分（`REFUND`）严格区分；核验未用积分并预留后原路退款，成功写冲正流水、拒付冻结争议额度，不扣成负数、不删除历史、不把人像照片作为拒付申诉材料。
   - **次日对账与灰度回滚**：按商户/币种/账单时区逐单核对 `payment_orders`、`credit_ledger` 与渠道结算批次；上线门槛要求重复发分或错币种 **0 笔**、已付超 5 分钟未入账即告警；各市场/渠道设服务端新单开关，异常时立即停新单但保留旧单回调、查单与退款能力，绝不回滚钱包余额。

---

## 8. 外部资源配置、本地开发与质量验收测试

### 8.1 外部资源与环境变量清单（`.env.example`）

| 资源 | 是否必需 | 免费额度 / 费用 | 关键环境变量 |
| :--- | :--- | :--- | :--- |
| **Neon PostgreSQL** | 必需 | 0.5 GB 存储、190 计算小时/月免费 | `DATABASE_URL` |
| **Better Auth** | 必需 | 免费（本地生成 32+ 字符密钥） | `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `NEXT_PUBLIC_APP_URL` |
| **Google OAuth** | 必需 | 免费（回调 `/api/auth/callback/google`） | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| **Cloudflare Workers + 私有 R2** | 上线必需（本地自动模拟） | Workers 10万次/天；R2 10GB + 零出站费 | `R2_SIGNING_SECRET`（≥32 字符；桶绑定为 `STICKER_IMAGES`） |
| **AI 生图 Provider** | 正式生图必需（本地用 `mock`） | 按量计费（`mock` 免费） | `AI_IMAGE_PROVIDER` (`mock`\|`openai`\|`openai-relay`), `AI_IMAGE_API_BASE`, `AI_IMAGE_API_KEY`, `AI_IMAGE_MODEL`, `AI_IMAGE_QUALITY`, `AI_IMAGE_RESOLUTION` (`1K`\|`2K`\|`4K`) |
| **LLM 润色与主题策划** | 可选 | 按 Token 计费 | `LLM_ENHANCE_ENABLED`, `LLM_ENHANCE_API_BASE/KEY/MODEL`, `LLM_THEME_PLAN_*` |
| **Turnstile 与访问控制** | 可选（按需开启） | 免费 | `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET`, `AUTH_ACCESS_ALLOWLIST` |
| **积分规则** | 可选（有默认值） | — | `CREDITS_SIGNUP_BONUS`, `CREDITS_VIP_EMAILS`, `CREDITS_VIP_SIGNUP_BONUS`, `CREDITS_COST_3X3`, `CREDITS_COST_4X4`, `CREDITS_COST_STORE_ASSET` |
| **Stripe 支付** | 收费上线必需 | 无月费，仅成交手续费 | `PAYMENT_PROVIDER=stripe`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` |

### 8.2 本地开发启动流程

```bash
# 1. 安装依赖（Node.js 20+，CI/生产使用 Node 24）
npm install

# 2. 复制环境变量模板
cp .env.example .env.local
# 至少配置 DATABASE_URL、BETTER_AUTH_SECRET、R2_SIGNING_SECRET（32+ 字符随机串）
# 默认 AI_IMAGE_PROVIDER=mock，自动使用 OpenNext 本地模拟 R2 桶，零成本跑通全流程

# 3. 推送表结构到 Neon PostgreSQL
npm run db:push

# 4. 启动本地开发服务器
npm run dev
```

本地调试 Stripe Webhook 可运行：`stripe listen --forward-to localhost:3000/api/webhooks/stripe`。修改 `wrangler.jsonc` 绑定后运行 `npm run cf:types` 重新生成 `cloudflare-env.d.ts`。

### 8.3 测试矩阵与 PR 质量门禁（`.github/workflows/sticker-quality.yml`）

PR 触发 `Sticker quality` 工作流（Node 24），自动执行两阶段验证：

| 命令 | 验证范围 |
| :--- | :--- |
| `node --test tests/*.test.mjs` | 全部 Node 回归单测：PGlite 积分/订单原子性、防刷与访问控制、12 语与路由消息完整性、市场默认与 24 主题/18 画风、剧情分组、Prompt 安全与 README 画风一致性、R2 签名与 304、参考图/UUID/游标分页、导出规格与排序、R2 审计脚本、版本发布脚本 |
| `npm run typecheck` | TypeScript 全局严格类型检查（`tsc --noEmit`） |
| `npm run test:slicer` | 浏览器真实 Canvas/PNG/ZIP 回归（合成图验证整数切格、柔边透明还原、白眼/浅色保护、文字孔洞清理、EDT 白边与 ZIP 解码；加 `-- --serve` 可交互查看） |
| `npm run cf:build` + `npx wrangler deploy --dry-run` | OpenNext 构建、12 语全静态页产出校验与 Wrangler 打包预检 |
| `npm run test:home-ui` | 本地回环 Worker（默认 `http://127.0.0.1:4387`）验证首页游客/登录态 |
| `npm run test:localization-ui` | 本地 Worker 验证 12 语切换、首次加载与重载期间的控件状态、持久性、移动端宽度与阿拉伯语 RTL |
| `npm run test:verification-ui` | 本地 Worker 验证 Turnstile 登录弹窗、取消重试及 Studio 不触发验证 |
| `npm run test:admin-ui` | 单独挂载后台组件，用 Playwright 和本地接口夹具测试交互，无需管理员账号或线上数据 |
| `npm run test:pricing-ui` | 用本地会话、积分和结账接口夹具测试定价组件，加载项目样式检查套餐价格、余额与长流水备注的窄屏布局，无需开启付费页或连接 Stripe |
| `npm run test:export-ui` | 本地 Worker 从工作台与导出按钮实测 PNG、GIF 和 ZIP。整份测试复用一个浏览器进程，每个用例单独创建并关闭浏览器上下文。浏览器解码 PNG 和 GIF 首帧，Sharp 逐帧校验 GIF 的剧情、转场、透明度和时长，同时核对排序与打包内容 |

国际化测试在 Windows 默认使用 Edge，在其他系统默认使用 Chrome。可通过 `STICKER_TEST_BROWSER` 选择 `msedge`、`chrome`、`firefox` 或 `webkit`。本地 Worker 就绪后，运行 `npx --no-install playwright-core install firefox` 安装匹配版本，再设置 `STICKER_TEST_BROWSER=firefox` 运行 `npm run test:localization-ui`，可复测 Firefox 特有的表单状态恢复行为。

---

## 9. Cloudflare 生产发布、验收与回滚手册

### 9.1 生产目标与安全铁律

- **生产 Worker**：`sticker`
- **生产域名**：`https://sticker.jeremyxie.com`
- **Cloudflare Account ID**：`9198bde6a94accd267e7ead951ed037e`
- **强制红线**：
  1. 必须通过 `main` 分支的 `.github/workflows/deploy.yml` 在干净环境发布；**严禁**从包含 `.env.local` 的本地目录直接构建或发布（OpenNext 会将本地 env 文件嵌入生成模块）。
  2. 日常发布采用**上传版本并推广确切 UUID**，严禁改为 `push` 直接 `wrangler deploy`，严禁给日常 Token 提权管理域名/DNS。
  3. 严禁打印绑定值、Secret 或验证令牌；部署工作流内绝不自动运行数据库迁移。

### 9.2 GitHub Actions 双模式发布入口

| 场景 | 触发方式与参数 | 是否改动域名/路由/绑定 | 使用凭据与环境 |
| :--- | :--- | :--- | :--- |
| **日常代码/页面/静态资源更新** | 合并 PR 至 `main`（需仓库变量 `WORKER_AUTO_RELEASE=true`）或手动 `workflow_dispatch` 选 `mode=version` | **否**；仅上传并推广确切 Worker 版本 ID | `production` 环境 `CLOUDFLARE_API_TOKEN`（最小版本发布权限） |
| **基础设施变更**（Worker 名称、域名、路由、Cron、绑定、可观测性等） | 手动 `workflow_dispatch` 选 `mode=full` 且 `confirm_full` 填入 `sticker` | **会**；需环境人工审批后执行完整部署 | `production-infrastructure` 环境专用 `CLOUDFLARE_INFRA_API_TOKEN`（限制仅 `main` 且设 required reviewer，绝不回退日常 Token） |

两种模式共享同一生产并发组 `cloudflare-production`（不中断进行中发布），并支持可选输入 `expected_sha` 绑定已通过 E2E 验收的精确提交。关闭自动发布可将仓库变量 `WORKER_AUTO_RELEASE` 设为 `false`（不影响手动 `version`）。

### 9.3 发布流程与成功判定（`scripts/worker-release.mjs`）

1. **构建前验证（Node 24）**：`npm ci` → `node --test tests/*.test.mjs` → `npm run cf:build` → `npm run typecheck` → `npx wrangler deploy --dry-run`；若配置了 `NEXT_PUBLIC_TURNSTILE_SITE_KEY`，切流前自动拉起本地 Worker 运行 `npm run test:verification-ui`。
2. **线上基线与配置漂移拦截**：读取线上真实流量，确认唯一版本承载 100%，将原版本 UUID 写入 Actions Summary 作为回滚锚点。`version` 模式从线上版本注解 `github-main-<40位SHA>` 反查基线提交，确认是当前提交的祖先，并比对 `wrangler.jsonc/json/toml` 全文（含注释）；若存在任何配置漂移则中止并要求走审批制 `full` 发布。
3. **确切版本上传、绑定核对与切流**：
   - `version` 模式执行 `wrangler versions upload`（`--keep-vars`），从**当次命令结构化 JSONL 回执**提取唯一候选 UUID；校验注解提交、`R2_SIGNING_SECRET`、`STICKER_IMAGES`、`ASSETS`、已有全部绑定以及 Turnstile 双钥一致性（防止单钥上线）；二次确认线上仍是原版本后，才执行 `wrangler versions deploy <UUID>@100% --yes`。
   - 仅当日常发布刚上传的候选版本在 `wrangler versions view` 返回 `100146`（找不到版本）时，每 5 秒按同一回执 UUID 重查一次，含首次最多查询 4 次。仍不可读、返回其他错误或身份不符即停止，不重复上传或切流。查询成功后仍需通过全部校验和线上版本复查。
   - `full` 模式经审批后执行完整部署，失败时附带只读诊断（仅输出 API 操作名与 HTTP 状态码，不打印响应体或凭据）。
4. **上线后全量冒烟验收（`npm run verify:deployment`）**：
   - 验收开始时记录 CI 的 `.next/BUILD_ID`。切流后部分节点可能短暂返回旧 HTML，所有语言的公开页面共用 90 秒传播等待期，每 5 秒复查。只有构建 ID 尚未匹配时才额外等待，其他失败沿用最多 3 次尝试。仍未匹配则报告语言、路径和预期构建，不能用线上返回的 ID 替换验收基准。
   - 核对线上 100% 流量确为本次 UUID，校验线上精确构建 ID、全部 12 种语言公共页与静态资源、`/api/health` 返回 200、匿名 `/api/packs` 返回 401、禁用邮箱登录返回 `400 EMAIL_PASSWORD_DISABLED`，以及开启 Turnstile 时无令牌发起 Google 登录返回 `403 TURNSTILE_REJECTED`（`503` 或旧构建均判失败）。

### 9.4 失败处置与紧急回滚

- **切流前失败**：旧版本仍承载 100% 流量，核对 Summary 与 `npx wrangler deployments status`，修复缺失 Secret 或配置后重新发布。
- **切流后验收失败**：Actions 标红但**不会自动回滚**。
  1. 暂停自动发布（`WORKER_AUTO_RELEASE=false`），确认故障版本仍在承载流量；
  2. 使用同一账户执行回滚至 Summary 中记录的原版本 UUID：
     ```bash
     npx wrangler versions deploy <原版本-UUID>@100% --yes
     ```
  3. 复检流量分布、`/api/health`、多语言登录页与故障路径，记录失败与恢复的两个 UUID。
- **回滚边界**：版本回滚仅恢复 Worker 代码、静态资产与版本绑定，**不回滚 Neon 数据库记录、钱包余额、R2 对象或路由等基础设施**。
- **本地紧急恢复（仅限无 CI 应急）**：在不含 `.env.local` 的干净目录通过进程环境变量注入构建参数 → `npm run cf:build` → `npm run typecheck` → `npx wrangler deploy --dry-run` → 将运行时密钥置于构建目录之外的受保护文件执行 `npm run cf:deploy -- -- --secrets-file <绝对路径> --keep-vars` → 完整人工与脚本验收并记录新旧版本 ID。

---

## 10. 商业模式、竞争护城河与长期演进路线图

### 10.1 行业定位与单位经济模型警示

- **赛道交汇**：横跨数字社交表达（LINE 750 万+创作者、微信赞赏、Twitch/Discord Emotes）、宠物与情感消费，以及高毛利个性化实体印刷（POD）。相比聊天原生巨头（Apple Genmoji / Meta AI 仅出零散单张、不可还原真实宠物/人物且无法成套导出）和通用设计套件（Canva/Recraft 订阅贵且无表情包垂直工作流），StickerJam 聚焦 **“多参考图锁定高一致角色 + 一键成套 + 零成本端侧精抠与多平台投稿打包”**。
- **单位经济警戒**：单纯依赖 `$4.99` 一次性积分包且获客靠免费试玩摊销，若用户“做完一套即流失（One-and-Done）”，扣除支付手续费、AI 履约成本与免费用户分摊后难以覆盖海外买量 CAC。因此商业化必须同步依赖 **防刷止损 + 提升复购与客单价（Pro 订阅 / 实体 POD）+ 社交裂变获客**。

### 10.2 三层递进式市场切入点（GTM Wedge）

1. **第一层（病毒获客尖刀）— 毛孩子 / 萌娃 / 情侣专属数字分身**：以高情感溢价切入宠物主与情侣，通过专属专题页和「一键印成防水模切贴纸页 / 亚克力挂件（对接 Printful/Printify/Gelato 或国内柔性快印）」实现数字引流 + 实体高毛利变现。
2. **第二层（高复购现金牛）— 跨平台表情包创作者 & 主播生产工厂**：服务 LINE / KakaoTalk / 微信投稿创作者与 Twitch / Discord 主播，推出 Creator Pro 订阅（解锁角色基因库、单格重绘、商用授权书与多平台过审包）。
3. **第三层（高客单 B2B/SMB）— 中小品牌与远程团队吉祥物套件**：输出 Slack/飞书自定义表情与 300DPI/CMYK 包装贴纸印刷源文件。

### 10.3 五大长期复利护城河

单纯的 Prompt、外部生图模型与基础网格切图均属**伪护城河**（极易被复刻）；真正壁垒来自五维共振：

1. **Character DNA 角色基因库（切换成本）**：将「角色（如我家橘猫）」升级为一等公民对象，沉淀标准化视觉锚点，在节日与热点来临时一键续画第 2~10 套。
2. **端到端垂直工作流深度**：融合零错字矢量排版层、单格局部一致性重绘、柔边透明抠图 + EDT 模切白边/印刷刀版线，以及 Telegram Bot 直装、WhatsApp `≤100KB` WebP、LINE/微信/KakaoTalk 全套投稿打包。
3. **热梗模板与 Remix 社交裂变飞轮**：结合全球节庆日历与每周热梗广场，提供公开分享卡片与「用我的宠物/头像一键拍同款（Remix）」低成本增长闭环。
4. **专有偏好质量数据飞轮**：脱敏沉淀单格重绘、删格与下载偏好，反哺自动化视觉质检，拉高一次成片可用率。
5. **边缘与端侧卸载的结构性成本护城河**：继续保持 R2 零出站费与浏览器端算力卸载，结合分级模型路由与端侧 AI 抠图压缩综合履约成本。

### 10.4 工程现状复盘与下一阶段演进 Backlog

**已落地里程碑**（原审计与优化项已完成）：
- 18 种画风预览全面 WebP 化、全站补齐 Footer/隐私/条款声明、12 种语言与 7 套区域原生主题及 `MarketProfile` 区域默认上线、8 大平台导出规格与编码后真实体积校验、单条 SQL 原子积分/订单结算与 `clientRequestId` 防重、存储优先可重试删除与共享参考图保护、作品库服务端游标分页/检索与私有 WebP 缩略图、边缘 `get-session` 快速路径与路由级 i18n 裁剪、柔边覆盖率抠图/浅色保护/文字孔洞清理/渐进下采样与拖拽重排。

**下一阶段优先演进清单**：
1. **断线找回与异步任务队列**：完善前端未落盘请求标识恢复视图；结合实际断线比例与流量规模，择机升级 Cloudflare Workers Paid + 异步任务队列（Queues）与进度推送，摆脱页面必须保持打开的约束。
2. **多渠道支付与本土登录**：按第 7.2 节选路，完成 Stripe 异步事件/退款/对账补强与获批市场钱包开通；若拓展大陆市场，先评估本地可达的验证码登录与境内收单方案。
3. **单格局部重绘与角色基因库（Character DNA）**：允许花费少量积分（如 2 积分）单独重绘崩坏单格，并推出独立「我的角色」资产管理与跨套复用。
4. **区域深化与新语种扩张**：新增韩系松弛线稿/日台大字等区域特色画风、印度 Hinglish 配文支持、区域化聊天气泡实景预览，并优先拓展泰语（`th`）、越南语（`vi`）、俄语（`ru`）。
5. **移动端端侧切图性能压测与未来真动图**：基于 2048×2048 4×4 固定样本实测移动端 P95 预览耗时，按需评估 Web Worker 卸载；远期在单张精修面板以按需加购形态引入「静态定稿 → I2V 单图活化」真动图能力。
