# deeplink-relay-server 发布说明

- **版本**：2.21.2
- **交付日期**：2026-12-11
- **包内容**：`deeplink-relay-server-2.21.2-src`（干净源码）、`deeplink-relay-server-2.21.2-run`（开箱可运行，自带 Node 运行时）
- **Node 要求**：>= 22.13（可运行版自带 v24.21.0 Windows x64 运行时，无需另装）

> **2.21.2 本次发布（2026-12-11）**：修复会话管理界面的删除失败。WebUI 之前把「移入回收站」发成 `POST /web/chats/:id/trash`，服务端只接受 `DELETE`，于是落到“接口不存在”；多选删除和单条删除都受影响。现在前端统一改用 `DELETE /web/chats/:id`（彻底删除带 `?purge=1`），服务端同时兼容旧的 POST 调用。

> **2.21.1 本次发布（2026-12-11）**：①附件下载失败的会话会记入待重试集合，**下一次定时拉取无条件重新补拉**，不再被 10 分钟自动补拉节流挡住；补拉成功或附件已归档后自动移出集合。②精简 WebUI 重复文案：去掉身份卡片与下拉池的重复提示、DSH 账号数量提示，合并附件说明，修正第三方协议提示语；保留身份名称、拖拽编排、会话结构修复、空会话引导等必要说明。

> **2.21.0 本次发布（2026-12-11）**：①DS 会话版本表改为直接按官方消息树（同一 `parent_id` 的兄弟回答）生成，重新生成的历史版本不再丢失，也不再合并旧归档产生幽灵版本；②DS 正文引用 `[reference:N]`/`[citation:N]` 映射到客户端来源编号，历史与流式都能显示引用角标；③清理思考/正文里的 `Found N web pages` 状态文本；④重新生成时等待官方落出正文并切换当前分支，空壳/限频（`Editing/regeneration too frequently`）会明确提示且不产生空版本；⑤中继 API 会话落库统一 `m_1/m_2…` id，修复按接口 id 重新生成报“没有可重新生成的回答”；⑥客户端首次中继 API 对话即携带本地会话 id，首个对话不再漏存。

> **2.20.9 本次发布（2026-12-11）**：修复 DS 联网搜索来源丢失。官方搜索结果是增量 patch（`fragments/<i>/results`、`/queries`），之前只处理完整片段导致客户端收不到 `event: search`。现在会累积增量结果、流结束统一下发，并在流片段为空时从官方详情补一次；客户端引用/来源可正常显示。

> **2.20.8 本次发布（2026-12-11）**：①`/client/sessions/import` 支持 assistant message 的 `versions/activeVersionId`（客户端把本地重新生成的多个回答一并推送，服务端不再只剩当前一条）；②WebUI 会话详情把 `versions` 展开显示为「版本 1/n、2/n（当前）」，不再只显示一条；③客户端 `pushSession` 改为 `onConflict:'overwrite'`，重复推送会更新同一条服务器会话并补齐版本。

> **2.20.5 本次发布（2026-12-11）**：GitHub 资产下载改走 API 端点 `api.github.com/repos/.../releases/assets/:id`（`Accept: application/octet-stream`），并对网络错误/429/5xx 重试 3 次；解决部分网络下 `github.com` / `release-assets` 下载超时、`fetch failed` 的问题。

> **2.20.4 本次发布（2026-12-11）**：修复 `scripts/install-watchdog.ps1` 使用 `TimeSpan.MaxValue` 导致任务计划 XML 超出范围的问题（改为 3650 天重复窗口）；用于线上端到端验证 GitHub Release 自动更新链路。

