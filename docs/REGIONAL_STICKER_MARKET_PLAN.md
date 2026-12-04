# 贴纸酱 StickerJam — 全球分区域表情包本土化与市场定制实施计划

> **文档类型**：全球区域市场策略 × 本土化内容候选库 × 画风适配方案 × 工程落地路线图  
> **适用范围**：StickerJam 已支持的 12 个语言市场（`zh` / `zh-TW` / `ja` / `ko` / `en` / `es` / `pt` / `fr` / `de` / `ar` / `hi` / `id`）及下一阶段高潜扩展市场（`th` / `vi` / `ru`）  
> **相关文档**：[多语言与本地化架构](./LOCALIZATION.md) · [UI 与全球市场战略分析](./STRATEGIC_UI_MARKET_ANALYSIS.md) · [架构设计与开发规划](./DESIGN_PLAN.md)

---

## 一、核心痛点诊断：为什么“中国打招呼表情包直译全球”行不通？

当前 StickerJam 已经打通了 12 种 UI 语言与 12 种贴纸配文语言，具备非常好的国际化工程底座。但对照线上代码现状，**内容层和默认配置层仍然高度“中国微信中心化”**，直接导致海外用户的第一印象割裂、转化率受损：

| 现状问题 | 代码定位 | 具体表现与海外市场负面影响 |
| :--- | :--- | :--- |
| **1. 主题与梗高度中式，海外直译水土不服** | `src/config/themes.ts`<br>`src/config/preset-captions.json` | • 首页默认第一套 `daily-essentials` 首格是 `早安`，英文直译成 **`GM!`**（在北美/英语圈 `GM` 主要是 Web3/加密圈黑话，并非日常大众问候），且内置 `喝奶茶` (`Boba time`)。<br>• `meme-chaos` 完全基于中文网络梗直译（`尊嘟假嘟 → Really?!`、`蚌埠住了 → Lost it`、`已老实 → Behaved`、`退退退 → Back off!`、`苍蝇搓手 → Scheming`），海外用户看不懂笑点。<br>• `festive-celebration` 实质是“中国春节拜年包”（`恭喜发财 → Get Rich!`、`谢谢老板 → Lucky!`、`大吉大利 → Best Wishes`），缺少圣诞、万圣节、开斋节/斋月、排灯节、中秋/秋夕等全球核心节庆。<br>• `student-study` 充斥中国校园语境（`早八困死`、`冲刺上岸`、`逢考必过`），`foodie-life` 内置 `火锅局`、`微辣就行`。 |
| **2. 所有地区共用同一默认画风与固定排序** | `src/config/styles.ts`<br>`src/components/studio/StudioWorkspace.tsx` | 全站 12 个语言全部默认选中 `chibi-handdrawn`（日系 Q 版手绘），画风列表排序完全静态。例如：欧美/拉美 WhatsApp & iMessage 用户最高频的是 **真实照片抠图 (`photo-cutout`)** 与 **美式夸张卡通 (`american-bold`)**；韩国 KakaoTalk 爆款偏向 **松弛感涂鸦 (`doodle-meme` / 蜡笔手绘)**；中国大陆高转化偏向 **魔性简笔画 / 3D 盲盒 / 国潮**。 |
| **3. 导出平台硬编码默认微信** | `src/components/exporter/PackExporter.tsx`<br>`src/lib/slicer/platform-specs.ts` | `PackExporter.tsx` 初始化 `useState<StorePlatformId>("wechat")`，导致日本、美国、巴西、韩国用户点开导出页首先看到的是“微信表情开放平台”。同时导出规格缺少韩国核心平台 **KakaoTalk** 与北美核心平台 **iMessage / Apple Stickers**。 |
| **4. AI 主题规划器缺少文化语境注入** | `src/lib/prompt/theme-planner.ts` | AI 规划自定义主题时只传入了目标语言名称（如 `Japanese` / `Korean`），未告知当地聊天文化、敬语/平语层级、主流梗调性与字数视觉习惯，容易产出“翻译腔”而非本土自然口语。 |
| **5. 忽略“无字 / 大字 / 敬语分层”的地区差异** | `src/lib/prompt/builder.ts` | 日本 LINE 与台湾极其偏爱 **大字粗框“一图完结对话”（デカ文字）** 及严格区分 **敬语职场 vs 朋友撒娇**；欧美 Discord / iMessage 则大量使用 **无字反应贴纸（Pure Reaction）** 或 1–2 词极简梗（`Bruh` / `Side-eye` / `No cap`），并不热衷“早安/你好/谢谢”式客套包。 |

### 核心战略原则
> **从「语言翻译（Translation）」全面升级为「文化转译（Transcreation）× 区域默认配置（Market-First Defaults）」**。  
> 同一个角色在进入不同市场时，应该自动呈现出**当地人真正在聊天框里天天发的梗、当地最买单的画风、以及当地主力聊天软件的一键导出规格**。

---

## 二、全球 12 大市场全景对比总览

下表总结了 StickerJam 现有 12 个语言市场的核心差异，作为产品默认配置、主题研发与投放素材的统一基准：

