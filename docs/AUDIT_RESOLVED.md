# StickerJam 主干复审：已解决问题

**40 项修复已合入 `main`：P1 13 项、P2 18 项、P3 9 项，未发现可确认的 P0。** 最后一个修复提交 `3c383b9` 通过 248 项 Node 测试、27 项切图检查和 78 项浏览器 E2E。另有 [9 项待验证或待决策事项](./AUDIT_REMAINING.md)，不计作已确认缺陷。

- **范围**：[577bfa5（#105）至 3c383b9（#146）](https://github.com/Xiejiayun/sticker/compare/577bfa56acfb3c8c7a19a276909be46c65ad03de...3c383b92494d8ef9aba8bc1e51722636352ce20e)。覆盖首页与导航、Studio、作品库、切图与投稿、后台列表、报价与退款、接口异常、国际化、键盘操作、脚本加载与冗余代码。#106–#131 修复 26 项；[初版报告](https://github.com/Xiejiayun/sticker/pull/132)合并后复测又发现问题，#133–#146 追加修复 14 项。报告 PR 不计入修复数。
- **流程**：每个独立问题从最新远端主干处理，检查通过后 squash 合并，再同步 `origin/main`。表中短 SHA 是合并提交，不是开发分支的提交。每项均可通过 PR、CI 和该提交的发布记录核对。
- **分级**：P0 为核心服务整体不可用或大范围严重损失；P1 为可能丢失用户工作、重复提交或误报积分结算等高影响问题；P2 为部分流程受阻、结果不一致、明显性能浪费或关键交互问题；P3 为局部可读性、焦点、用词或冗余代码问题。

## P1：保护草稿，避免重复提交和误报结算（13）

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
| [#137](https://github.com/Xiejiayun/sticker/pull/137) `5a4c7f7` | 投稿报价未到或失败时仍能按默认 5 积分提交，实际按服务端现价预扣。五类生成按钮等到有效报价才启用，15 秒超时后可重试。提交时核对 `expectedCreditCost`，变价返回 409，需用户重新确认。 | 12 语、320px 下模拟 503 → 重试 → 7 分提交 → 409 → 11 分，只发一次 POST。高报、低报均无预扣或生成，手动导出不受阻。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50541714114) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50542057661) |
| [#138](https://github.com/Xiejiayun/sticker/pull/138) `c03c619` | 生成中切到聊天模式会丢投稿输入、解除提交锁和离页提醒。按作品保留工坊状态，隐藏时暂停预览并释放预览 URL，继续接收结果。 | 旧版能提交两个不同请求 ID；修复后模拟延迟返回 402 或 201，两种情况各仅一次 POST。4 语、两种屏宽共 80 次输入保留与 URL 释放检查，聊天 ZIP 可用。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50543229903) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50543638937) |
| [#140](https://github.com/Xiejiayun/sticker/pull/140) `81f5dc4` | 角色预览和投稿物料退款两次未确认仍声称已退款。两条接口共用失败处理，保留原错误并返回 `refundPending`，不返回预扣余额；客户端提示待确认并刷新余额。 | 覆盖重试成功、持续失败、切换账户和刷新失败。12 语 × 两个入口各一次 POST、一次刷新；旧余额 100 迟到也不覆盖新值 77。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50547299640) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50547803280) |
| [#141](https://github.com/Xiejiayun/sticker/pull/141) `d76b6c7` | 再锁定已抵扣角色时仍显示 8 分并重发抵扣 ID，实际需 10 分。按预览分别记录可用金额，直接完成、轮询完成和断线找回只清除对应抵扣。 | 先用优惠 8 分 → 复用该角色 10 分且不发旧抵扣 ID → 另选未用预览 8 分。失败退款后仍可重试。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50548936461) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50549408940) |
| [#142](https://github.com/Xiejiayun/sticker/pull/142) `02bfc92` | Studio 忽略运行时报价，草稿中的抵扣也可能已用。复用余额请求读取价格，预览和整套生成提交显示净价。服务端先恢复已受理的同 ID 作品；涉及抵扣时在扣款 SQL 内比对净价，不符返回 409。 | 旧版 3 项服务端、2 项浏览器回归失败。PGlite 排队复用抵扣 6 次，1 次预扣、5 次重新报价。12 语 × 两个入口验证变价提示，不自动重提。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50550916328) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50551360546) |

#137 和 #142 的报价字段对旧客户端可选。价格和抵扣仍由服务端计算；客户端报价只用于确认，不用于定价。#108 和 #140 修正的是退款状态和恢复行为，不代表所有外部结算已经完成。

## P2：流程、数据一致性与性能（18）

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
| [#134](https://github.com/Xiejiayun/sticker/pull/134) `ebf7955` | 导出模式、平台和投稿素材只靠视觉区分，多个同名缩略图难以辨认。补充 `aria-pressed`、`aria-expanded` 和按本地化标题命名的素材组。 | 用 Enter、空格切换。320px 下 12 语共 33 种平台组合，每次仅一个平台选中；31 个末张选择器均有分组、已选且可见。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50534658458) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50535090841) |
| [#136](https://github.com/Xiejiayun/sticker/pull/136) `86012ec` | 迟到的历史列表或生成结果会覆盖手选裁剪和模板。分开记录素材来源选择与可用的 AI 图片，只为未编辑项恢复默认选择，旧列表不覆盖新图。 | 延迟 GET、POST 均有回归。对比两份微信 ZIP，手选图标、横幅、致谢图逐字节一致，未编辑封面和引导图恢复。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50538506966) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50538885016) |
| [#139](https://github.com/Xiejiayun/sticker/pull/139) `2bb95ca` | 存储未配置或查询异常被当成 200 空列表，还给出可用报价。保留登录和归属校验，读取失败返回 503 且无报价，真实空列表仍返回 200。 | 320px 下 503 后重试恢复历史封面和 8 分报价，手选第 16 张图标未改变；2 次 GET、0 次 POST。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50544695219) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50545150995) |
| [#143](https://github.com/Xiejiayun/sticker/pull/143) `1f8c4ff` | Studio 第三步的角色按钮组不能收缩，320px 下英文页面宽 331px、法语宽 395px。限制按钮组最大宽度并允许换行。 | 12 语 × 锁定与未锁定 × 6 种宽度共 144 组：越出卡片 17 组、越出视口 12 组、整页横移 11 组，修复后均为零。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50552461074) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50552964252) |

## P3：可读性、键盘体验与代码清理（9）

| PR · 合并提交 | 问题与修复 | 回归证据 | 记录 |
| --- | --- | --- | --- |
| [#122](https://github.com/Xiejiayun/sticker/pull/122) `ed0e922` | 删除确认按钮在窄屏断字。让按钮组换行，文案保持完整，确认和取消按钮高至少 36px。 | 320px 下 12 种语言的行框和边界检查；取消不发 DELETE。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50514898507) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50515276239) |
| [#126](https://github.com/Xiejiayun/sticker/pull/126) `dabe25f` | 键盘打开或取消删除后焦点落到页面主体。保留按钮节点，先聚焦取消，Esc 返回同一卡片。 | 在第二张卡片用 Enter、空格、Shift+Tab 和 Esc 操作，核对焦点与零删除请求。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50518553890) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50518966144) |
| [#127](https://github.com/Xiejiayun/sticker/pull/127) `f551c47` | 7 种语言把切图入口译成名词。修正阿、德、西、法、印地、印尼、葡语的操作用词及相关提示。 | 12 语窄屏检查切图、重制、确认、取消；抽查截图并核对目标作品 ID。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50519632534) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50519977849) |
| [#130](https://github.com/Xiejiayun/sticker/pull/130) `ec898f6` | 开启分享能力时，英文 Copy 仅余 5px，实际需 28px。排序与分享成组，复制和下载文字按卡片宽度换行。 | 320px 下 12 语逐控件检查复制、已复制和原图下载；模拟剪贴板收到非空 PNG。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50525293181) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50525658623) |
| [#133](https://github.com/Xiejiayun/sticker/pull/133) `8842e2a` | 页面宽度正常时，异步图标仍可能把已选末张缩略图右推约 9.67px。按平台尺寸预留图标位置，不再等图片就绪才占位。 | 受控时钟在旧版稳定复现，修复后原可见性断言与新位置断言连续 5 轮通过。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50531835208) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50532199900) |
| [#135](https://github.com/Xiejiayun/sticker/pull/135) `90ca255` | 微信横幅或赞赏引导图换图后焦点落到页面主体，Tab 跳过下一格。选择结束时把焦点交还原槽位按钮。 | 320px 下 12 语 × 两组选择器均能重选末格、反向移焦；另核对 Tab 连续编辑相邻格。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50536544122) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50536972923) |
| [#144](https://github.com/Xiejiayun/sticker/pull/144) `6aeba8d` | 第三步返回按钮在 640px 以下完全隐藏文字，导致无障碍名称为空。移动端仅在视觉上隐藏标签，桌面仍显示。 | 12 语 × 320/639/640/1366px 共 48 组，无名按钮从 24 个降为零。返回保留输入且不发 POST，移动按钮仍为 46×34px。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50553992449) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50554378580) |
| [#145](https://github.com/Xiejiayun/sticker/pull/145) `8470ca5` | 阿语步骤从右向左，前进和返回箭头却指反方向。仅翻转首页、法律页、Studio、导出和后台分页的逻辑导航图标。 | 英、阿语三种屏宽实测 36 个导航箭头、6 组分镜和 18 个调序图标，另检查三个后台分页组件。物理调序和 GIF 帧序不变。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50555807807) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50556259924) |
| [#146](https://github.com/Xiejiayun/sticker/pull/146) `3c383b9` | 生成后已直达导出，测试和设计文档却仍引用废弃中间页，页面也下发了多余文案。删除 `GenerationComplete` 及每种语言 17 个无引用键；按路由一次解析源文件，检查缺失键和未使用键。 | 新检查在旧版发现两处配置问题。12 语均可从模拟生成直接下载含 9 张 PNG 的 ZIP，再返回创作；无作品 ID 的提示正确本地化。 | [CI](https://github.com/Xiejiayun/sticker/actions/runs/50557320716) · [发布](https://github.com/Xiejiayun/sticker/actions/runs/50557730954) |

## 性能测量

### 作品库脚本：拆包与预取分开看

本地打包 Worker，Edge 320×800，中文作品库、单件已完成作品夹具。每版各 3 个新浏览器上下文。资源大小取 `encodedBodySize`；网络静默列是 `networkidle` 时所有脚本字节数合计的中位数，包含预取。

| 版本 | 路由与布局清单脚本 | 网络静默时所有脚本 |
| --- | ---: | ---: |
| #114 `78973ee` | 241,633 B | 380,466 B |
| #115 `8de2b82` | 143,735 B | 380,314 B |
| #116 `4318e43` | 144,039 B | 149,667 B |

#115 使构建报告中的作品库 First Load JS 从 235 降至 138 kB，清单脚本减少 **40.5%**，HTML 从 6,999 增至 7,839 B。由于仍会预取编辑器，静置脚本量几乎不变。#116 再将静置脚本量相对 #115 减少 **60.6%**。两组百分比的口径不同，不能相加，也不是生产延迟、LCP 或全站流量的降幅。

### 路由文案：构建文件大小

对比 #145 和 #146 的 12 语未压缩 React Server Components（RSC）构建文件。11 种非英文 Studio 页面各少 20 条消息，减少 **1,182–2,586 B**；例如简中从 99,017 降至 97,812 B，阿语从 163,937 降至 162,194 B。作品详情各少 2 条，减少 **114–258 B**。英语大小不变，另 7 个路由的消息内容不变。词库删除数与页面减少数不同，因为部分消息仍供其他页面使用。这里没有测量传输压缩率或响应时间。

## 合并后复审

每轮合并后重新获取远端 `main`，核对合并提交和验证过的文件树一致，再在独立工作树上复测。表中列出主要复审节点，数字为各自通过数；未全过时标明通过数与总数，补充检查不重复计入 E2E。

| 主干提交 | Node | 切图 | Worker E2E | 补充检查与下一步 |
| --- | ---: | ---: | ---: | --- |
| `4318e43` | 233 | 27 | 49 | 延迟返回策划结果，发现手工输入被覆盖，继续修复 Studio、作品库和后台。 |
| `f551c47` | 243 | 27 | 57 | 无字模式往返、旧链接刷新复现丢稿，进入 #128、#129。 |
| `a30a35a` | 243 | 27 | 61 | 页面整体未横向溢出，但截图和控件宽度暴露复制按钮截字，进入 #130。 |
| `ec898f6` | 243 | 27 | 62 | 16 格切到投稿模式并等缩略图加载，复现整页溢出，进入 #131。 |
| `6513d6f` | 243 | 27 | 63 | 12 语 × 320、390、640、1024、1366px 共 60 组，另在英文 320px 切换 8 个投稿平台，未发现页面和控件越界。键盘调序、模拟分享文件序号、返回聊天模式均通过。 |
| `d6a1447` | 243 | 27 | **62/63** | #132 仅改文档，[CI](https://github.com/Xiejiayun/sticker/actions/runs/50529398597)和[发布](https://github.com/Xiejiayun/sticker/actions/runs/50529798722)均通过，但本地复跑发现第 16 张缩略图偶发被截。控制图标加载时序后稳定复现，进入 #133。 |
| `8842e2a` | 243 | 27 | 64 | 两项缩略图用例又连续通过 3 轮。键盘切换平台时选中语义仍缺失，进入 #134。 |
| `ebf7955` | 243 | 27 | 65 | 素材分组可辨；换图后焦点丢失，进入 #135。 |
| `90ca255` | 243 | 27 | 66 | 英、中、阿、日语两种屏宽复测换图和调序。延迟历史素材返回时手动选择被替换，进入 #136。 |
| `86012ec` | 243 | 27 | 68 | 对比 ZIP 验证手动选择；继续延迟素材列表发现未获报价也能生成，进入 #137。 |
| `5a4c7f7` | 244 | 27 | 70 | 变价需重新确认；在途生成时切换模式可再次提交，进入 #138。 |
| `c03c619` | 244 | 27 | 72 | 切换模式不再丢稿。继续核对列表接口，发现异常和空列表无法区分，进入 #139。 |
| `2bb95ca` | 245 | 27 | 72 | 验证存储恢复；追踪生成失败响应，发现两处未确认退款被报为成功，进入 #140。 |
| `81f5dc4` | 247 | 27 | 74 | 两个入口的退款待确认状态和余额刷新通过；复用已抵扣的预览出现旧价，进入 #141。 |
| `d76b6c7` | 247 | 27 | 74 | 同一页面复用角色显示正确；扩展到过期草稿和运行时调价，进入 #142。 |
| `02bfc92` | 248 | 27 | 76 | 24 组变价提示均完整可聚焦；额外测量发现角色操作组越出卡片，进入 #143。 |
| `1f8c4ff` | 248 | 27 | 77 | 布局复测通过；窄屏返回按钮没有无障碍名称，进入 #144。 |
| `6aeba8d` | 248 | 27 | 77 | 返回按钮名称恢复，截图显示阿语箭头与步骤顺序相反，进入 #145。 |
| `8470ca5` | 248 | 27 | 78 | 检查导航方向与物理调序后，复审生成到导出的真实路径，发现废弃中间页及冗余文案，进入 #146。 |
| `3c383b9` | 248 | 27 | 78 | 另复跑 10 项时序回归，覆盖迟到的素材、切换模式、缩略图、变价、抵扣、退款与断线恢复，全部通过。该轮未再复现新的阻塞项。 |

## 如何核对结果

- **本地与 PR**：[质量工作流](../.github/workflows/sticker-quality.yml)列出了 `regression`、`export-e2e` 两项检查。`3c383b9` 对应的代码使用 Node 24 和 `npm ci` 安装依赖，`node --test tests/*.test.mjs` 与 `npm run test:slicer` 通过，`npm run cf:build` 生成 84 个静态页面，`npm run typecheck` 与 `npx wrangler deploy --dry-run` 通过。该版本主干 Node 和浏览器复测均无失败或跳过。
- **浏览器覆盖**：本地回环地址上的打包 Worker，运行[首页](../tests/home-entry.browser.mjs)、[国际化](../tests/localization.browser.mjs)、[验证弹窗](../tests/verification-prompt.browser.mjs)和[工作台、作品库及导出](../tests/export-ui.browser.mjs)四组测试。E2E 数按 Node 报告计，含子测试。浏览器真实执行切图、编码、下载和文件校验；会话、账户数据、生成及外部服务按用例使用测试夹具。后台另有[数据库和组件回归](../tests/admin.test.mjs)。
- **发布与验收**：逐项按合并 SHA 核对 [main 自动发布](../.github/workflows/deploy.yml)，确认版本上传、校验、提升及 `Verify deployed pages and APIs` 步骤成功。[线上验收脚本](../scripts/verify-deployment.mjs)检查实际构建标识、语言页面、静态资源及接口响应。它不是付费生图、支付或真机 E2E。本轮没有手工部署或数据库迁移。