> **2.20.3 本次发布（2026-12-11）**：GitHub Release 自动更新（方案 A）。①新增 `RELAY_UPDATE_AUTO=1`：按间隔/时间窗检查 Release，自动下载并校验 `*-src.zip`，依赖/Node 要求变化时拒绝自动更新。②新增独立 `scripts/update-supervisor.mjs`：旧进程退出后应用文件、启动新版本、轮询 `/healthz`+`/readyz`；失败自动恢复程序快照与更新前数据库并拉起旧版本。③更新状态持久化到 `data/updates/state.json`，日志写入 `data/updates/update.log`；启动时对账未完成更新。④修复 Release zip 根目录带版本号（含 `.`）时解压找不到文件的问题，以及 Windows 子目录路径导致只应用顶层文件的问题。⑤新增 `scripts/install-watchdog.ps1`（任务计划看门狗，可选）。⑥更新下载默认选 `-src.zip`（约 1 MB），不再下载 40 MB run 包。

> **2.20.2 本次发布（2026-12-11）**：①DS 搜索改为官方**全文索引**（`/api/v0/index/query`）：正文、思考都能命中，按会话聚合返回 `snippet/matchCount`，不再只过滤标题；结果缓存 2 分钟。②DS 列表改为「快照即时返回 + 后台**全量**刷新」：不再做增量拼接，会话按 id 去重，避免旧会话续聊后排序/重复的顾虑；客户端分页照常，首次无快照先返回前几页。③安全加固：自动更新强制校验发布包 SHA256（无摘要默认拒绝，可用 `RELAY_UPDATE_ALLOW_UNSIGNED=1` 显式放宽）；zip 解析增加条目数/中央目录/单文件/总解压量上限，防 zip 炸弹；头像抓取（官方/DSH 自定义头像）接入出站 SSRF 校验。④删除已废弃的 DS 列表增量合并与后台预拉代码。

> **2.20.1 本次发布（2026-12-10）**：DS 账号四项修复。①列表刷新改为**增量合并**：官方列表按更新时间倒序，翻到快照里已有的会话就停止并拼上快照尾部，日常刷新从 50+ 页降到 1~3 个请求；没有快照时才全量拉一次。②DS 会话详情不再清空附件：按需下载官方附件到本地归档并返回本地 `url`（`archived=true`），客户端可直接看图/下载，`capabilities.attachments` 也改为 true。③DS 联网搜索接通：`search`/`webSearch`/`web_search`/`search_enabled`/`tools` 任一字段开启；官方 `TOOL_SEARCH` / `TOOL_IMAGE_SEARCH` / `TOOL_OPEN` 片段会以 `event: search` 实时下发，并在 `done.searches` 与会话 `blocks` 中保留。④DS 头像：身份来源为 `dsweb:<id>` 时也走官方头像接口，`identity.effective.avatarUrl` 映射到 `ds:<id>`，不再显示首字母占位图。

> **2.20.0 本次发布（2026-12-10）**：①客户端「API 账号」聊天改走与代理层同一套路由：支持 DSH 账号、按聊天列顺序自动故障切换（网络失败/429/5xx 换下一个上游），并恢复用量记录（tokens 写入调用日志）与会话抄写；错误不再只剩「网络异常」，会返回具体上游与原因。②余额按「API 小计 + 各 API 账号 + DSH 小计 + 各 DSH 账号」分类下发（`fields` 与 `accounts` 同时给），修复客户端刷新余额总是「未配置 API Key」（完整行未取到密钥）的问题；第三方网关也可手动查余额（需实现 `<base>/user/balance`，不支持会明确提示）。③补上 `GET /api/v1/client/avatar`：API 账号昵称/头像跟随当前身份来源（身份选 DSH 时，切到 API 账号显示该 DSH 的昵称与头像），DS 账号头像 / 首字母占位图都能正常出图。④附件跟随会话进回收站：删除会话时只把「没有其它存活会话引用」的附件标记删除，恢复会话时一并恢复，清空回收站时物理清理；打开附件页时先重建引用索引再对账，历史「100 条会话却有 800 多个附件」会回落到真实数量。⑤附件页性能：划到底部自动加载、只追加新卡片（不整块重绘）、图片改走服务端缩略图（`thumb=1`），大附件列表滚动明显更顺。⑥移除积木详情里「DS 路线 第 N 位（语音服务）」这行与「移出 DS 路线」按钮；存储分析文案「附件原件（物理去重）」改为「附件原件」。