| 语言 / 市场 | 主力聊天平台 | 用户发图核心动机 | 最高潜力主题方向 Top 3 | 现有 18 画风首选 Top 3 | 关键文化特征与避坑点 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`zh` 中国大陆** | 微信、抖音、小红书 | 斗图玩梗、打工人情绪宣泄、职场礼貌润滑、长辈/节庆祝福 | 1. 职场打工人/发疯文学<br>2. 魔性热梗斗图<br>3. 萌宠/情侣 & 春节祝福 | `doodle-meme`<br>`3d-blindbox`<br>`chibi-handdrawn`<br>（特色：`guochao-ink`） | 喜欢“阴阳怪气但可爱”“高密度热梗”；微信专辑投稿强依赖 16/24 张合规包。 |
| **`zh-TW` 台湾 / 港澳** | LINE（绝对主导）、IG | **贱萌/白烂反差**、台式口语亲切感、职场礼貌应对、反讽长辈图 | 1. 賤萌白爛/厭世日常<br>2. 台灣社畜/LINE 敬語<br>3. 萌寵/珍珠奶茶/長輩圖惡搞 | `chibi-handdrawn`<br>`doodle-meme`<br>`crayon-storybook` | 极度反感大陆用词（避免“内卷/摸鱼/干饭”直接照搬，须用“社畜/薪水小偷/吃貨/傻眼/母湯/好喔”）；LINE 8/16/40 张大字贴图销量最高。 |
| **`ja` 日本** | LINE（国民级）、X | **高礼貌社交润滑**、“一图回复不用打字”、治愈系低压力表达 | 1. 敬語ビジネス（职场敬语）<br>2. デカ文字（超大字日常回复）<br>3. ゆるかわ癒やし（软萌治愈/季节问候） | `chibi-handdrawn`<br>`watercolor-cute`<br>`crayon-storybook`<br>（补充：`monochrome-manga` / `anime-cel`） | **严忌过度喧闹或冒犯式玩梗**；必须严格区分 **敬語（对上司/客户）** 与 **タメ口（对亲友）**；大字易读极重要。 |
| **`ko` 韩国** | KakaoTalk（绝对主导）、IG | **松弛感/去精致化幽默（병맛）**、可爱外皮+现实吐槽反差、软糯动物撒娇 | 1. 힘 뺀 낙서 밈（松弛感搞笑梗）<br>2. 직장인 반전（社畜反差吐槽）<br>3. 말랑 동물 애교（软糯动物/情侣撒娇） | `doodle-meme`<br>`crayon-storybook`<br>`plush-felt`<br>（补充：`chibi-handdrawn` / `3d-blindbox`） | KakaoTalk 爆款偏爱“看起来随便画但眼神绝望/委屈”的角色（如 망곰이/가나디/조구만 调性）；需区分 **존댓말（敬语）** 与 **반말（平语）**。 |
| **`en` 英语（北美/英澳/全球）** | iMessage（美）、WhatsApp（英/全球）、Discord、Slack | **情绪反应（Reaction）**、毒舌/冷面反讽、萌宠戏精、社群/职场玩梗 | 1. Reaction & Slang（反应/热梗）<br>2. Pet Main Character（萌宠表情）<br>3. Slack/Discord 工作与游戏黑话 | `photo-cutout`<br>`american-bold`<br>`pixel-retro`<br>（补充：`flat-vector` / `doodle-meme`） | **欧美用户极少为“早安/你好/祝你顺利”付费！** 卖点必须是“表达态度/吐槽/无字反应/宠物变贴纸”；配文要极短（1–2 词）或直接无字。 |
| **`es` 西班牙语（拉美/西班牙）** | WhatsApp（绝对主导）、TikTok/IG | **高情绪浓度戏剧感（Telenovela）**、吃瓜（Chisme）、家人朋友热情互动 | 1. Chisme & Drama（吃瓜/戏精）<br>2. Humor & Memes（拉美日常梗）<br>3. Familia & Cariño（亲友温暖/祝福） | `photo-cutout`<br>`american-bold`<br>`doodle-meme`<br>（补充：`anime-cel`） | 拉美（墨西哥/哥伦比亚/阿根廷）与西班牙用词差异明显，通用包应使用泛拉美自然表达，避免粗俗脏话；照片抠图贴纸在 WhatsApp 病毒传播极强。 |
| **`pt` 葡萄牙语（巴西为主）** | WhatsApp（全球最狂热的贴纸市场之一） | **Zoeira（灵魂整活/调侃）**、魔性反应、周五狂欢、宠物/家庭早安反差梗 | 1. Zoeira & Reações（巴西式搞笑反应）<br>2. Sextou & Café（打工人/咖啡/周五）<br>3. Bom Dia Irônico & Pets（魔性早安+宠物） | `photo-cutout`<br>`doodle-meme`<br>`american-bold`<br>（补充：`3d-blindbox`） | 巴西称贴纸为 **Figurinhas**；真实宠物/人物照片抠图加粗字是绝对王者；`Kkkkk`（大笑）、`Sextou`（周五啦）、`Socorro`（救命）高频刚需。 |
| **`fr` 法语（法/魁北克/法语区）** | WhatsApp、Messenger、iMessage | **冷幽默/微妙吐槽（Bof/Flemme）**、松弛生活感（Apéro/Café）、亲密朋友互动 | 1. Humour Sec & Flemme（法式躺平吐槽）<br>2. Café, Apéro & Vie（生活/聚会）<br>3. Mignon & Tendre（法式绘本温柔风） | `flat-vector`<br>`watercolor-cute`<br>`retro-woodcut`<br>（补充：`doodle-meme`） | 偏好克制、有品位、带一点“无所谓/叹气/耸肩”的幽默感；极度欣赏绘本与法比清线漫画（BD）审美，反感过度廉价艳俗的贴图。 |
| **`de` 德语（DACH 德奥瑞）** | WhatsApp（绝对主导）、Signal | **高效直球回复**、冷面幽默、下班与周末仪式感、亲友温馨问候 | 1. Feierabend & Alltag（下班/咖啡/日常直球）<br>2. Trockener Humor（德式冷面吐槽）<br>3. Wochenend-Grüße（周末/节日祝福） | `flat-vector`<br>`crayon-storybook`<br>`plush-felt`<br>（补充：`retro-woodcut` / `photo-cutout`） | 偏爱简洁、精准、不废话的沟通；`Feierabend!`（下班啦）、`Läuft!`（搞定/稳了）、`Kaffee?`、`Kein Stress` 使用频次极高；注重隐私声明。 |
| **`ar` 阿拉伯语（海湾/埃及/黎凡特）** | WhatsApp、Telegram、Snapchat | **热情待客与祈福文化**、家庭长辈问候、斋月/开斋节高峰、戏剧化亲友互动 | 1. 热情问候与祝福（صباح الخير/ما شاء الله）<br>2. 斋月与开斋节（Ramadan & Eid）<br>3. 咖啡待客与趣味反应（قهوة/يا ساتر） | `3d-blindbox`<br>`flat-vector`<br>`watercolor-cute`<br>（补充：`embroidered-patch` / `chibi-handdrawn`） | **严格文化合规**：严禁出现猪、酒精、暴露穿着、不当手势；RTL 从右向左排版需确保阿拉伯文连写正确、词短清晰；同时兼顾现代标准阿语与泛海湾/埃及易懂口语。 |
| **`hi` 印地语（印度）** | WhatsApp（超 5 亿用户） | **两大双轨**：① 家庭早安/宗教节庆祝福 ② 年轻人 **Hinglish 宝莱坞戏剧+板球+奶茶(Chai)** 玩梗 | 1. Desi Chai & Drama（茶歇/宝莱坞戏精）<br>2. Festival & Blessings（排灯节/洒红节/Namaste）<br>3. Office & Cricket Banter（职场/板球/Jugaad） | `american-bold`<br>`photo-cutout`<br>`3d-blindbox`<br>（补充：`flat-vector`） | **关键洞察**：大量印度年轻人在 WhatsApp 上发 **Hinglish（拉丁字母拼写的印地语梗）** 而非纯天城文！天城文配图字数必须极短（1–2 词）防止 AI 渲染断笔。 |
| **`id` 印尼语（印尼）** | WhatsApp（主导）、LINE、TikTok | **轻松幽默缩略梗（Santuy/Wkwk）**、圆润萌系（Gemoy）、斋月开斋节祝福 | 1. Santuy & Wkwk（印尼日常缩略热梗）<br>2. Gemoy & Bucin（软萌撒娇/情侣）<br>3. Ramadan & Lebaran（斋月/开斋节） | `chibi-handdrawn`<br>`doodle-meme`<br>`anime-cel`<br>（补充：`3d-blindbox` / `y2k-glossy`） | 印尼对日韩可爱文化（白胖团子 Pentol/Quby 风格、动漫、K-pop）接受度极高；须遵守清真文化敏感度（避开猪/酒精）；缩写文化盛行。 |

---

## 三、分市场深度剖析：流行风格、高潜力表情包候选项与本土化调整策略

以下按五大文化与商业圈逐一拆解，为每个市场提供**可直接立项的候选套组、本土真实文案池（SFW 合规）、视觉画风建议及产品侧调整点**。

---

### 圈层 A：东亚高付费核心圈（LINE / KakaoTalk / 微信生态）

> 东亚是全球唯一拥有成熟“付费买表情包”心智的核心金矿，同时也是创作者经济（LINE Creators Market / KakaoTalk Emoticon / 微信表情开放平台）变现最强区域。**但中日韩台四个市场审美与社交规则截然不同，绝不能混用一套模板。**

#### 1. 日本市场（`ja`）— 敬语分层 × 大字一图完结 × 治愈低压力

* **为什么中国打招呼包在日本行不通**：中国表情包偏爱高饱和搞怪、强存在感自嘲（如“发疯”“跪了”“退退退”）。日本 LINE 聊天文化讲究 **“空気を読む（读空气）”与“低打扰感”**——用户买表情包的核心原因，是用柔和可爱或礼貌得体的贴图**替代生硬文字、避免冷场、礼貌结束对话**。
* **最受欢迎的视觉风格**：
  * **现有画风 Top 推荐**：`chibi-handdrawn`（日系 Q 版手绘）、`watercolor-cute`（治愈水彩）、`crayon-storybook`（蜡笔绘本风）、`anime-cel`（动漫赛璐璐）、`monochrome-manga`（黑白漫画网点）。
  * **建议新增画风**：**「デカ文字・ゆる手描き（大字粗框松弛手绘风）」**——参考 LINE 榜单常青树（极简白底黑线/柔和粉彩小动物 + 占画幅 40% 的手写粗体大字，小屏秒读）。
* **高潜力表情包候选套组与本土高频文案池**：
  1. **【核心必做】敬語・ビジネス丁寧（职场与长辈敬语包）** — 日本 LINE 转化率最高品类之一：
     * 候选 9–16 格：`おはようございます`（早上好）、`お疲れ様です`（辛苦了）、`ありがとうございます`（非常感谢）、`承知いたしました`（收到/明白）、`よろしくお願いいたします`（拜托了）、`確認します`（我确认一下）、`申し訳ございません`（非常抱歉）、`助かります！`（帮大忙了）、`お気遣いなく`（不用客气）、`お先に失礼します`（我先告辞下班）、`大丈夫です`（没问题）、`少々お待ちください`（请稍等）、`かしこまりました`（明白了）、`了解です！`（收到）、`お大事に`（保重身体）、`また連絡します`（回头联系）。
  2. **【高频日常】デカ文字・毎日使える（大字一键回复日常包）**：
     * 候选词：`了解！`、`りょ！`（年轻人缩写）、`ありがとう`、`おつかれ〜`、`今向かってます`（在路上了）、`ごめんね`、`わかる〜`（懂你）、`草 / わろた`（大笑）、`えらい！`（好棒/夸夸）、`無理…`（我不行了）、`ねむい`（好困）、`おやすみ`、`またね`、`OK！`、`最高！`、`ぴえん`（委屈哭哭）。
  3. **【治愈/社畜共鸣】ゆるかわ・推し活＆休日（软萌治愈 / 追星推活 / 躺平包）**：
     * 结合日本“推し活（推活）”“社畜”“花見/季節の挨拶”：`尊い…`（太神圣/磕到了）、`神！`、`優勝！`（赢麻了）、`仕事したくない`（不想上班）、`定時ダッシュ`（准点冲刺下班）、`ご褒美スイーツ`（奖励自己甜点）、`あけおめ`（新年快乐）、`今年もよろしく`（今年也请多关照）。
* **产品调整动作**：
  * 默认导出平台切换为 **`line`**（自动高亮 8/16 张档位与 `370×320` + `Main/Tab` 规范）。
  * AI 规划器新增日本专属语气开关：**敬語（丁寧） vs タメ口（親しい友達）**。
  * 在 `builder.ts` 中对 `ja` 强调**文字粗大、高对比、可竖排或粗圆体易读**。

---

#### 2. 台湾 / 港澳繁体市场（`zh-TW`）— 賤萌白爛 × 台味口語 × LINE 創作者熱土

