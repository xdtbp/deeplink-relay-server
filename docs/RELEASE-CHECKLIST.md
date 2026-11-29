# 发布前评估（v2.6.9）

## 一、已确认的安全机制

| 项目 | 实现 | 位置 |
| --- | --- | --- |
| 密码存储 | argon2id，旧 scrypt 登录后自动升级 | `crypto.mjs` / `auth.mjs:145` |
| 时序攻击 | 用户不存在时仍跑一次 `DUMMY_HASH` 校验 | `auth.mjs:113,134` |
| 登录爆破 | IP 限流 + 用户名限流（5 次/窗口）+ 429 | `auth.mjs:120-142` |
| CSRF | Cookie 会话的写操作校验 Origin/Referer | `auth.mjs:83` |
| XSS | CSP nonce，禁 inline script；渲染全部走 DOM API | `http.mjs:188` |
| 令牌存储 | 只存 `sha256(token)`，明文仅下发一次 | `store.mjs` tokens 表 |
| API Key | AES 加密存 `api_key_enc` | `crypto.mjs` |
| 路径穿越 | 静态资源与文件下载均做 resolve 前缀校验 | `routes.mjs` `/vendor/*` |
| 审计 | 登录、令牌、设置、备份、上游变更全记录 | `audit` 表 |

**结论：基础安全模型是合格的**，没有明显漏洞级问题。

## 二、真实风险（按严重度）

### 1. HTTP 明文暴露 —— 最高风险

当前 WebUI 显示「协议 HTTP」。如果通过 `relay.example.com:443` 这类公网隧道访问：

- 登录密码明文过公网
- 会话 Cookie 明文过公网（可被中间人劫持）
- 所有聊天内容明文过公网

**必须做**：在隧道出口加 TLS，或用 frp 的 `https` 类型 + 证书。Caddy 三行配置即可：

```
relay.example.com {
    reverse_proxy 127.0.0.1:8443
}
```

### 2. 崩溃后不会自动重启 —— 长期运行头号问题

`server.mjs:364` 捕获 `uncaughtException` 后直接 `shutdown()` 退出进程。设计上是对的（避免带病运行），但**没有守护进程就会一直停着**。

**必须做**：用 systemd / pm2 / nssm(Windows) 守护。

```ini
# Linux systemd
[Service]
Restart=always
RestartSec=3
```

Windows 可用 `nssm install relay "C:\...\node.exe" "src\server.mjs"`。

### 3. 备份与数据同盘

`data/backups/` 默认在数据目录下。磁盘损坏时，**数据和备份一起丢**。

**建议**：`RELAY_BACKUP_DIR` 指向另一块盘，或定期把 zip 同步到对象存储/另一台机器。

### 4. 无 MFA

一旦密码泄露即全盘失守。公网场景建议至少：
- 强密码（16 位以上随机）
- 定期轮换
- 只在内网/VPN 暴露管理界面

### 5. 单进程 SQLite 的并发上限

`busy_timeout = 5000` 能吸收短时锁竞争，但**多设备同时大量写入**时仍可能 `SQLITE_BUSY`。个人/小团队使用没问题（当前 1516 会话、641 附件实测流畅），几十人以上并发需要换 PostgreSQL。

## 三、长运行机制（这块做得不错）

| 机制 | 配置 |
| --- | --- |
| 维护定时（清理+备份） | 每 10 分钟，`unref()` 不阻塞退出 |
| WAL checkpoint | 每 30 分钟 |
| WAL 上限 | `journal_size_limit = 64MB` |
| 自动备份保留 | `RELAY_BACKUP_KEEP`（默认 7 份）|
| 导入临时包 | 10 分钟 TTL + 启动即清 |
| SSE 心跳 | 25 秒 |
| 附件 | sha256 内容寻址，天然去重 |
| 内存 | 72MB（1516 会话 / 641 附件），无全量常驻 |

**实测数据**：当前 `data/relay.db` 15MB，附件 191MB / 641 个，饼图显示总计 416MB（含备份）。按每天几十条会话估算，一年增长约 200–400MB，SQLite 完全扛得住。

## 四、发布前 Checklist

- [ ] **HTTPS**：Caddy/Nginx 终止 TLS，别裸 HTTP 上公网
- [ ] **守护进程**：systemd / pm2 / nssm，`Restart=always`
- [ ] **强密码**：管理员密码 ≥ 16 位随机
- [ ] **异地备份**：`RELAY_BACKUP_DIR` 指向另一块盘
- [ ] **磁盘监控**：剩余空间 < 10% 时告警
- [ ] **frp 认证**：隧道本身要开 token，别只靠端口隐蔽
- [ ] 首次部署后立刻在「数据维护」跑一次完整性检查

## 五、本次已完成的清理

- 删除全部旧品牌字样（代码、文档、页面标题、启动横幅）
- 启动横幅改为「中继服务器已启用」
- 设置页删除「对外地址 / DSH 回调」（暴露 frp 隧道地址，无实际用途）
- 设置页删除「能力开关」（6 个开关对个人使用无意义，且与令牌 capabilities 重复）
- 设置页删除「日志导出」卡片（数据同步→审计日志页已有同样按钮）
- 「更多设置」删除中继名称项（与「中继配置→显示名称」重复）
- 数据存储页导入区精简为单个「选择归档导入」按钮
- 修复「清空全部历史」按钮：改为弹窗输入 CLEAR ALL，不再依赖页面输入框
- 数据库显示名从 `dafeiyu` 迁移为 `中继服务器`