> **2.19.9 本次发布（2026-12-10）**：DS 列表刷新改成「先探顶再决定」：只请求置顶页 + 普通第一页（2~3 个请求），顶部没有新会话、没有更新时间/置顶变化就直接沿用快照，不再为了确认「有没有新对话」翻完 1600 多条；快照有效期 60 分钟，只有手动刷新/定时同步才真正回源，日常浏览零请求。翻页间隔 150ms，遇到 429 回退旧快照并在响应里标 stale，不再把错误丢给客户端。

> **2.19.8 本次发布（2026-12-10）**：①DS 列表改为「快照 + 10 分钟有效期」，只有手动刷新、定时同步或超过有效期才回官方翻页；快照持久化到 client_cache（只存标题/时间/置顶，不是聊天数据），重启不用重翻；翻页间隔 400ms，429 时直接回退旧快照而不是报错。②去掉启动/切页时的后台预热（这是把官方接口打满、频繁 429 的元凶）。③`source=relay`（客户端里的「中继 API」）现在返回与「本地 / API」同一份列表，修复该账号一直空列表的问题。④强制刷新 60 秒去抖，客户端切标签的 force 不会每次重翻 16 页。

> **2.19.7 本次发布（2026-12-10）**：①彻底分开两类数据：`本地 / API` 只来自导入与官方记录同步（本机归档），`DS 账号` 的列表每次从官方实时拉取、60 秒内存缓存、**不落会话表**，打开会话实时回源，改名/置顶/删除全部映射官方；v23 迁移把历史 `ds:*` 行并入本地，导入不再按标题误标 DS 账号。②修复置顶会话读不到：官方置顶在 `pinned=true` 的独立分页，之前只翻非置顶页；列表现在置顶优先。③修复切换来源「标签切了列表不切」：切换即清空列表 + 请求序号防竞态，列表首屏不再强制刷新官方（避免每次切换等十几秒）。④手动拉取优先：手动开始时自动拉取自动停止，排队中的手动任务也会阻止自动任务插入。⑤余额同时给合计与分项（`fields` 合计 + `accounts` 每个上游/DSH 账号明细）。

> **2.19.6 本次发布（2026-12-10）**：①会话来源改为「本地 / API 一类、DS 账号各自独立」，DS 账号定位为官方网页的实时映射：列表只存标题索引，点开即回官方取正文，发消息 / 改名 / 置顶 / 删除全部走官方接口，DS 附件不再落本地也不再显示（本机也存不下来）；DS 搜索在本地索引未命中时直接扫描官方列表兜底。②客户端余额接口现在会汇总 DSH 账号余额（`accounts` 给明细，含赠送额度），不再只返回 API 上游。③新增「附件搜索」接口 `GET /api/v1/files/search`：只搜本地归档附件，按文件名匹配，支持 kind / sessionId 过滤。④「附件压缩」更名「图片压缩」，处理速度改为纯并发（快速=全核心、标准=1/4 核心、省资源=单核），不再影响输出体积；点击「保存异步设置」保存异步拉取；「同时下载附件」设为固定行为并移除选项。⑤迁移会话到本地/其他源前会先回官方重新拉取，迁走的是最新内容。

> **2.19.5 本次发布（2026-12-10）**：①会话管理把「本地」与「API」合并为一类（标签「本地 / API 数量」，API 会话在行内标 `API`），DS 账号各自独立成标签、列表互不混入；②修复「部分对话点开全空白」：DS 账号列表刷新只写索引（messages 为空），之前点开直接返回空会话 —— 现在读取时自动回官方拉正文并写回本地，早期已完整拉取的会话本来就有内容；③修复无法读取/无法加载详情/删不掉的脏会话：清掉 id 为空的幽灵行、删除时官方失败也照样清本地（并防止下次刷新复活）、消息缺 id 时自动补齐（客户端会因缺 id 判整条会话加载失败）、错误文案不再显示 `[object Object]`；④WebUI 详情失败时保留「重新拉取 / 删除」入口，DS 列表支持分页拉全（不再只看前 200 条）。