* **为什么不能直接用简体字转繁体**：`zh-TW` 并非 `zh` 的繁化版！台湾是全球 LINE 贴图消费与创作最疯狂的市场之一（白爛貓、咖波、好想兔等顶流均出自台湾）。台湾用户对“支语”（如摸鱼、内卷、干饭、尊嘟假嘟、硬控）有明显违和感，更偏爱 **“賤萌、白爛、微厭世、超有禮貌社畜、台灣腔口語”** 以及 **反讽长辈早安图**。
* **最受欢迎的视觉风格**：
  * **现有画风 Top 推荐**：`chibi-handdrawn`（软萌 Q 版）、`doodle-meme`（贱萌涂鸦）、`crayon-storybook`（治愈蜡笔）、`3d-blindbox`（3D 潮玩）、`watercolor-cute`。
* **高潜力表情包候选套组与本土高频文案池**：
  1. **【超级爆款】台味賤萌與厭世日常（白爛/吐槽系）**：
     * 候选词：`好喔`、`蛤？`、`母湯喔`（不行喔）、`笑死`、`傻眼貓咪`、`真假啦`、`先不要`、`確啦`（确定啦）、`哭啊`、`讚啦`、`拍謝啦`（不好意思）、`甘溫`（感恩）、`我就爛`、`關我屁事`（温和版：`跟我無關`）、`水啦`（漂亮/太棒了）、`拜託啦`。
  2. **【职场刚需】台灣社畜・LINE 工作禮貌包**：
     * 候选词：`收到！`、`辛苦了`、`麻煩您了`、`再確認一下`、`馬上處理`、`謝謝大大`、`開會中`、`準時下班`、`薪水小偷`、`先去買珍奶`、`週五快樂`、`已讀快回`、`不好意思晚回`、`感恩的心`、`加油喔`、`下班啦！`。
  3. **【病毒裂变】新世代惡搞長輩圖（反讽祝福梗）**：
     * 用萌宠或极简 Q 版角色演绎经典“認同請分享 / 早安平安喜樂 / 喝茶祝福 / 身體健康”，在家庭群与年轻人损友群通吃。
* **产品调整动作**：
  * 默认导出平台为 **`line`**；彻底重写 `preset-captions.json` 中的 `zh-TW` 词条，剔除机械繁化的大陆梗，替换为地道台湾高频词。

---

#### 3. 韩国市场（`ko`）— 去精致化松弛涂鸦（병맛）× 反差感社畜 × KakaoTalk

* **市场与文化洞察**：韩国 KakaoTalk 贴图（이모티콘）拥有极高付费率，且 2025–2026 年审美趋势非常鲜明——**“精致完美反而不红，‘힘 뺀 낙서（卸力的随意涂鸦）’+ 呆滞委屈/阴阳怪气眼神 + 可爱皮囊下的真实暴躁/躺平”** 才是霸榜密码（如 가나디、망곰이、잔망루피、조구만 风格）。同时韩国职场极重前后辈礼节（존댓말）。
* **最受欢迎的视觉风格**：
  * **现有画风 Top 推荐**：`doodle-meme`（简笔涂鸦）、`crayon-storybook`（松弛蜡笔手绘）、`plush-felt`（软糯毛绒）、`chibi-handdrawn`（圆润 Q 萌）、`3d-blindbox`。
  * **建议新增画风**：**「韩系松弛感软萌线稿（Korean Minimal Doodle / 멍한 감성）」**——极简不规则铅笔/细马克笔线条、大片留白、豆豆眼/呆萌委屈脸、奶油米白或淡粉柔和点缀色。
* **高潜力表情包候选套组与本土高频文案池**：
  1. **【绝对顶流】힘 뺀 병맛 & 밈（松弛感搞笑/日常梗）**：
     * 候选词：`ㅋㅋㅋ`（哈哈）、`ㅇㅇ`（嗯嗯）、`ㄹㅇ?`（真的假的）、`킹받네`（好气又好笑）、`현타온다`（贤者时间/破防）、`아 배고파`（啊好饿）、`럭키비키!`（超幸运正向思考）、`완전 럭키`、`흐린눈`（装看不见）、`나한테 왜 그래`（干嘛这样对我）、`미쳤나봐`（绝了/疯了）、`인정`（认同）、`노답`（没救了）、`개꿀`（真爽）、`잠만`（等一下）、`어쩔티비`（关我啥事/调皮）。
  2. **【高复购刚需】직장인 반전 & 존댓말（韩国职场两面派：礼貌对外 vs 内心崩溃）**：
     * 敬语面：`감사합니다`、`수고하셨습니다`、`확인했습니다`、`죄송합니다`、`잘 부탁드립니다`、`네 알겠습니다`、`고생 많으셨습니다`、`조금만 기다려주세요`。
     * 吐槽面：`퇴근시켜줘`（放我下班）、`집에 가고 싶다`（想回家）、`월급 루팡`（摸鱼领薪）、`카페인 충전`（咖啡因续命）、`오늘도 화이팅`、`살려줘`（救救我）、`야근 싫어`（讨厌加班）、`불금!`（火热周五）。
  3. **【情感/情侣爆款】말랑 동물 애교（软糯小狗/小熊/仓鼠撒娇包）**：
     * 候选词：`보고싶어`（想你）、`안아줘`（抱抱）、`사랑해`、`잘자`（晚安）、`뿌잉 / 힝구`（委屈撒娇）、`최고야!`（你最棒）、`고마워`、`맛점해!`（午饭愉快）、`조심해서 가`（路上小心）、`심심해`（好无聊）。
* **产品调整动作**：
  * 在 `src/lib/slicer/platform-specs.ts` 中新增 **`kakaotalk` 导出规格**（`360×360` 透明 PNG，24/32 张静态提交规范说明 + 透明底检查），并将 `ko` 默认导出平台设为 `kakaotalk`。
  * 风格列表为 `ko` 置顶 `doodle-meme`、`crayon-storybook`、`plush-felt`。

---

#### 4. 中国大陆市场（`zh`）— 现有基本盘深化与分层

* **现状评估**：当前 12 套主题本身就是为中国微信生态设计的，基本盘很稳，但可以进一步从“大而全”细化为**更强情绪颗粒度**与**小红书/抖音传播钩子**。
* **最受欢迎的视觉风格**：`doodle-meme`（灵魂画手斗图）、`3d-blindbox`（泡泡玛特盲盒潮玩）、`chibi-handdrawn`（可爱手绘）、`guochao-ink`（国潮水墨，节庆/宠物溢价高）、`photo-cutout`（家里猫狗/娃抠图）。
* **可补充的高潜候选主题**：
  * **「打工人精神状态（微疯但能发工作群）」**（如：`好的收到（内心尖叫）`、`已读乱回`、`世界是一个巨大的草台班子`、`牛马干活`、`正在赶来的路上`、`精神状态遥遥领先`）。
  * **「毛孩子戏精日记（宠物专属拟人）」**（配 `photo-cutout` 或 `3d-blindbox`，小红书裂变极强）。
  * **「高情商客套与群聊救场」**（相亲/家长群/客户群体面神器）。

---

### 圈层 B：欧美与英语主流市场（iMessage / WhatsApp / Discord / Slack）

> **这是最容易踩坑的盲区！** 欧美用户没有“买一套早安/晚安/你好贴纸给全通讯录发”的习惯。欧美聊天文化的底层逻辑是 **Reaction（即时情绪反应）+ Sarcasm（冷面反讽）+ Community Identity（社群黑话/宠物/游戏主播）**。

#### 5. 英语市场 — 北美 / 英澳 / 国际通用（`en`）

* **为什么不能照搬中国打招呼包**：在北美 iMessage 里发一张写着 `GM!`、`Hello!`、`Best Wishes` 的卡通贴纸显得很“长辈/机器人感”。真正让美国/英国用户忍不住保存、发给朋友并付费定制的是：**把我家的狗/猫/我自己的脸变成超好笑的 Reaction 贴纸、Slack 职场阴阳怪气梗、或 Discord 游戏开黑 Emotes**。
* **最受欢迎的视觉风格**：
  * **现有画风 Top 推荐**：`photo-cutout`（iMessage & WhatsApp 绝对王者——真实宠物/人物白边贴纸）、`american-bold`（美漫粗线/复古贴纸感）、`pixel-retro`（Discord/Twitch 主播爆款）、`flat-vector`（Slack 团队/科技圈偏好）、`doodle-meme`（MS-Paint 魔性梗图）、`y2k-glossy`（Gen Z / Instagram Stories 贴纸）。
  * **建议新增画风**：**「Vintage Rubber-Hose / Pop Sticker（复古美漫橡胶管/潮牌滑板贴纸风）」**——欧美线下 POD 模切贴纸与潮牌文化接受度极高。
