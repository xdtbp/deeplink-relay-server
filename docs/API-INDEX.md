# 中继 API 全量速查表

> 基于 `src/routes.mjs` 实际路由提取，共 **86 个接口**（含方法别名与页面路由）。
> 详细说明见 [API.md](./API.md)；本表只回答「有哪些接口、分别干什么」。

## 鉴权约定

| 方式 | 说明 |
| --- | --- |
| `Authorization: Bearer <token>` | 设备令牌 / API 令牌 |
| `x-relay-token: <token>` | 同上，客户端常用形式 |
| Cookie `dshr` | WebUI 登录会话（写操作需同源校验） |

公开接口无需令牌；其余需令牌。标 **管理员** 的接口仅 `is_admin` 可用。

---

## 1. 公开接口（无需登录）— 8 个

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/`、`/index.html` | 返回 WebUI 单页 HTML（nonce CSP） |
| `GET` | `/healthz` | 存活探测，返回版本与 uptime |
| `GET` | `/readyz` | 就绪探测（数据库/存储可用） |
| `GET` | `/api/v1/relay/info` | 客户端能力探测：版本、开关、限额、能力矩阵 |
| `GET` | `/api/v1/system/update` | 检查新版本（只读发布元数据；`?force=1` 仅管理员） |
| `POST` | `/api/v1/auth/login` | 账号密码登录，签发设备令牌（默认 90 天） |
| `POST` | `/web/login` | WebUI 登录，签发 30 天 HttpOnly 会话 Cookie |
| `GET` | `/oauth/callback`、`/api/v1/dsh/callback` | DSH OAuth 授权回调（登录流程使用） |
| `GET` | `/api/v1/files/content` | 凭签名票据下载附件（免令牌，票据有时效） |

---

## 2. 认证与令牌 — 5 个

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/v1/auth/me` | 查当前用户与令牌信息（id/设备/到期/via） |
| `POST` | `/api/v1/auth/logout` | 吊销当前令牌 |
| `GET` | `/api/v1/auth/tokens` | 列出本人全部令牌（名称/能力/有效期/状态） |
| `POST` | `/api/v1/auth/tokens/purge` | 批量清理已吊销令牌 |
| `DELETE` | `/api/v1/auth/tokens/:id` | 吊销令牌；`?purge=1` 彻底删除（仅限已吊销/过期） |

注：`device=webui` 的会话令牌不可吊销，防止把自己锁在门外。

---

## 3. 会话同步 — 10 个

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/v1/sync/state` | 同步概览：统计、游标、服务时间、分页上限 |
| `GET` | `/api/v1/sync/index` | **索引同步**：全量会话摘要（标题/rev/时间），不含正文，不分页 |
| `GET` | `/api/v1/sync/export` | **批量导出**：分页拉完整 payload + 附件票据，游标续传；支持 NDJSON 流式 |
| `GET` | `/api/v1/export/deepseek.zip` | **导出官方格式**：流式 zip（manifest v3 + 附件原件），可直接导入客户端 |
| `GET` | `/api/v1/sync/changes` | 增量变更流（`since`/`limit`），返回游标与 `hasMore` |
| `POST` | `/api/v1/sync/ack` | 上报客户端已处理到的游标 |
| `GET` | `/api/v1/sync/sessions` | 会话摘要分页列表（`limit`/`offset`） |
| `GET` | `/api/v1/sync/sessions/:id` | 拉单条会话完整内容（点开再拉） |
| `PUT` / `PATCH` | `/api/v1/sync/sessions/:id` | 上传会话；`baseRev` 乐观锁，冲突返回 409 |
| `DELETE` | `/api/v1/sync/sessions/:id` | 推送删除墓碑 |
| `POST` | `/api/v1/sync/batch` | 批量上传会话（单批上限 500，客户端按 400 分片） |

## 4. 搜索 — 1 个

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/v1/search` | 服务端搜标题+正文（`q`/`scope`），多词 AND，正文含思考/联网来源/附件名，返回**全部**命中与片段 |

---

## 5. API 全量转发 — 1 组

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `ALL` | `/api/v1/proxy/*` | 把后面的路径原样拼到上游 Base URL 透传（支持流式、续推、自动抄写） |

兼容直连：客户端若把中继地址当 API 根，`/v1/chat/completions`、`/anthropic/v1/messages` 等已知前缀会自动补全为 `/api/v1/proxy/...`。

---