> **2.19.4 本次发布（2026-12-10）**：修复 DS 账号续聊被官方当成「新分支/编辑输入」的问题。续聊时先取官方会话最后一条消息 id 作为 `parent_message_id` 再发 completion，新消息挂在同一链上（此前传 null，官方会新建根分支，表现为旧对话像被替换）；同时修正「官方会话转本地 payload」被重复转换导致本地缓存为空/少最后一条回复的问题（续聊后本地立即能看到完整 2 轮 4 条消息）。

> **2.19.3 本次发布（2026-12-10）**：按使用反馈继续修。①账号返回把「API」与「DSH」合并为同一个 API 源；API 只要在服务调度里配置了积木即视为可用（不查余额）；②DS 账号会话「…」补齐重命名 / 置顶 / 删除（走官方接口并同步本地缓存），不再只读；③修复 DS 账号开关不生效（账号列表查询漏了 enabled 字段），开关改为真正的滑动开关，去掉「当前」标记；④DS 头像改为 data URL 直接随 identity 下发（同时保留绝对 URL），客户端拿不到图片也能显示；⑤文件名乱码：multipart 支持 filename*=UTF-8，官方文件名做 percent/UTF-8 还原，并新增启动迁移修复历史乱码文件名。

> **2.19.2 本次发布（2026-12-10）**：按使用反馈修正。①迁移/复制弹窗按钮改为深色文字（此前浅色看不清）；②「本地」与「中继 API」合并为同一套账号（切换栏只保留 本地 / DS 账号，本地源直接返回上游模型与余额，迁移目标不再重复出现「中继服务器」）；③修复上传附件中文文件名乱码（multipart 文件名按 UTF-8 还原）；④服务调度（反代）DS 账号从「拖拽积木/按顺序尝试」改为**列表 + 开关 + 切换当前**：开启即启用（客户端可切换、不影响拉取同步），关闭即隐藏；语音服务轨道保持不变。

> **2.19.1 本次发布（2026-12-10）**：补齐 v3 落地后的功能缺口。①WebUI 会话管理新增**账号切换栏**（本地/中继API/DS账号，只显示启用的）、列表**来源徽标**、「…」菜单新增**详情**与**迁移/复制**（通用确认弹窗 + 进度）；②存储页新增**全 App 分析**（数据库/附件/备份/正文/未归类，如 secret.key 等）；③导入/导出文案改为「本地对话」，导入/导出只针对本地；④上游接口 → DS 账号新增**启用开关**（禁用后不出现在切换栏、定时任务跳过）；⑤服务端补强：DS 列表**全量分页**（先同步 2 页、其余后台补齐，切换不卡）、「copyMode=off」 真正不抄写、重放遇到 DS 空壳先拉官方、导入**优先按 id** 命中官方会话再按标题、导出强制本地、旧 /v1/models 不再下发 ds-chat。

> **2.19.0 本次发布（2026-12-10）**：**客户端接口 v3 落地**。历史记录按来源彻底分开：`local`（本地）、`relay`（中继 API）、`ds:<账号id>`（DS 官方账号），互不干涉；App 只用统一 16+4 个接口（`/api/v1/client/*`）：bootstrap / sources / identity / avatar / sessions(list·detail·meta) / models / balance / chat / attachments / jobs(transfer·import·export·pull·compress) / storage / events。新增：DS 账号头像与昵称（官方 `/api/v0/users/current` 的 `id_profile.picture`，服务端代理+缓存，失败回退首字母占位图）；DS 账号启用开关（禁用后不出现在 sources、定时任务也跳过）；迁移矩阵（下载/上传/服务端重放）与通用确认弹窗协议（覆盖/新建/跳过）；导入自动按标题/id 匹配官方会话并打标为对应 DS 源；全 App 存储分析（含 cache/unknown）。旧接口保留给 WebUI，App 无需再调用。