* **高潜力表情包候选套组与本土高频文案池**：
  1. **【欧美第一刚需】Pure Reaction & Gen-Z Slang（高共鸣反应/网梗包，支持“无字版”一键切换）**：
     * 候选词：`Bruh`、`Side-eye`（眼神杀/白眼）、`No cap`（没骗你）、`Bet`（没问题/一言为定）、`Slay`、`Cooked`（完蛋了）、`Let him cook`（让他发挥）、`Delulu`（幻想症）、`This is fine`（火烧眉毛还淡定）、`I'm dead`（笑死）、`Say less`（懂了不用多说）、`Real`（太真实了）、`Mood`（本人现状）、`Nope`、`Touch grass`（出去透透气吧）、`Unhinged`（疯批）。
  2. **【高付费意愿】Pet Main Character（把自家猫狗变成戏精贴纸）**：
     * 候选词：`Treat pls`、`Judgy stare`（鄙视眼神）、`Zoomies!`（疯跑时刻）、`Good boy / Good girl`、`Nap time`、`Feed me`、`Boop!`、`Guilty`（心虚）、`Drama queen`、`Not my problem`、`Cuddle bug`、`Chaos mode`。
  3. **【高客单/高复购】Slack & Remote Work Banter（欧美远程办公/Slack 专属梗）**：
     * 候选词：`LGTM`、`On it!`、`Per my last email`（阴阳经典）、`Ship it!`、`Coffee first`、`OOO`（不在办公室）、`Quick sync?`、`Brain offline`、`Muted!`（你静音了）、`Friday mood`、`Big yikes`、`Works on my machine`、`Need a break`、`Kudos!`、`You rock!`、`Meeting survival`。
  4. **【欧美节庆包】Western Holidays & Parties（替代中式春节包）**：
     * 覆盖：`Happy Birthday!`、`Cheers!`、`Congrats!`、`Spooky Season`（万圣节）、`Thankful`（感恩节）、`Merry & Bright`（圣诞）、`Happy New Year!`、`Party Time!`、`Sending Hugs`、`You Got This!`。
* **产品调整动作**：
  * `en` 默认画风改为 **`photo-cutout`** 或 **`american-bold`**（首页及 Studio 排序置顶 `photo-cutout`、`american-bold`、`pixel-retro`、`flat-vector`、`doodle-meme`）。
  * `en` 默认主题改为 **`en-reaction-memes`**（重构版日常反应包），而非“早安/喝奶茶”。
  * 默认导出平台改为 **`whatsapp`**（同时突出 **`discord`** / **`slack`** 与新增的 **`imessage`**）。
  * 在 Studio 为 `en` 提供更显眼的 **“无字纯表情（No Text）”** 快捷开关——因为欧美很多 iMessage / Discord Reaction 贴纸无字反而更百搭、且规避文字遮挡！

---

#### 6. 法语市场（`fr` — 法国、比利时、瑞士法语区、魁北克）

* **文化洞察**：法国人聊天偏爱**克制、微讽、松弛感（La flemme 懒得动）、日常吐槽（Bof / C'est chaud）以及美食聚会（Apéro / Café / Croissant）**。美术品位挑剔，极度偏爱**绘本插画、复古版画与法比清线漫画（Bande Dessinée / Ligne Claire）**，排斥廉价荧光色与过度低龄画风。
* **最受欢迎的视觉风格**：
  * **现有画风 Top 推荐**：`watercolor-cute`（温柔绘本水彩）、`flat-vector`（现代法式极简）、`retro-woodcut`（复古版画/文艺感）、`doodle-meme`（手绘涂鸦）、`crayon-storybook`。
  * **建议新增画风**：**「法比清线漫画（Ligne Claire BD）」**——干净均匀墨线、精致法式莫兰迪配色、文艺幽默表现力极强。
* **高潜力表情包候选套组与本土高频文案池**：
  1. **【核心共鸣】Humour Sec & La Flemme（法式冷幽默与佛系吐槽）**：
     * 候选词：`Coucou !`（嗨）、`Bof...`（一般般/耸肩）、`La flemme`（懒得动）、`Ptdr / MDR`（笑死）、`Grave !`（太对了）、`C'est chaud`（够呛/紧张）、`Carrément !`（必须的）、`Oups`、`N'importe quoi`（胡扯/离谱）、`J'en peux plus`（我受不了了）、`Ça marche`（行/没问题）、`Nickel !`（完美）、`Tranquille`（淡定）、`Courage !`、`Incroyable`、`Bisous`（亲亲）。
  2. **【生活方式】Café, Apéro & Week-end（法式咖啡/餐前酒/周末生活）**：
     * 候选词：`Apéro ?`（喝一杯？）、`Café d'abord`（先喝咖啡）、`Croissant time`、`Bon week-end !`、`À table !`、`Santé !`（干杯）、`En retard...`（迟到了）、`Pause goûter`（下午茶）、`Bon appétit`。
* **产品调整动作**：默认导出平台为 `whatsapp`；画风排序置顶 `watercolor-cute`、`flat-vector`、`retro-woodcut`、`doodle-meme`。

---

#### 7. 德语市场（`de` — 德国、奥地利、瑞士 DACH）

* **文化洞察**：德语区 WhatsApp 渗透率极高，用户务实直接，喜欢**精准高效的日常答复**、**冷面幽默（Trockener Humor）**、以及对 **下班（Feierabend）、周末、咖啡、天气与准时** 的强烈共鸣。注意 DACH 用户对**隐私与照片数据安全**极度敏感，上传区的隐私承诺对转化率影响极大。
* **最受欢迎的视觉风格**：
  * **现有画风 Top 推荐**：`flat-vector`（干净现代）、`crayon-storybook`（温馨手绘）、`plush-felt`（温暖毛绒）、`retro-woodcut`（复古工艺质感）、`photo-cutout`。
* **高潜力表情包候选套组与本土高频文案池**：
  1. **【高效高频】Alltag & Feierabend（德式直球日常与下班仪式感）**：
     * 候选词：`Moin!`（经典问候）、`Hallöchen`、`Läuft!`（进展顺利）、`Passt!`（合适/OK）、`Alles klar`（明白）、`Feierabend!`（下班啦！）、`Kaffee?`、`Mahlzeit!`（午饭好）、`Kein Stress`（别紧张）、`Mega!`（超赞）、`Genau!`（没错）、`Danke dir!`、`Schönes WE!`（周末愉快）、`Gute Nacht`、`Bis gleich!`（待会见）、`Auf geht's!`（出发）。
  2. **【冷面幽默】Trockener Humor & Büro（德式冷吐槽与职场）**：
     * 候选词：`Na ja...`（嗯…好吧）、`Echt jetzt?`（认真的吗）、`Oje`（哎呀）、`Erstmal Kaffee`（先来杯咖啡）、`Montag...`（万恶的周一）、`Kein Bock`（没兴致）、`Läuft bei dir`（你行啊）、`Uff`、`Warte mal`、`Hilfe!`、`Bin weg`（我先撤了）、`Prost!`（干杯）。
* **产品调整动作**：默认导出平台为 `whatsapp`；首页与上传区突出数据隐私说明（不用于模型训练、自动销毁）。

---

### 圈层 C：拉美超级 WhatsApp 增长引擎（西语 & 巴西葡语）

> 拉丁美洲（尤其是巴西与墨西哥）是全球 **WhatsApp 贴纸发送频次最高、病毒传播最快** 的地区之一！这里的核心玩法不是买“官方精致动画”，而是**把朋友、宠物、自己做成戏剧感极强的 WhatsApp Figurinhas/Stickers 互相整活**。

#### 8. 葡萄牙语市场 — 巴西为主（`pt`）

* **文化洞察**：在巴西，WhatsApp 贴纸（**Figurinhas**）是社交空气本身。巴西用户拥有世界级的网络幽默文化（**Zoeira / HueBR**），极度热爱：
  * **夸张戏精反应**（翻白眼、崩溃、狂笑 `Kkkkk`、偷听八卦 `Fofoca`）；
  * **真实照片抠图（Photo Cutout）** 加大号粗字；
  * **周五与下班狂欢**（`Sextou!` 是巴西全民级国民梗）；
  * **“Bom dia grupo” 文化**（家庭群真挚早安 + 年轻人用可爱萌宠反讽式早安）。
* **最受欢迎的视觉风格**：
  * **现有画风 Top 推荐**：`photo-cutout`（绝对第一！）、`doodle-meme`（灵魂搞笑涂鸦）、`american-bold`（高饱和热情美漫）、`3d-blindbox`（3D 萌系）、`crayon-storybook`。
* **高潜力表情包候选套组与本土高频文案池**：
  1. **【超级病毒包】Zoeira & Reações BR（巴西式整活反应包）**：
     * 候选词：`Kkkkk`（哈哈哈哈）、`Socorro!`（救命）、`Amei!`（爱了）、`Que absurdo!`（太离谱）、`Fofoca?`（有瓜吗？）、`Nem te conto`（我跟你说个事）、`Tô morto`（笑死/累死）、`Calma aí`（先冷静/等下）、`Manda áudio`（发语音吧）、`Bora!`（走起！）、`Valeu!`（谢啦）、`Beleza!`（行/OK）、`Que vergonha`（好社死）、`Chocado!`（震惊）、`Deu ruim`（完蛋了）、`Arrasou!`（太飒了/干得漂亮）。
  2. **【职场与生活】Sextou, Café & Trabalho（巴西打工人、咖啡与周五）**：
     * 候选词：`Sextou!`（周五啦！）、`Cadê o café?`（咖啡呢？）、`Tô chegando`（在路上了）、`Boleto pago`（账单付完啦/发薪快乐）、`Trabalhando...`（努力搬砖）、`Acabou o dia`（下班啦）、`Almoço!`（干饭）、`Segunda-feira...`（周一崩溃）、`Bom dia!`、`Boa noite!`、`Beijos!`、`Saudade`（想念你）。
  3. **【宠物/节庆】Pets & Festas（萌宠 + 狂欢节/圣诞/足球）**：
     * 结合宠物拟人与巴西国民狂欢元素：`É gol!`（进球啦！）、`Churrasco?`（烤肉局？）、`Carnaval!`、`Feliz Natal!`、`Parabéns!`（生日/恭喜）。