## 6. 上游配置 — 5 个

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/v1/upstreams` | 列出上游（隐藏密钥） |
| `POST` | `/api/v1/upstreams` | 新增上游 |
| `PATCH` / `PUT` | `/api/v1/upstreams/:id` | 更新上游配置 |
| `DELETE` | `/api/v1/upstreams/:id` | 删除上游 |
| `POST` | `/api/v1/upstreams/:id/test` | 上游连通性测试 |

## 7. DSH 账号托管 — 9 个

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/v1/dsh/accounts` | 列出 DSH 账号 |
| `POST` | `/api/v1/dsh/accounts` | 用 token 导入账号 |
| `POST` | `/api/v1/dsh/login` | 发起 DSH OAuth 登录 |
| `GET` | `/api/v1/dsh/login/:id` | 轮询登录状态 |
| `POST` | `/api/v1/dsh/login/:id/complete` | 完成登录（回调后交换 code） |
| `POST` | `/api/v1/dsh/login/:id/cancel` | 取消登录 |
| `PATCH` / `PUT` | `/api/v1/dsh/accounts/:id` | 改名称/设默认 |
| `DELETE` | `/api/v1/dsh/accounts/:id` | 删除账号 |
| `POST` | `/api/v1/dsh/accounts/:id/refresh` | 刷新访问令牌 |

## 7.5 DeepSeek 官方账号（多账号）— 17 个

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/v1/dsweb/accounts` | 账号列表 + 异步队列 |
| `POST` | `/api/v1/dsweb/accounts` | 新增账号（`token` / `label` / `isDefault`） |
| `PUT` | `/api/v1/dsweb/accounts/:id` | 改备注 / 设为默认 |
| `DELETE` | `/api/v1/dsweb/accounts/:id` | 删除账号 |
| `GET` / `PUT` | `/api/v1/dsweb/accounts/:id/schedule` | 该账号的定时拉取 |
| `GET` / `PUT` | `/api/v1/dsweb/async` | 异步拉取（全局，只影响第一次拉取） |
| `GET` | `/api/v1/dsweb/status` | 当前账号状态、定时、队列 |
| `GET` | `/api/v1/dsweb/sessions` | 代理官方会话列表（`cursor` 翻页） |
| `GET` | `/api/v1/dsweb/library` | 完整列表 + 本地差异标记（本地没有 / 有更新） |
| `POST` | `/api/v1/dsweb/pull` | 拉取全部/选中/可同步，附件一起下载归档 |
| `GET` | `/api/v1/dsweb/attachments` | 附件归档统计（已归档 / 缺失 / 涉及会话） |
| `POST` | `/api/v1/dsweb/backfill` | 补齐缺失附件（只补有官方 id、未归档的部分，可传 `ids`） |
| `GET` | `/api/v1/files/attachments` | 附件页：全部附件 + 按文件名/会话标题搜索 |
| `GET` | `/api/v1/dsweb/pull/:jobId` | 拉取/补齐进度与结果 |
| `POST` | `/api/v1/dsweb/pull/:jobId/cancel` | 取消任务 |
| `GET` | `/api/v1/dsweb/voice/voices` | 官方语音列表（实验性） |
| `POST` | `/api/v1/dsweb/voice/asr` | PCM/WAV 语音识别（实验性） |
| `POST` | `/api/v1/dsweb/login/start` | 打开本机浏览器登录窗口，自动回调读取令牌 |
| `GET` | `/api/v1/dsweb/login/:id` | 轮询登录状态 |
| `POST` | `/api/v1/dsweb/login/:id/cancel` | 取消登录并关闭窗口 |

（`/api/v1/dsweb/token`、`/api/v1/dsweb/schedule` 保留为兼容入口，作用于默认账号。）

## 8. 文件归档 — 5 个

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/api/v1/files/originals` | 上传附件原件 |
| `GET` | `/api/v1/files/originals` | 列出附件（`limit` 默认 100，最大 5000） |
| `POST` | `/api/v1/files/tickets` | 批量签下载票据（一次最多 500 个 id） |
| `GET` | `/api/v1/files/originals/:id/url` | 换取签名下载地址（`type=download`） |
| `DELETE` | `/api/v1/files/originals/:id` | 删除附件 |
| `GET` | `/api/v1/files/content` | 凭票据取文件内容（公开） |

---