> **2.18.3 本次发布（2026-12-10）**：**用内置 sharp 取代 ffmpeg 做附件压缩**（随包分发、无需安装，单张图约 20–40ms，实测 557 张图 22 秒、0 失败、释放 24.9MB；ffmpeg 仍作为可选兜底）；修复附件卡片「下载 / 会话」按钮不在同一水平线；从附件页跳转会话后**左侧会话列表自动滚动到对应位置**。
>
> **2.18.2 发布（2026-12-10）**：**会话管理新增「附件」页**（展示全部附件、缩略图、按文件名/会话标题搜索、类型过滤、下载、回到会话）；**附件补齐增强**——补齐请求遇到已有任务会自动排队而不是直接失败，自动补拉上限 80→300 条/轮、间隔 30→10 分钟、节奏 1s→0.4s，补下后把本地 id 写回会话；新增「附件 → 会话」引用索引（旧库首次打开附件页自动重建）。
>
> **2.18.1 发布（2026-12-10）**：修复「官方 DS 网页版附件拉取/补齐」——历史拉取失败或未下载的图片/文件现在可以自动重试并补齐，WebUI 新增「补齐缺失附件」入口；同时修复合并逻辑丢失已归档附件 id 的问题。详见第二节。
> **当前 ds_web 调用逻辑还在打磨，暂时不推荐使用。**

## 一、本次交付包含什么

