# StickerJam 主干复审：已解决问题

**26 项修复均已合入 `main`：P1 8 项、P2 14 项、P3 4 项。** 本轮没有确认 P0。最后一次在合并后的 `6513d6f` 上验证：243 项 Node 测试、27 项切图检查、63 项浏览器 E2E 全部通过。另见[遗留与待验证事项](./AUDIT_REMAINING.md)。

- **范围**：[577bfa5（#105）至 6513d6f（#131）](https://github.com/Xiejiayun/sticker/compare/577bfa56acfb3c8c7a19a276909be46c65ad03de...6513d6f447d257285f5764572d47f12380acc448)。覆盖首页与导航、Studio、作品库、切图与投稿、后台列表、接口异常、国际化、键盘操作和脚本加载。清单只统计修复，不含报告本身。
- **流程**：每个独立问题从最新远端主干处理，检查通过后 squash 合并，再同步 `origin/main`。表中短 SHA 是合并提交，不是开发分支的提交。每项均可通过 PR、CI 和该提交的发布记录核对。
- **分级**：P0 为核心服务整体不可用或大范围严重损失；P1 为可能丢失用户工作、误报积分结算等高影响问题；P2 为部分流程受阻、结果不一致、明显性能浪费或关键交互问题；P3 为功能仍可完成的局部可读性、焦点或用词问题。

## P1：避免丢稿和误报结算（8）

| PR · 合并提交 | 问题与修复 | 回归证据 | 记录 |
| --- | --- | --- | --- |
| [#106](https://github.com/Xiejiayun/sticker/pull/106) `52c0658` | 预览查询短暂失败被当成图片不存在，自动保存会清空照片和锁定角色。区分存储不可用与确实缺失，恢复完成或用户明确放弃前保留草稿。 | 存储查询失败返回 503 而非部分成功的 200；异常响应、离开页面、重试恢复均覆盖。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50492914878) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50493257023) |
| [#107](https://github.com/Xiejiayun/sticker/pull/107) `0aca627` | Remix 加载失败仍覆盖先前草稿并跳转。先核对作品 ID，确认新稿写入成功后才打开编辑器。 | 详情 503、错误 ID、存储配额不足均不丢旧稿；成功时打开正确作品。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50495103868) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50495445147) |
| [#108](https://github.com/Xiejiayun/sticker/pull/108) `01bd1ec` | 生成失败且退款未确认时，界面却宣称已退款。保留上游错误和 `refundPending`，不构造已结算的作品或余额，按原请求 ID 查状态。 | 退款处理不可用、刷新、6.5 分钟轮询上限和手动复查全程只有一次生成 POST。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50497191011) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50497531224) |
| [#117](https://github.com/Xiejiayun/sticker/pull/117) `3e78c28` | 迟到或不完整的 AI 策划结果覆盖手写内容。上下文变化时取消请求，设 35 秒超时，写入前校验格数、顺序、动作和配文。 | 延迟响应不覆盖编辑，残缺计划不落盘；完整重试可应用。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50509593448) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50509969328) |
| [#118](https://github.com/Xiejiayun/sticker/pull/118) `f72efba` | 规划 9 格实际请求并改写 16 格，粘贴等批量操作会清空隐藏编辑。只替换当前可见范围。 | 4×4 编辑第 16 格，切到 3×3 规划、粘贴和补空，再切回时隐藏内容保留。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50510778055) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50511062650) |
| [#119](https://github.com/Xiejiayun/sticker/pull/119) `5ef81cc` | 重选当前主题会重置配文和动作。共用选择逻辑忽略相同主题 ID，保留显式重置和真正切换。 | 普通、自定义、漫画主题重选均不丢编辑；重置仍生效。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50511652434) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50511990195) |
| [#128](https://github.com/Xiejiayun/sticker/pull/128) `be8bfe1` | 无字模式会清空手写配文、回退语言、填回主动留白。分离草稿语言和隐藏状态，不让隐藏文字或其派生动作参与无字生成。 | 英文界面编辑日文，开关无字、刷新、修改动作、补空并检查 POST；显式清空仍有效。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50522033410) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50522416984) |
| [#129](https://github.com/Xiejiayun/sticker/pull/129) `a30a35a` | 刷新时入口参数覆盖新画风、主题和步骤，Remix 可能混用两组内容。将当前历史条目与草稿配对，区分恢复和新入口。 | 普通预设及 Remix 各验证连续刷新、重新打开同一链接；刷新保留编辑，新入口仍应用预设。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50523185433) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50523511672) |

## P2：流程、数据一致性与性能（14）

| PR · 合并提交 | 问题与修复 | 回归证据 | 记录 |
| --- | --- | --- | --- |
| [#109](https://github.com/Xiejiayun/sticker/pull/109) `36e60f9` | 旧分页结果混入新搜索。按查询取消请求、清除过期游标，追加失败时保留已加载作品和焦点。 | 延迟返回的第二页不进入新搜索；失败可从原游标重试。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50498269944) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50498585762) |
| [#110](https://github.com/Xiejiayun/sticker/pull/110) `f4d8767` | 已完成作品缺图时详情空白、作品库一直转圈。提供缺图提示、缩略图回退及刷新原作品详情的入口，不重新生成。 | 覆盖无图、过期链接、缩略图失败；恢复后 ZIP 包含 9 张 PNG。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50499173631) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50499485011) |
| [#111](https://github.com/Xiejiayun/sticker/pull/111) `b29151d` | 导出页对终止错误仍重复轮询。401/404 立即结束，只对暂时性失败执行有上限的退避重试。 | 模拟时钟推进后不再读终止任务，503 后可以恢复。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50500447291) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50500710006) |
| [#112](https://github.com/Xiejiayun/sticker/pull/112) `258728f` | 后台用户、作品、账单各有重复请求逻辑，旧结果会覆盖新筛选。提取 `useAdminList`，只展示当前 URL 和刷新轮次的数据。 | 三个组件使用合成数据复测延迟成功、错误和换筛选；旧请求取消，不覆盖新计数。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50501467642) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50501761060) |
| [#113](https://github.com/Xiejiayun/sticker/pull/113) `a5a483d` | 积分不足时引导用户去已关闭的付费页。沿用现有开关，关闭时只说明所需积分，清理失效提示。 | 本地分别验证关闭和开启时的 404/200、12 语提示；未改生产计费开关。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50502668022) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50503024451) |
| [#114](https://github.com/Xiejiayun/sticker/pull/114) `78973ee` | 作品库计数残留英文，筛选选中态不明确。复用带参数的消息模板，补充搜索名称和 `aria-pressed`。 | 320px 下逐一检查 12 种语言的计数、切换和空结果。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50504658951) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50504907617) |
| [#115](https://github.com/Xiejiayun/sticker/pull/115) `8de2b82` | 展示作品名就要下载全套预设。改用服务端名称映射，提取 `pack-remix`，点击重制时并行加载逻辑与详情。 | 预设、自定义和历史 ID 名称回归；首屏脚本测量见下表。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50506429548) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50506723112) |
| [#116](https://github.com/Xiejiayun/sticker/pull/116) `4318e43` | 进入作品库就预取 Studio 和切图页，抵消拆包收益。重编辑器链接改为聚焦、悬停或触摸时预取。 | 静置不发编辑器请求；三种交互均能触发预取，键盘可打开所选作品。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50507701666) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50508010541) |
| [#120](https://github.com/Xiejiayun/sticker/pull/120) `aec7eac` | 预设主题编辑后无法收起格子编辑器。只在恢复已编辑草稿时自动展开，尊重后续手动折叠。 | 390×844 下检查展开状态、摘要、重新打开和跨语言恢复。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50512594641) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50512952615) |
| [#121](https://github.com/Xiejiayun/sticker/pull/121) `6f8a945` | 删除期间切换搜索会误扣新列表计数或被过期快照覆盖。绑定账户，同查询就地更新，跨查询刷新当前结果。 | 新搜索已完成或仍在途时都不再将 `1/2` 错改为 `1/1`；覆盖 409、502 与重试。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50513828023) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50514171933) |
| [#123](https://github.com/Xiejiayun/sticker/pull/123) `3da248e` | 删除当前页最后一件会误报空库。还有游标时按当前筛选补载第一页；真正空库不多发请求。 | 25 件本地样例连续删除首屏 24 件，只补读一次并显示第 25 件。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50515877410) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50516249094) |
| [#124](https://github.com/Xiejiayun/sticker/pull/124) `4cadf8d` | 无钱包用户显示 0，却排在正余额之前。排序按显示值 0 处理，接口保留 `null`，不创建钱包。 | PGlite 执行真实服务查询，覆盖 85 积分、零余额、无钱包及跨页排序。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50516804178) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50517166193) |
| [#125](https://github.com/Xiejiayun/sticker/pull/125) `d076441` | 同时间记录在后台翻页时重复或缺失。用户、作品、订单与流水保留主排序，追加唯一主键打破并列。 | 静态 65 条样例、3 个创建时间，原先只能遍历 59–64 个不同 ID；8 种排序场景修复后均为 65/65。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50517713701) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50518003837) |
| [#131](https://github.com/Xiejiayun/sticker/pull/131) `6513d6f` | 16 张作品切到投稿模式后，缩略图把 320px 页面撑至 728 或 894px。显式设可收缩的单列，缩略图条内部滚动，桌面保留两栏。 | 英、中、阿语在 320/640px 能选到第 16 张，文档不横移；合并后额外验证 60 组布局和 8 个平台切换。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50527463335) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50527866066) |

## P3：可读性与键盘体验（4）

| PR · 合并提交 | 问题与修复 | 回归证据 | 记录 |
| --- | --- | --- | --- |
| [#122](https://github.com/Xiejiayun/sticker/pull/122) `ed0e922` | 删除确认按钮在窄屏断字。让按钮组换行，文案保持完整，确认和取消按钮高至少 36px。 | 320px 下 12 种语言的行框和边界检查；取消不发 DELETE。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50514898507) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50515276239) |
| [#126](https://github.com/Xiejiayun/sticker/pull/126) `dabe25f` | 键盘打开或取消删除后焦点落到页面主体。保留按钮节点，先聚焦取消，Esc 返回同一卡片。 | 在第二张卡片用 Enter、空格、Shift+Tab 和 Esc 操作，核对焦点与零删除请求。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50518553890) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50518966144) |
| [#127](https://github.com/Xiejiayun/sticker/pull/127) `f551c47` | 7 种语言把切图入口译成名词。修正阿、德、西、法、印地、印尼、葡语的操作用词及相关提示。 | 12 语窄屏检查切图、重制、确认、取消；抽查截图并核对目标作品 ID。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50519632534) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50519977849) |
| [#130](https://github.com/Xiejiayun/sticker/pull/130) `ec898f6` | 开启分享能力时，英文 Copy 仅余 5px，实际需 28px。排序与分享成组，复制和下载文字按卡片宽度换行。 | 320px 下 12 语逐控件检查复制、已复制和原图下载；模拟剪贴板收到非空 PNG。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50525293181) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50525658623) |

## 性能测量：拆包与预取分开看

本地打包 Worker，Edge 320×800，中文作品库、单件已完成作品夹具。每版各 3 个新浏览器上下文。资源大小取 `encodedBodySize`；网络静默列是 `networkidle` 时所有脚本字节数合计的中位数，包含预取。

| 版本 | 路由与布局清单脚本 | 网络静默时所有脚本 |
| --- | ---: | ---: |
| #114 `78973ee` | 241,633 B | 380,466 B |
| #115 `8de2b82` | 143,735 B | 380,314 B |
| #116 `4318e43` | 144,039 B | 149,667 B |

#115 使构建报告中的作品库 First Load JS 从 235 降至 138 kB，清单脚本减少 **40.5%**，HTML 从 6,999 增至 7,839 B。由于仍会预取编辑器，静置脚本量几乎不变。#116 再将静置脚本量相对 #115 减少 **60.6%**。两组百分比的口径不同，不能相加，也不是生产延迟、LCP 或全站流量的降幅。

## 合并后复审

以下为从远端主干重新同步后执行的本地检查，数字是各自通过数，不将补充检查并入 E2E。每轮均完成 Node 24 锁定依赖安装、Worker 构建、类型检查与 Wrangler 发布预演。

| 主干提交 | Node | 切图 | Worker E2E | 补充检查与下一步 |
| --- | ---: | ---: | ---: | --- |
| `4318e43` | 233 | 27 | 49 | 延迟返回策划结果，发现手工输入被覆盖，继续修复 Studio、作品库和后台。 |
| `f551c47` | 243 | 27 | 57 | 无字模式往返、旧链接刷新复现丢稿，进入 #128、#129。 |
| `a30a35a` | 243 | 27 | 61 | 页面整体未横向溢出，但截图和控件宽度暴露复制按钮截字，进入 #130。 |
| `ec898f6` | 243 | 27 | 62 | 16 格切到投稿模式并等缩略图加载，复现整页溢出，进入 #131。 |
| `6513d6f` | 243 | 27 | 63 | 12 语 × 320、390、640、1024、1366px 共 60 组，另在英文 320px 切换 8 个投稿平台，未发现页面和控件越界。键盘调序、模拟分享文件序号、返回聊天模式均通过。 |

## 如何核对结果

- **本地与 PR**：[质量工作流](../.github/workflows/sticker-quality.yml)列出了 `regression`、`export-e2e` 两项检查。最终构建产生 84 个静态页面，`npm run typecheck` 与 `npx wrangler deploy --dry-run` 通过。`node --test tests/*.test.mjs` 和浏览器测试均无失败或跳过，切图检查由 `npm run test:slicer` 独立运行。
- **浏览器覆盖**：本地回环地址上的打包 Worker，运行[首页](../tests/home-entry.browser.mjs)、[国际化](../tests/localization.browser.mjs)、[验证弹窗](../tests/verification-prompt.browser.mjs)和[工作台、作品库及导出](../tests/export-ui.browser.mjs)四组测试。E2E 数按 Node 报告计，含子测试。浏览器真实执行切图、编码、下载和文件校验；会话、账户数据、生成及外部服务按用例使用测试夹具。后台另有[数据库和组件回归](../tests/admin.test.mjs)。
- **发布与验收**：逐项按合并 SHA 核对 [main 自动发布](../.github/workflows/deploy.yml)，确认版本上传、校验、提升及 `Verify deployed pages and APIs` 步骤成功。[线上验收脚本](../scripts/verify-deployment.mjs)检查实际构建标识、语言页面、静态资源及接口响应。它不是付费生图、支付或真机 E2E。本轮没有手工部署或数据库迁移。