* **产品调整动作**：
  * 默认导出平台强推 **`whatsapp`**（512×512 WebP `<100KB` + Tray 图标，并提示手机端导入 WhatsApp 的指引）。
  * UI 文案在 `pt` 中使用本地称呼 **`Figurinhas`**（而非生硬翻译成 `Adesivos` 工业词）。
  * 默认画风置顶 `photo-cutout`、`doodle-meme`、`american-bold`。

---

#### 9. 西班牙语市场 — 墨西哥 / 拉美为主，兼顾西班牙（`es`）

* **文化洞察**：西语覆盖超 5 亿人口，WhatsApp 占据统治地位。聊天风格热情直接、表情动作幅度大（带拉美肥皂剧 Telenovela 式戏剧张力），**吃瓜（Chisme）、午睡/睡觉（A mimir）、亲友关爱（TQM / Bendiciones）、咖啡/玉米卷美食、吐槽梗** 使用极广。注意尽量选取泛拉美与西班牙都能懂的表达，避免过度局限某单一国家或粗俗词汇。
* **最受欢迎的视觉风格**：
  * **现有画风 Top 推荐**：`photo-cutout`（WhatsApp 照片贴纸主力）、`american-bold`（浓郁色彩+夸张张力）、`doodle-meme`（搞笑梗图）、`anime-cel`（拉美是全球最大的日漫海外市场之一！）、`3d-blindbox`。
* **高潜力表情包候选套组与本土高频文案池**：
  1. **【核心爆款】Chisme, Drama & Memes（拉美吃瓜戏精与搞笑梗）**：
     * 候选词：`¡Hola!`、`¿Qué onda?`（咋样）、`A mimir`（睡觉去啦，拉美超火萌梗）、`Chisme!`（快讲八卦）、`No puede ser`（不可能吧）、`¡Qué drama!`（好戏精）、`Jajaja`（哈哈哈）、`¡Auxilio!`（救命）、`Ni modo`（没办法咯）、`¡Vamooos!`（冲呀！）、`Tranqui`（别急/淡定）、`Listo`（搞定）、`¡Qué padre! / ¡Genial!`（超赞）、`¿En serio?`（认真的吗）、`¡Ay no!`（哎呀不）、`Ya voy`（这就来）。
  2. **【情感温暖】Familia, Amor & Bendiciones（家人/朋友/恋人温暖包）**：
     * 候选词：`¡Buenos días!`、`¡Buenas noches!`、`TQM`（Te quiero mucho 超爱你）、`¡Abrazos!`（抱抱）、`Bendiciones`（祝福你，拉美家庭群超高频）、`¡Gracias!`、`¡Ánimo!`（加油）、`Te extraño`（想你了）、`¡Feliz cumple!`（生日快乐）、`¿Cafecito?`（来杯咖啡？）、`¡Buen provecho!`（请慢用/吃饭香）、`¡Felicidades!`（恭喜）。
  3. **【动漫/宠物】Anime & Mascotas（拉美二次元+宠物高热区）**：
     * 用 `anime-cel` / `chibi-handdrawn` 结合宠物与搞笑反差动作。
* **产品调整动作**：默认导出平台为 `whatsapp`；画风置顶 `photo-cutout`、`american-bold`、`anime-cel`、`doodle-meme`。

---

### 圈层 D：中东与南亚 / 东南亚高人口增速市场（WhatsApp / Telegram / LINE）

> 这三大市场人口基数庞大、移动端 WhatsApp 粘性极高，且拥有极强的**宗教节庆高峰（斋月/开斋节/排灯节）**与**本土高频口语文化**。做好文化合规与字体渲染是打通这些市场的关键。

#### 10. 阿拉伯语市场（`ar` — 海湾 GCC / 埃及 / 黎凡特）

* **文化洞察**：阿拉伯世界（沙特、阿联酋、卡塔尔等海湾国家人均付费能力极强）高度重视**社交礼仪、待客之道（阿拉伯咖啡/茶）、家庭亲情与祈福祝福语**。同时，**斋月（Ramadan）与开斋节/古尔邦节（Eid al-Fitr / Eid al-Adha）** 是一年中表情包分享量爆发 5–10 倍的黄金节点！
* **最受欢迎的视觉风格**：
  * **现有画风 Top 推荐**：`3d-blindbox`（海湾年轻人极爱高级感 3D 盲盒/皮克斯感角色）、`flat-vector`（现代精致）、`watercolor-cute`（节庆贺卡质感）、`embroidered-patch`（织物工艺美感）、`chibi-handdrawn`、`photo-cutout`（猫咪/咖啡/趣味表情）。
  * **建议新增画风**：**「金色星月绘本 / 现代阿拉伯手绘（Arabesque Modern Cute）」**（适合斋月/开斋节与高端礼遇包，用翡翠绿、暖金、奶油白配色）。
* **高潜力表情包候选套组与本土高频文案池**：
  1. **【国民刚需】تحيات وضيافة（热情问候、祈福与待客礼仪包）**：
     * 候选词：`صباح الخير`（早上好）、`مساء الخير`（晚上好）、`هلا والله`（热烈欢迎/嗨）、`شكراً`（谢谢）、`يسلمو`（太感谢/暖心口语）、`ما شاء الله`（赞叹/真棒）、`الله يعطيك العافية`（辛苦了/愿你安康）、`إن شاء الله`（愿主保佑/一定会的）、`تم!`（搞定/收到）、`أبشر`（包在我身上，海湾超高频！）、`قهوة؟`（来杯咖啡？）、`تصبح على خير`（晚安）。
  2. **【年度流量峰值】رمضان والعيد（斋月与开斋节专属包）**：
     * 候选词：`رمضان كريم`（斋月吉庆）、`مبارك عليكم الشهر`（祝斋月吉祥）、`عيد مبارك`（开斋节快乐）、`كل عام وأنتم بخير`（年年平安顺遂）、`تقبل الله`（愿主接纳祈祷）、`جمعة مباركة`（主麻日吉庆——每周五高频发送！）。
  3. **【亲友幽默】تفاعلات يومية（日常趣味反应）**：
     * 候选词：`هههه`（哈哈）、`يا ساتر`（天哪/不得了）、`أوكي`（OK）、`لا والله؟`（真的假的？）、`كفو!`（太牛了/干得漂亮）、`معلش`（没关系/安慰）、`أنا جاي`（在路上了）、`مبروك!`（恭喜！）。
* **关键文化禁忌与工程调整**：
  * **红线规范**：严禁出现猪、酒杯/干杯碰酒（用热咖啡/茶替代 `Cheers!` 动作）、赌博、过于暴露的服饰、或竖大拇指/鞋底对人等在部分中东地区可能引起歧义的动作。
  * **RTL 排版优化**：`builder.ts` 已有 RTL 指示，建议将 `ar` 预设词严格控制在 **1–3 个简短高频词**，提升图像模型阿拉伯文连写准确率。
  * 默认导出平台设为 **`whatsapp`**（次选 `telegram`）。

---

#### 11. 印地语 / 印度市场（`hi` + Hinglish 双轨策略）

* **文化洞察**：印度拥有全球最大的 WhatsApp 用户群（5 亿+），且呈现明显的**双层结构**：
  1. **家庭与节庆刚需**：印度 WhatsApp 每天产生数以亿计的早安祝福（Namaste / Good Morning）与盛大节庆图（Diwali 排灯节、Holi 洒红节、Raksha Bandhan、Ganesh Chaturthi、新年）。
  2. **都市 Z 世代与职场年轻人**：聊天中极少发纯书面印地语，而是狂热使用 **Hinglish（用英文字母拼写的印地语梗）**、宝莱坞夸张戏精表情、板球（Cricket）梗、与国民灵魂饮品 **Chai（香料奶茶）** 梗！
* **最受欢迎的视觉风格**：
  * **现有画风 Top 推荐**：`american-bold`（高饱和色彩，天然契合印度波普/宝莱坞审美）、`photo-cutout`（印度 WhatsApp 贴纸第一主流）、`3d-blindbox`（可爱立体公仔）、`flat-vector`、`chibi-handdrawn`。
  * **建议新增画风**：**「南亚波普彩绘（Desi Pop / Bollywood Vibrant）」**——高饱和藏红花橙、孔雀蓝、玫红搭配复古海报文艺粗线。