最终交付目录与 zip（暂存构建用 `dist-*` 命名放在 `release\` 下，终版用正式包名放在 `release\final\` 下）：

| 交付物 | 说明 |
| --- | --- |
| `deeplink-relay-server-2.18.3-src/` + `.zip` | 干净源码：`src/ public/ docs/ scripts/ deploy/ test/`、`package.json`、`package-lock.json`、`pnpm-lock.yaml`、`README.md`、`.env.example`、启动脚本、本说明。不含 `node_modules/`、`data/`、`backups/`、`.env`、测试截图、旧 zip。 |
| `deeplink-relay-server-2.18.3-run/` + `.zip` | 在源码版基础上追加 `node/bin/node.exe`（v24.21.0）、已安装的 `node_modules/`（与 `D:\aTamp\pnpm-cache` 硬链接）、空 `data/` 目录。解压后可双击启动，无需系统 Node。 |

> zip 内层目录名与包名一致；打包使用 Windows 自带的 bsdtar（`tar.exe -a -cf`），
> 非 ASCII 文件名带有 ZIP 的 UTF-8 文件名标志（general purpose bit 11），
> 解压后中文文件名（`启动-无窗口.vbs`、`关闭中继.vbs`、`安装依赖.bat`、`使用说明.txt`）正常显示。
> 说明：PowerShell 5.1 的 `Compress-Archive` / .NET `ZipArchive` 写中文名时不设该标志，Explorer 解压会乱码，因此未采用。

## 二、2.18.1 修复内容（官方网页版附件拉取 / 补齐）

背景：官方网页版（chat.deepseek.com）的附件是「元数据 + 带时效签名的文件地址」，下载失败时旧逻辑只在会话里留一个 `file-xxx` 官方 id（`archived:false`），之后增量拉取只按会话更新时间判断，**永远不会再补**，于是 Web 端长期看不到图片/文件。

修复：

1. **附件下载重试**（`src/dsweb.mjs`）：下载失败按「429/5xx/网络错误」退避重试（最多 3 次，尊重 `Retry-After`），4xx 才换 `ty` 类型；签名过期会用 `fetch_files` 重新换一份。
2. **合并逻辑保留归档附件**（`src/dsweb.mjs`）：`mergePayloads` 现在会按「官方 id / 本地 id / 文件名+大小」合并消息附件，**已归档的一侧优先**，并把补下成功后的本地 id、大小、mime 写回会话，WebUI 立即可取图；此前本地消息优先，补下的附件会被丢掉。
3. **新增「补齐缺失附件」**（`src/dsweb-routes.mjs` + WebUI）：
   - 新接口 `GET /api/v1/dsweb/attachments`：统计附件总数 / 已归档 / 缺失 / 涉及会话数；
   - 新接口 `POST /api/v1/dsweb/backfill`：只扫描「有官方 id、没有本地归档」的会话，逐条重新拉取并下载附件（`scope=files`，不新增/不改写正文，可取消）；
   - WebUI「数据同步 → 官方聊天记录 → 拉取」卡片新增「补齐缺失附件」按钮，显示「已归档 x / 共 y，缺失 z（n 个会话）」。
4. **增量拉取自动补拉**：定时/增量拉取结束前会顺带补拉「有附件未归档」的会话（每用户 30 分钟最多一轮、每轮最多 80 条），无需手动点击。
5. **官方返回空会话防御**：拉取时若官方返回空消息（限流/风控），直接跳过并计数，绝不用空内容覆盖本地。

用法（已部署 2.18.1 后）：

- 打开 WebUI → 数据同步 → 官方聊天记录 → 选账号 → 点「补齐缺失附件」，等待进度条完成即可；图片会写进 `data\files\blobs`，会话里的附件变为已归档。
- 若账号令牌已过期，先在「上游接口 → 登录 DS 账号」重新登录；限流时把「拉取间隔」调大（3000–5000ms）。

## 二-附、2.17.0 主要变更（历史）

> 来源：以下条目摘自仓库内 `docs/API.md` 的版本更新记录（v2.17.0 各条）与「单账号与展示身份 / 连通性检测 / 自动更新 / 备份 / 严格模型」等专题段落，属**摘录整理**，未做主观推断；
> 具体行为以代码（`src/*.mjs`）与 `docs/API.md` 原文为准。

- **控制台精简 + 单账号**：移除多用户与 WebUI 账号管理，只保留单一管理员；「来源编排」改名「服务调度」，DS 账号面板拆成「DS 账号 / 语音服务」两列；「未知模型报错」固定开启。
- **自动更新**：设置页支持程序内下载 Release zip → 覆盖程序文件 → 自动重启；备份页支持历史备份热加载。
- **展示身份**：本机名称/头像、任一 DSH 账号、任一 DS 账号三选一，客户端通过 `relay/info` 获取解析结果。
- **备份**：手动/自动分区，间隔与保留份数可自定义，手动备份不限量、可重命名；令牌「吊销」改为直接删除。
- **DS 网页转发**：`buildPrompt` 不再拼接「用户：/助手：」标签；转发完成后按网页生成的标题抄写本地会话。
- **DS 拉取**：默认拉取间隔 120 秒 → 10 秒（DB v17 迁移）；进度视图新增 `step/currentTitle/fileDone/fileTotal/nextInMs`；支持 `withFiles:false` 跳过附件下载。
- **标题清洗**：新增 `src/session-title.mjs`，去掉 DeepSeek 网页标题里的日期/星期/Web 等元信息；DB v19 启动时一次性清洗历史标题。
- **审计与安全修复**：`/api/v1/system/update/apply` 未认证改为 401；超大请求体先按 `content-length` 返回 413；SSRF 白名单补齐 `localhost.localdomain`、`*.local`、`*.internal`；`/` 与 `/vendor/*` 只允许 GET/HEAD；下载文件名清洗控制字符并给 RFC 5987 编码。
- **附件压缩**：去掉终端输出，改为结果摘要；异步拉取并入定时拉取卡片。

## 三、WebUI 修复清单（2026-12-09，2.17.0 交付时）

> 改动集中在 `src/webui.mjs`（6962 行，SHA256 `96713C9A…`）。每项均有修复前后截图与复现脚本，见 `交付说明.md` 的「验证证据」。

1. **【P0】会话正文含裸链接时整页卡死**：内联 Markdown 的裸链接分隔符数组里混入了一个空字符串（历史上应为全角句号 `。`），`indexOf('')` 恒返回起点，链接结束后 `pos` 不再前进，`appendInline()` 死循环，浏览器标签页完全冻结、只能强杀。已恢复 `'。'`，并加「空分隔符跳过」与「结束位置必须前进」两层兜底。真实数据会话「仿DeepSeek开源软件」修复前必现卡死、修复后 1.6s 渲染，裸链接恢复为可点击。
2. **引用标记渲染**：模型正文中的 `[reference:N]` / `[citation:N]` 此前原样显示（真实数据 107 个会话、240 条消息共 3358 处）。现在仅对 assistant 正文按「联网搜索结果顺序」渲染为可点击上标；下标越界或没有对应结果时只显示序号、不猜链接；代码块、行内代码、思考过程与用户消息保持原样；明暗主题均可读。
3. **390px 窄屏「上游 → 登录 DSH 账号」行溢出**：邮箱/余额文本不可收缩，把「刷新/删除」按钮挤出卡片，删除按钮被裁切。已为 `.item .meta` 增加收缩与省略号规则。
4. **余额显示 16 位小数**（如 `¥8.2933437300000000`）：接口返回的原始字符串被直接拼进界面。已统一 `toFixed(2)`，非数值时回退原字符串。

同时修正了文档与实现不一致：README 的「零第三方依赖」表述（实际存在可选依赖 `argon2`，未安装会自动回退内置 scrypt）；`docs/API.md` / `docs/API-INDEX.md` 中已在 v2.17.0 下线的多用户接口改为「已下线」说明。

## 四、目录结构（可运行版）

```
deeplink-relay-server-2.18.3-run/
├─ node/bin/node.exe         自带的 Node 运行时 v24.21.0（Windows x64）
├─ node/LICENSE              Node.js 许可证（随运行时一并分发）
├─ node_modules/             已安装依赖（argon2 0.41.1，与 D:\aTamp\pnpm-cache 硬链接）
├─ data/                     空数据目录（首次启动自动建库并打印管理员密码）
├─ src/                      后端与内置 WebUI（webui.mjs）
├─ public/vendor/katex/      离线 KaTeX 前端资源
├─ docs/                     API、设计、HTTPS、部署等文档
├─ deploy/                   Dockerfile、docker-compose、Caddyfile、nginx.conf、systemd unit
├─ scripts/                  start-hidden.ps1、stop-relay.ps1、gen-cert.mjs、restore.mjs 等
├─ test/                     项目自带测试（约 60 个 .mjs）
├─ package.json / package-lock.json / pnpm-lock.yaml
├─ README.md / .env.example
├─ start-windows.bat         双击启动（前台，显示日志与首次密码）
├─ start-https.bat           自签/自备证书的 HTTPS 启动
├─ start-https.sh            Linux/macOS 版
├─ start-linux.sh / start-mac.sh
├─ 启动-无窗口.vbs           后台无窗口启动（日常入口）
├─ 关闭中继.vbs              后台停止
├─ 安装依赖.bat              重装依赖（强制 pnpm store = D:\aTamp\pnpm-cache）
├─ 使用说明.txt              中文使用说明
└─ RELEASE-NOTES.md          本文件
```

## 五、启动方式

1. **可运行版（Windows）**：解压 → 双击 `start-windows.bat`（前台）或 `启动-无窗口.vbs`（后台）→ 浏览器打开 `http://127.0.0.1:8443/`。首次启动在控制台打印 `admin` 与随机密码（只显示一次），也可用环境变量 `RELAY_ADMIN_PASSWORD` 指定初始密码。
2. **源码版**：安装 Node 22.13+ → 双击 `安装依赖.bat`（或 `node 安装依赖` 流程）→ 双击 `start-windows.bat`；Linux/macOS 用 `./start-linux.sh` / `./start-mac.sh`（需系统 Node）。
3. **改端口**：`.env` 里 `RELAY_PORT=8443` 改成目标端口（推荐），或启动前 `set RELAY_PORT=9000`。
4. **HTTPS**：`node scripts/gen-cert.mjs` 生成自签证书后 `start-https.bat`；公网建议 Nginx/Caddy 终止 TLS（见 `deploy/`）。
5. **开机自启**：`node scripts/install-autostart.mjs`（卸载加 `--remove`）。

启动脚本的 Node 查找顺序统一为：**包内 `node\bin\node.exe` → PATH 中的 node → `%ProgramFiles%\nodejs` / `%ProgramFiles(x86)%\nodejs` / `%LOCALAPPDATA%\Programs\nodejs`**。
`start-windows.bat`、`start-https.bat`、`scripts\start-hidden.ps1`（VBS 背后真正干活的脚本）都已按此顺序改造；`start-linux.sh` / `start-mac.sh` / `start-https.sh` 也会优先用包内 `./node/bin/node`（Linux/macOS 上不存在时回退系统 node）。

## 六、依赖与缓存位置

- 运行时依赖：`argon2@0.41.1`（自带 win32-x64 / linux / darwin 预编译二进制，**无需编译器**）。
- **pnpm store**：`D:\aTamp\pnpm-cache`。安装命令：
  `node pnpm.mjs install --prod --ignore-scripts --node-linker=hoisted --store-dir D:\aTamp\pnpm-cache`。
  `node_modules/` 中的文件与该 store 是硬链接（`fsutil hardlink list <文件>` 可见 store 路径），不重复占盘。
- **node_modules 用 hoisted 扁平布局**（`--node-linker=hoisted`，并删除 `.pnpm` 虚拟 store）：全部是真实目录与硬链接文件，没有 junction / 符号链接。
  原因：pnpm 默认的 isolated 布局靠 junction 串依赖，junction 无法随 zip 打包/解压保留，解压后会缺依赖；扁平布局解压即可用。
- **npm cache**：`D:\aTamp\npm-cache`（pnpm 不可用时 `npm install --omit=dev --ignore-scripts --cache D:\aTamp\npm-cache`）。
- `安装依赖.bat` 已固化上述策略：机器上有 pnpm 时优先用 pnpm；没有 pnpm 时退回 npm（`--cache D:\aTamp\npm-cache`）。
  可用环境变量 `RELAY_PNPM_STORE` / `RELAY_NPM_CACHE` 覆盖缓存位置，`RELAY_PNPM` 可指定 pnpm.mjs 路径。
- 为什么用 `--ignore-scripts`：argon2 的 tarball 自带全平台预编译 `.node`，postinstall（node-gyp-build）只在本机需要重编译时才有用；跳过它可避免要求机器上存在 `node` 命令与编译链，安装更快且结果一致。

## 七、打包与精简说明

- 排除：`node_modules/`（仅可运行版内置一份）、`data/`（真实数据）、`backups/`、`.backup-*`、`data-legacy/`、`.env`（含密钥）、`test/*.png` 等测试截图、旧版 `relay-server-*.zip`、日志与数据库文件、内部修复记录 `修复-*.md`、根目录遗留副本 `config.mjs`。
- `pnpm-workspace.yaml` 未进入发布包：当前工作副本里的该文件只是 pnpm 自动生成的构建许可占位（内容为提示文字），保留会让 `pnpm install` 报 `ERR_PNPM_IGNORED_BUILDS`；安装脚本改用 `--ignore-scripts` 后无需该文件。

## 八、构建与验收

```powershell
# 暂存构建（源码版 dist-src/ + 可运行版 dist-run/，输出到 release\）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File D:\DSH\relay-work\release\build-release.ps1

# 终版构建（正式包名，输出到 release\final\，不覆盖暂存）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File D:\DSH\relay-work\release\build-release.ps1 -Final

# 自检（健康检查、首页 title、首次登录、包审计、硬链接证据、zip 中文名与解压后启动）
# 暂存版：
powershell.exe -NoProfile -ExecutionPolicy Bypass -File D:\DSH\relay-work\release\verify-release.ps1
# 终版：
powershell.exe -NoProfile -ExecutionPolicy Bypass -File D:\DSH\relay-work\release\verify-release.ps1 -ReleaseDir D:\DSH\relay-work\release\final
```

构建脚本参数：`-Source`（默认 `D:\DSH\relay-work\app`）、`-OutDir`（默认 `D:\DSH\relay-work\release`）、
`-NodeExe`、`-PnpmEntry`、`-PnpmStore`、`-NpmCache`、`-ExpectedVersion`（默认 2.18.3，不符即失败）、`-SkipInstall`、`-SkipZip`、`-Final`。
构建日志写入输出目录的 `build.log`，每次构建的时间/版本/文件数/大小记录在包内 `BUILD-INFO.txt`。