## 9. 备份管理（管理员）— 6 个

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/v1/backups` | 列出备份 |
| `POST` | `/api/v1/backups` | 立即备份 |
| `POST` | `/api/v1/backups/prune` | 清理超量旧备份 |
| `GET` | `/api/v1/backups/:name/download` | 下载备份文件 |
| `POST` | `/api/v1/backups/:name/verify` | 校验备份完整性 |
| `DELETE` | `/api/v1/backups/:name` | 删除备份 |

## 10. 用户管理（v2.17.0 起已下线）

> 多用户已移除：只保留初始化时创建的唯一管理员。`/api/v1/users`、`/api/v1/users/:id` 全部不再提供，请求返回 `404 not_found`。
> 管理员自身的改密码/个人资料走 `/api/v1/auth/*` 与 `/api/v1/identity`。

## 11. 统计与诊断 — 3 个

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/v1/storage` | **统一存储占用统计**（storage-accounting-v1）：聊天正文、附件物理去重、备份副本分列 |
| `GET` | `/api/v1/relay/stats` | 调用统计（30 天）+ 最近 1000 条记录 |
| `GET` | `/api/v1/usage/series` | 用量时序图数据（`range`=24h/7d/30d…） |
| `GET` | `/api/v1/relay/diagnose` | 自检：令牌、能力、上游、DSH 状态，排查"接口用不了" |

---

## 12. WebUI 管理接口 — 38 个

### 会话与回收站

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/web/chats` | 会话列表（`trash=1` 取回收站，`limit` 最大 50000） |
| `GET` | `/web/chats/:id` | 会话详情（含完整 payload） |
| `PATCH` | `/web/chats/:id/title` | 重命名会话 |
| `POST` | `/web/chats/:id/pin` | 置顶/取消置顶 |
| `POST` | `/web/chats/:id/trash` | 移入回收站 |
| `POST` | `/web/chats/:id/restore` | 从回收站恢复 |
| `DELETE` | `/web/chats/:id?purge=1` | 彻底删除单条（管理员） |
| `DELETE` | `/web/chats/trash` | 清空回收站（保留墓碑） |
| `POST` | `/web/chats/clear` | 清空全部历史（管理员，需 `confirm=CLEAR ALL`） |

### 设备与令牌

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/web/devices` | 设备列表（接口保留，WebUI 已不再展示） |
| `DELETE` | `/web/devices/:device` | 撤销某设备全部令牌 |
| `POST` | `/web/tokens` | 创建令牌（名称/有效期，无能力限制） |
| `PATCH` | `/web/tokens/:id` | 临时禁用/启用令牌 |
| `DELETE` | `/web/tokens/:id` | 吊销/彻底删除令牌（`?purge=1`） |

### 导入与状态

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/web/state` | 控制台全量状态（统计/列表/能力/备份等） |
| `POST` | `/web/import` | 上传 `deepseek_data-*.zip`，返回 jobId（异步） |
| `GET` | `/web/import/:jobId` | 轮询导入进度 |
| `POST` | `/web/sync/full` | 触发全量同步（管理员） |

### 设置

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` / `POST` | `/web/settings` | 读取 / 修改中继设置（写需管理员） |
| `GET` / `POST` | `/web/capabilities` | 读取 / 修改能力开关（写需管理员） |
| `GET` / `POST` | `/web/retention` | 读取 / 修改回收站保留期（写需管理员） |
| `POST` | `/web/password` | 修改密码（会吊销全部令牌） |
| `POST` | `/web/logout` | WebUI 退出登录 |

### 运维与日志

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/web/backup` | 立即备份并清理旧份（管理员） |
| `POST` | `/web/maintenance` | 数据维护：`optimize`/`checkpoint`/`integrity`/`prune`（管理员） |
| `GET` | `/web/audit` | 审计日志列表（管理员） |
| `GET` | `/web/logs/export` | 导出 CSV：`kind=calls\|audit`，支持 `since`/`until` |

---

## 认证与审计说明

- **能力开关**：`chat`/`speech`/`files`/`search`/`tools`/`sync`，管理员可整体禁用；代理在打上游前拦截。
- **调用额度**：`takeApiBudget` 对同步、代理、用量接口做配额检查。
- **CSRF**：Cookie 会话的写操作校验 `Origin`，Bearer 令牌不受此限。
- **审计**：令牌、会话、设置、备份、维护等操作写入 `audit` 表，可在数据同步页查看或导出。

---

## 13. 客户端接口 v3（App 专用，2.19.0 已实现）

App 不再直接调用上面的 86 个接口，而是调用一套**统一 16+4 个**客户端接口：以 source（local / elay / ds:<账号id>）区分历史体系，用统一 Job 覆盖迁移/导入/导出/拉取/压缩，用 prompt 协议处理覆盖/新建确认。

- 规范：[CLIENT-API-v3.md](./CLIENT-API-v3.md)
- 机器可读清单（客户端 AI 直接消费）：[client-api-v3.json](./client-api-v3.json)