* **高潜力表情包候选套组与本土高频文案池**：
  1. **【年轻人破圈神器】Desi Chai, Drama & Banter（印式戏精/茶歇/日常梗，提供天城文与 Hinglish 双版本）**：
     * 天城文简短版：`नमस्ते`（你好）、`चाय?`（喝茶吗？）、`वाह!`（哇/绝了）、`मस्त!`（超棒）、`सही है`（对/行）、`अरे यार`（哎呀老兄）、`भाई!`（兄弟）、`पक्का!`（一言为定）、`बढ़िया!`（很好）、`धन्यवाद`（谢谢）、`माफ़ करना`（抱歉）、`चलो!`（走吧）。
     * **Hinglish 候选版（强烈建议作为子选项或独立主题提供）**：`Chai time!`、`Kya baat!`、`Arre yaar`、`Mast hai!`、`Jugaad`（神操作/土法搞定）、`Sahi hai`、`Pakka!`、`Bro pls`、`Full drama`、`Bindaas`（潇洒淡定）、`Tension mat le`（别焦虑）、`Bas kar!`（够了哈哈）。
  2. **【巨量传播高峰】Festivals & Family Warmth（印度节庆与家庭祝福包）**：
     * 候选词：`शुभ प्रभात`（早安）、`शुभ रात्रि`（晚安）、`दीपावली मुबारक / Happy Diwali`、`होली है! / Happy Holi`、`बधाई हो!`（恭喜）、`शुभकामनाएँ`（祝福）、`जन्मदिन मुबारक`（生日快乐）、`खुश रहो`（开心快乐）。
* **工程与字体渲染注意**：
  * 天城文（Devanagari）带顶部横线（Shirorekha）与复杂合字，当前 AI 生图模型渲染超过 3 个长词时容易乱码。**务必将 `hi` 默认预设词压缩至 1–2 个短词**，并在 Studio 贴纸文字语言选择中，针对 `hi` 用户增加提示或可选 **Hinglish（拉丁字母）** 模式，字形成功率可提升至 95%+！
  * 默认导出平台设为 **`whatsapp`**。

---

#### 12. 印尼语市场（`id`）

* **文化洞察**：印尼是东南亚人口第一大国与社媒超级大国，聊天文化极其温暖、爱笑、爱玩幽默缩写，并且对**白胖软萌系角色（Pentol / Quby 类）与日韩二次元（Wibu / K-pop）** 审美接受度极高。**斋月与开斋节（Ramadan / Lebaran / Mudik 返乡）** 是年度最大流量波峰。
* **最受欢迎的视觉风格**：
  * **现有画风 Top 推荐**：`chibi-handdrawn`（软萌 Q 版）、`doodle-meme`（Pentol 式圆润搞笑涂鸦——印尼国民级审美！）、`anime-cel`（日漫赛璐璐）、`3d-blindbox`、`y2k-glossy`、`photo-cutout`。
* **高潜力表情包候选套组与本土高频文案池**：
  1. **【超级爆款】Santuy & Wkwk（印尼日常缩略梗包）**：
     * 候选词：`Wkwkwk`（哈哈哈）、`Santuy`（放轻松/佛系）、`Gas!` / `Gaskeun!`（冲呀！）、`Mager`（懒得动）、`Otw`（在路上了——经典善意谎言梗）、`Mantap!`（太赞了）、`Siap!`（收到/遵命）、`Makasih!`（谢谢）、`Semangat!`（加油！）、`Ngopi yuk`（喝咖啡去）、`Laper`（好饿）、`Healing dulu`（先去疗愈摸鱼）、`Sabar ya`（耐心点）、`Keren!`（好酷）、`Maaf ya`（抱歉啦）、`Aman!`（稳了/没事）。
  2. **【情感萌系】Gemoy & Bucin（圆润可爱/情侣撒娇包）**：
     * 候选词：`Gemoy!`（圆滚滚好可爱）、`Kangen`（想你）、`Peluk!`（抱抱）、`Bucin`（恋爱脑撒娇）、`Met bobo`（晚安睡觉）、`Pagi!`（早安）、`Luv u`、`Jangan marah`（别生气嘛）。
  3. **【年度高峰】Ramadan & Lebaran（斋月与开斋节包）**：
     * 候选词：`Marhaban ya Ramadan`、`Selamat Berbuka`（开斋愉快）、`Selamat Sahur`（封斋饭愉快）、`Selamat Idul Fitri`（开斋节快乐）、`Mohon Maaf Lahir Batin`（请原谅一切过失，开斋节必发！）、`Otw Mudik!`（返乡路上）。
* **关键注意**：遵循清真文化敏感度（避开猪、酒等视觉元素）；默认导出平台设为 **`whatsapp`**（次选 `line`）。

---

### 圈层 E：下一阶段高潜扩展市场（Phase 3 储备候选）

当上述 12 个市场完成区域化深耕后，建议优先扩展以下 3 个全球贴纸消费力极强的语言市场：

1. **泰语（`th`）— 必扩第一顺位**：泰国与日本、台湾并列 **LINE 全球三大贴纸付费市场**！泰国用户极度喜爱“可爱又带泰式职场吐槽/自我调侃/追星”贴纸（高频词：`555` 大笑、`สู้ๆ` 加油、`ขอบคุณค่ะ/ครับ` 谢谢、`เหนื่อย` 好累、`โอเค` OK、`หิว` 好饿、`ง่วง` 好困），且 LINE 规格我们已内置，投入产出比极高！
2. **越南语（`vi`）**：Zalo 与 Messenger 主导，年轻人口占比高、非常喜欢搞笑萌宠与越南语谐音梗，且与东亚 Q 版/涂鸦审美高度重合。
3. **俄语 / 东欧（`ru` / `uk`）**：Telegram 贴纸生态最强阵营，极爱冷面反讽、猫猫梗图与 512px 高清大贴纸，我们已具备原生 Telegram 512px 导出能力。

---

## 四、跨市场画风战略：现有 18 种画风适配矩阵与新增建议

### 4.1 现有 18 种画风的区域默认与推荐排序策略

无需立刻重做所有画风，仅凭 **`src/config/styles.ts` 现有 18 种高质量画风**，通过**按 `locale` 动态指定 `defaultStyleId` 和前 6 位推荐排序（`recommendedStyleIds`）**，即可让不同国家用户一进 Studio 就看到最合眼缘的画风：

| Locale | 建议默认画风 (`defaultStyleId`) | 首页 / Studio 置顶推荐 Top 6 | 建议后置（保留可选） |
| :--- | :--- | :--- | :--- |
| **`zh`** | `doodle-meme` 或 `chibi-handdrawn` | `doodle-meme`, `3d-blindbox`, `chibi-handdrawn`, `guochao-ink`, `photo-cutout`, `plush-felt` | `retro-woodcut`, `low-poly-3d` |
| **`zh-TW`** | `chibi-handdrawn` | `chibi-handdrawn`, `doodle-meme`, `crayon-storybook`, `watercolor-cute`, `3d-blindbox`, `plush-felt` | `retro-woodcut`, `low-poly-3d` |
| **`ja`** | `chibi-handdrawn` | `chibi-handdrawn`, `watercolor-cute`, `crayon-storybook`, `anime-cel`, `monochrome-manga`, `plush-felt` | `guochao-ink`, `american-bold` |
| **`ko`** | `doodle-meme` | `doodle-meme`, `crayon-storybook`, `plush-felt`, `chibi-handdrawn`, `3d-blindbox`, `y2k-glossy` | `guochao-ink`, `retro-woodcut` |
| **`en`** | `photo-cutout` 或 `american-bold` | `photo-cutout`, `american-bold`, `pixel-retro`, `flat-vector`, `doodle-meme`, `y2k-glossy` | `guochao-ink` |
| **`es`** | `photo-cutout` | `photo-cutout`, `american-bold`, `anime-cel`, `doodle-meme`, `3d-blindbox`, `chibi-handdrawn` | `guochao-ink` |
| **`pt`** | `photo-cutout` | `photo-cutout`, `doodle-meme`, `american-bold`, `3d-blindbox`, `crayon-storybook`, `y2k-glossy` | `guochao-ink` |
| **`fr`** | `watercolor-cute` | `watercolor-cute`, `flat-vector`, `retro-woodcut`, `crayon-storybook`, `doodle-meme`, `paper-collage` | `guochao-ink`, `y2k-glossy` |
| **`de`** | `flat-vector` | `flat-vector`, `crayon-storybook`, `plush-felt`, `retro-woodcut`, `photo-cutout`, `doodle-meme` | `guochao-ink`, `y2k-glossy` |
| **`ar`** | `3d-blindbox` | `3d-blindbox`, `flat-vector`, `watercolor-cute`, `embroidered-patch`, `chibi-handdrawn`, `photo-cutout` | `guochao-ink`, `monochrome-manga` |
| **`hi`** | `american-bold` | `american-bold`, `photo-cutout`, `3d-blindbox`, `flat-vector`, `chibi-handdrawn`, `y2k-glossy` | `guochao-ink`, `monochrome-manga` |
| **`id`** | `chibi-handdrawn` | `chibi-handdrawn`, `doodle-meme`, `anime-cel`, `3d-blindbox`, `y2k-glossy`, `photo-cutout` | `guochao-ink`, `retro-woodcut` |

### 4.2 建议新增的 5 种高价值区域特色画风（Phase 1–2 逐步上线）

| 拟定 ID | 名称 | 目标核心市场 | 视觉特征与为什么现有 18 种无法完全替代 |
| :--- | :--- | :--- | :--- |
| **`korean-lazy-doodle`** | 韩系松弛感软萌线稿 | `ko`、`zh-TW`、`zh`、`id` | 不同于美式/中式粗黑马克笔 `doodle-meme`，它是细铅笔/淡彩、圆润歪扭、大片留白、豆豆眼委屈/呆滞表情（对标 KakaoTalk 顶流 망곰이/가나디/조구만），商业转化率极高。 |
| **`line-big-text`** | 日台大字粗框贴图风 | `ja`、`zh-TW`、`th` | 专门将角色缩小退居一侧、给高对比粗圆体手写大字留出 45% 画面空间，直击 LINE 畅销榜“デカ文字（大字贴纸）”刚需。 |
| **`rubberhose-retro`** | 美式复古橡胶管卡通 | `en`、`es`、`pt` | 1930s Cuphead/复古潮牌贴纸风，比现有 `american-bold` 更具欧美复古潮流与实体模切贴纸（POD）溢价感。 |
| **`ligne-claire-bd`** | 法比清线漫画风 | `fr`、`de`、`en` | 均匀纤细墨线 + 莫兰迪哑光平涂（丁丁历险记/现代法式插画感），直击欧洲高审美用户心智。 |
| **`desi-pop-vibrant`** | 宝莱坞波普彩绘风 | `hi`、`id`、`ar`（变体） | 高饱和节日彩绘+复古印度手绘海报装饰线，在排灯节、洒红节和南亚社交群具备极强视觉辨识度。 |

---

## 五、详细可执行的产品与工程落地方案

以下方案完全契合 StickerJam 现有 Next.js 15 + Cloudflare Workers 架构，**无需数据库 Schema 迁移**，可平滑渐进式发布。

### 5.1 核心架构升级：新增 `MarketProfile` 区域配置文件

新建 **`src/config/markets.ts`**，作为全站区域化默认体验的单一事实源（Single Source of Truth）：

```ts
import type { CaptionLanguage, CaptionMode } from "@/config/captions.mjs";
import type { StorePlatformId } from "@/lib/slicer/platform-specs";

export interface MarketProfile {
  locale: CaptionLanguage;
  /** 该语言用户新建草稿时的默认画风 */
  defaultStyleId: string;
  /** 在 Studio 与首页优先展示的推荐画风 ID（按顺序置顶，其余紧随其后） */
  recommendedStyleIds: string[];
  /** 新建草稿时默认选中的主题包 ID */
  defaultThemeId: string;
  /** 在 Studio 置顶展示的主题包 ID（区域专属包优先） */
  recommendedThemeIds: string[];
  /** 导出页默认选中的目标平台 */
  defaultExportPlatform: StorePlatformId;
  /** 导出页平台 Tab 的排序优先级 */
  exportPlatformOrder: StorePlatformId[];
  /** 推荐的默认配文模式（例如 en 可选 en 但突出无字快捷切换） */
  defaultCaptionMode: CaptionMode;
  /** 注入 AI 主题规划器的本土文化指导提示 */
  culturalPromptGuidance: string;
  /** 图像生成文字排版提示（如大字、简短化、RTL、禁忌提醒） */
  typographyAndSafetyHint?: string;
}
```

**直接联动 4 处现有组件（改动极小、见效极快）**：
1. `src/components/studio/StudioWorkspace.tsx`：读取 `getMarketProfile(locale)` 决定初始 `styleId`、`themeId`、画风排序与主题排序（仅影响**全新草稿**，绝不覆盖用户已保存草稿或 URL 传入的 `initialStyleId` / `initialThemeId`）。
2. `src/components/exporter/PackExporter.tsx`：将 `useState<StorePlatformId>("wechat")` 改为 `useState<StorePlatformId>(market.defaultExportPlatform)`，并按 `market.exportPlatformOrder` 排序平台卡片。
3. `src/app/[locale]/page.tsx`：首页画风展示区按 `market.recommendedStyleIds` 优先排列最符合当地审美的画风，并展示当地语言/文化的示例文案。
4. `src/lib/prompt/theme-planner.ts` & `src/lib/prompt/builder.ts`：注入 `culturalPromptGuidance` 与 `typographyAndSafetyHint`。

---

### 5.2 主题库分层重构：`src/config/themes.ts` 与 `src/config/preset-captions.json`

将主题体系升级为 **“三层架构”**，既保持向后兼容（已有 `themeId` 全部保留不破坏历史记录），又实现深度本土化：

1. **第一层：跨文化通用核心包（Global Core — 8 套）**
   * 保留现有 ID（`daily-essentials`、`office-worker`、`cute-pet`、`couple-love`、`gamer-squad`、`bestie-vibes`、`foodie-life`、`chill-sloth`），新增可选字段：
     ```ts
     /** 可选：标记仅在特定市场重点推荐；为空表示全球可见 */
     featuredLocales?: CaptionLanguage[];
     /** 可选：针对特定语言覆写个别水土不服的槽位动作与文案 */
     localeSlotOverrides?: Partial<Record<CaptionLanguage, Record<number, {
       pose: string;
       poseZh: string;
       caption: string;
     }>>>;
     ```
   * **立即修复的典型水土不服槽位**：
     * `daily-essentials`：Slot 0 在 `zh` 为“元气早安”，在 `en` 覆写为“拿着冰咖啡元气打招呼 `Hey!`”，在 `ja` 为“微笑挥手 `お疲れ様!`”，在 `pt` 为“元气比耶 `Bom dia!`”；Slot 13 在 `zh`/`zh-TW` 为“喝奶茶”，在 `en`/`de`/`fr`/`pt`/`ar` 覆写为“捧咖啡杯续命”，在 `hi` 覆写为“喝香料奶茶 `चाय?`”。
     * `foodie-life`：将中国专属的 `火锅局`、`微辣就行` 按地区覆写（如 `en` 改 Pizza/Taco/Coffee，`ja` 改拉面/甜点，`fr` 改可颂/Apéro，`pt` 改烧烤/咖啡，`hi` 改 Chai/Biryani）。
     * `festive-celebration`：保留中国农历新年作为 `zh`/`zh-TW` 专属覆盖；欧美/拉美覆写为生日、干杯、圣诞、新年、万圣节通用庆典；中东/印尼覆写为开斋节、斋月与家庭祝福。
2. **第二层：区域原生爆款包（Regional Exclusive Packs — 第一批上线 10 套）**
   * 新增主题分类标签 **`regional`（本地热梗 / Local Favorites）**，当用户处于对应 locale 时自动高亮置顶在第一个分类，其他语言用户也可在“全部”中自由选用：
     * `ja-keigo-business`（日本敬语职场包）
     * `ja-dekamoji-daily`（日本大字日常一键回复包）
     * `zh-tw-sassy-daily`（台湾贱萌厌世口语包）
     * `ko-k-meme-lazy`（韩国松弛感搞笑梗包）
     * `ko-office-dual`（韩国职场敬语+下班吐槽包）
     * `en-reaction-memes`（欧美反应与热梗包）
     * `en-slack-remote`（欧美 Slack/Discord 远程办公梗）
     * `pt-br-zoeira`（巴西 WhatsApp Zoeira & Sextou）
     * `es-latam-chisme`（拉美吃瓜戏精与温暖日常）
     * `ar-hospitality-eid`（阿拉伯待客祈福与斋月开斋节）
     * `hi-desi-chai-festive`（印度茶歇戏精与排灯节，支持 Hinglish）
     * `id-santuy-lebaran`（印尼 Santuy 缩略梗与开斋节）
3. **第三层：AI 智能文化策划（`theme-planner.ts` 升级）**
   * 在 `planCustomThemeSlots()` 的 `systemPrompt` 中注入对应 `MarketProfile.culturalPromptGuidance`：
     * 明确要求 LLM **使用目标语言真实聊天口语、当地流行短语与文化典故**，**严禁直译中式或美式梗**。
     * 为 `ja` / `ko` 增加可选敬语模式（`polite` 自动启用日文敬语/韩文 존댓말，`funny`/`sarcastic` 启用朋友平语）。
     * 为 `ar` / `id` 自动注入文化安全约束（不生成酒精、猪、不当手势动作）。
     * 为 `hi` 增加支持 Hinglish 的提示词开关（当用户想法含拉丁印地语或选择 Hinglish 风格时输出地道 Hinglish）。

---

### 5.3 导出平台规格扩展（`src/lib/slicer/platform-specs.ts`）

当前支持：`wechat`、`line`、`whatsapp`、`telegram`、`discord`、`slack`。建议新增 2 个决定核心海外市场体验的平台规格：

| 新增平台 ID | 目标市场 | 核心导出规格 | 配套物料与合规提示 |
| :--- | :--- | :--- | :--- |
| **`kakaotalk`** | 韩国 (`ko`) | `360×360` 透明 PNG，单文件 ≤ 200KB（推荐），标准静态提交为 **24 张或 32 张** | 提示 KakaoTalk Emoticon Studio 投稿要求（透明底、白边抗深色模式、24/32 张档位建议：4×4 生成 2 套拼 32 张） |
| **`imessage`** | 美国/英国/日本 (`en`, `ja`, `fr`) | `408×408` 透明 PNG（Apple Medium 贴纸标准，单文件 ≤ 500KB）+ 可选 `618×618` Large | 提示 iOS 端直接“保存透明 PNG → 照片长按添加贴纸”或导出至 iMessage Sticker Pack App |

---

### 5.4 多语言文字渲染质量与排版优化（`src/lib/prompt/builder.ts`）

不同文字系统在图像模型（Gemini / OpenAI Image）中的渲染良率差异巨大，需针对性调优：

| 文字系统 | 涉及语言 | 已知渲染风险 | 提示词与字数策略 |
| :--- | :--- | :--- | :--- |
| **拉丁字母** | `en`, `es`, `pt`, `fr`, `de`, `id` | 整体良率高，但超过 3 词易拼错或变小看不清 | 控制在 1–3 短词（≤14 字符），欧美风鼓励加粗卡通字体或无字纯反应。 |
| **东亚方块字** | `zh`, `zh-TW`, `ja`, `ko` | 笔画复杂字在 4×4 小格易糊；繁体/日文汉字偶有简繁混写 | 预设词严控 2–5 字；`zh-TW` 显式强调 `Traditional Chinese characters only`；`ja` 强调 `large bold high-contrast Japanese lettering`；`ko` 强调 `clean rounded Hangul`。 |
| **阿拉伯文 (RTL)** | `ar` | 字母连写断裂、词序反转、长句乱码 | 预设词严控 1–2 短词（如 `هلا والله`、`تم!`、`شكراً`、`رمضان كريم`）；保持 RTL 明确指令，并提供“纯图案无字”快捷选项。 |
| **天城文** | `hi` | 元音附标与顶部横线容易畸变 | 预设词严控 1–2 极短常用词（如 `नमस्ते`、`वाह!`、`मस्त!`、`चाय?`）；同时提供 **Hinglish（拉丁字母拼写）** 选项解决可读性与渲染稳定性。 |

---

## 六、分阶段实施路线图（可直接按 Sprint 排期推进）

### Phase 0：快速止血与区域默认生效（预计 3–5 个工作日，最高 ROI）
* **目标**：不改数据库、不新增大图素材，先消除最刺眼的“中国中心化违和感”。
* **具体交付物**：
  1. 新建 `src/config/markets.ts`，配置全部 12 个 locale 的 `defaultStyleId`、`recommendedStyleIds`、`defaultExportPlatform`、`exportPlatformOrder` 与 `culturalPromptGuidance`。
  2. 接入 `StudioWorkspace.tsx` 与 `PackExporter.tsx`，实现按语言自动切换默认画风、画风排序与默认导出平台。
  3. 人工深度润色 `src/config/preset-captions.json` 中最显眼的直译硬伤（尤其是 `en` 的 `GM!` 和中式梗、`zh-TW` 的大陆用语、`ja` 的敬语自然度、`pt`/`es` 的地道表达）。
  4. 升级 `src/lib/prompt/theme-planner.ts`，将 `culturalPromptGuidance` 注入 AI 主题规划提示词，并补充单元测试（覆盖 `tests/caption-languages.test.mjs` 与 `tests/prompt.test.mjs`）。
  5. 为 `en` 在 Studio 中强化“无字反应模式（No Text）”的可见度。

### Phase 1：高付费核心市场攻坚 — 日 / 台 / 韩 / 美（预计 2 周）
* **目标**：打透付费意愿最高的 4 大核心市场（`ja`、`zh-TW`、`ko`、`en`）。
* **具体交付物**：
  1. 在 `src/config/themes.ts` 中新增 `featuredLocales` 与 `localeSlotOverrides` 机制，重构 `daily-essentials`、`foodie-life`、`festive-celebration` 的跨文化适配。
  2. 上线首批 **7 套区域原生爆款主题包**：`ja-keigo-business`、`ja-dekamoji-daily`、`zh-tw-sassy-daily`、`ko-k-meme-lazy`、`ko-office-dual`、`en-reaction-memes`、`en-slack-remote`。
  3. 在 `src/lib/slicer/platform-specs.ts` 中新增 **`kakaotalk`** 与 **`imessage`** 导出规格与合规检查项，同步补齐 `tests/export-presets.test.mjs`。
  4. 制作并上线 2 套高回报新画风：`korean-lazy-doodle`（韩系松弛线稿）与 `line-big-text`（日台大字贴图风），补齐 `public/styles/*.webp` 预览图与多语言标签。

### Phase 2：高量级增长市场与节庆营销 — 拉美 / 东南亚 / 中东 / 印度 / 欧洲（预计 2–3 周）
* **目标**：激活 WhatsApp 病毒传播区与年度节庆流量波峰。
* **具体交付物**：
  1. 上线第二批 **6 套区域原生主题包**：`pt-br-zoeira`、`es-latam-chisme`、`ar-hospitality-eid`、`hi-desi-chai-festive`、`id-santuy-lebaran`、`eu-dry-humor`（面向 `fr`/`de` 的法德冷幽默/生活包）。
  2. 在配文语言选择中，为印度市场增加 **Hinglish** 支持或预设双轨切换；完善 `ar` / `id` 的文化安全检查规则。
  3. 首页与导出预览区支持**区域化聊天气泡模拟**（`zh` 微信绿白气泡、`ja`/`zh-TW` LINE 浅蓝底绿气泡、`ko` KakaoTalk 蓝底黄气泡、`en`/`es`/`pt`/`de`/`fr`/`ar`/`hi`/`id` WhatsApp & iMessage 气泡），让不同地区用户 3 秒产生“这就是为我做的”代入感。
  4. 视数据表现补充 `rubberhose-retro`、`ligne-claire-bd`、`desi-pop-vibrant` 新画风。

### Phase 3：数据飞轮、热梗常态化更新与新语种扩张（持续迭代）
* **目标**：建立“数据验证 → 月度热梗上新 → 新市场复制”的长期护城河。
* **具体交付物**：
  1. **核心埋点体系**（严格脱敏、不记录用户隐私内容）：按 `locale` 统计画风点击率、主题选用率、**用户手动改写预设文案的比例（改写率越高说明本土预设越不地道！）**、无字模式占比、导出平台分布与付费转化率。
  2. **全球节庆日历运营**：提前 3 周在对应 locale 自动将当季主题置顶（1–2 月春节/Seollal、3–4 月斋月/开斋节/花见、5–6 月毕业季、10 月万圣节/排灯节、11–12 月感恩节/圣诞/跨年）。
  3. **高潜新语种扩张**：优先拓展 **泰语 (`th`)**（直连现有 LINE 生态，ROI 最高），其次 **越南语 (`vi`)** 与 **俄语 (`ru`)**。

---

## 七、跨市场文化合规与防翻车检查清单

在制作预设模板、文案与示例图时，所有市场必须通过以下红线审查：

| 检查维度 | 具体红线与规范 |
| :--- | :--- |
| **宗教与饮食禁忌** | 面向 `ar`、`id` 的预设及示例图**严禁**出现猪、酒精/碰酒杯、赌博、暴露着装或宗教圣像；面向 `hi` 避免不当使用牛或宗教神祇进行恶搞。 |
| **手势文化差异** | “OK 手势”在巴西 (`pt`) 部分语境可能带冒犯含义，“竖大拇指”在中东部分地区曾有歧义，尽量以**挥手、比心、击掌、鼓掌、举咖啡/星星/小花**等全球正向动作替代。 |
| **语言变体尊重** | `zh-TW` 禁用简体网络热词硬翻；`pt` 以巴西葡语习惯为主；`es` 避免单一地区脏话（如避免粗俗感叹词）；`ja`/`ko` 严格区分敬语与平语，防止用户错发给上司社死。 |
| **知识产权与版权** | 所有区域热门风格（如日系大字、韩系松弛涂鸦、白烂猫感、Pentol 感）**仅借鉴视觉质感与情绪结构，绝不抄袭具体知名 IP 造型、名称或受版权保护的明星肖像**。 |
| **AI 文字渲染兜底** | 任何非拉丁语系（`ar`、`hi`、`ja`、`ko`、`zh-TW`）新主题上线前，必须用真实图像 Provider 生成至少 3 组样本验收文字清晰度；对易错字自动缩短词长或提供“无字版”推荐。 |

---

## 八、验证指标（如何判断这次区域化调整真正有效？）

上线 Phase 0 与 Phase 1 后，建议重点追踪以下 5 项分区域 KPI（按 `locale` 维度对比改造前后 14–30 天数据）：

1. **海外首单转化率（First-Pack Generation Rate by Locale）**：非 `zh` 访客进入 Studio 后完成首次生成的比例（目标：Phase 1 完成后提升 **+35%~60%**）。
2. **预设文案保留率（Preset Caption Acceptance Rate）**：用户直接采用区域预设文案而未大幅手改的比例（衡量“文化转译是否地道”的最直接指标，目标：**≥ 65%**）。
3. **画风切换摩擦度**：用户保留区域默认画风或从 Top 6 推荐中选择的比例（目标：**≥ 75%**）。
4. **导出完成率与平台匹配度**：生成完成后成功点击对应本土平台（LINE / WhatsApp / KakaoTalk / Discord / iMessage）打包下载的比例（目标：**≥ 80%**）。
5. **海外付费转化率与复购率（Paid Conversion & Repeat Packs）**：重点观察 `ja`、`zh-TW`、`ko`、`en` 四个核心付费市场的积分包购买率提升幅度。
