# FRP / 隧道公网访问配置（示例）

## 示例状态

| 项 | 值 |
| --- | --- |
| 公网入口 | `https://relay.example.com` |
| 樱花隧道类型 | TCP，本地 `127.0.0.1:8443`，**自动 HTTPS 必须启用** |
| 中继本机 | HTTP 模式，`127.0.0.1:8443`（**不要开 HTTPS 脚本**） |
| `RELAY_PUBLIC_ORIGIN` | `https://relay.example.com` |
| `RELAY_TRUST_PROXY` | `true`（识别 `X-Forwarded-Proto: https`） |

## 为什么本机不要开 HTTPS 脚本

樱花「自动 HTTPS」在**节点层终止 TLS**，转发到本机的是明文 HTTP。
本机 8443 必须跑 HTTP 才能对接。

如果开本机 HTTPS 脚本（`npm run cert` / `start-https.bat`）：
- 自签证书手机不信任，浏览器会报证书错误
- 双重 TLS 对不上，节点转发明文打到 TLS 端口会直接失败

真要端到端加密，得改成「TCP 隧道（透传）+ 本机公网可信证书」，那是另一套配置，别和自动 HTTPS 混用。

## 排查记录

公网地址最初返回：

```
HTTP/1.1 501 Not Implemented
Server: SakuraFrp
您正试图使用 HTTP 协议访问此隧道……执行机房的内容合规要求
解决方案：启用 HTTPS 后，使用 HTTPS 访问此隧道
```

这是樱花节点在入口拦截明文 HTTP，中继本身正常（`127.0.0.1:8443/healthz` 返回 200）。
**两个必须同时改：**
1. 隧道面板「自动 HTTPS」→ 启用
2. 手机客户端地址 `http://` → `https://`

## CORS 说明

Android WebView 的两个 Origin（`appassets.androidplatform.net`）默认就在白名单，
`Origin: null` 也默认放行，所以一般不需要额外配置。
`.env` 里显式列出是为了明确意图，陌生来源仍会被拒绝（已测）。

## 当前证书状态（重要）

樱花免费域名 `frp.example.com` 的「自动 HTTPS」返回的是**自签证书**：

```
subject=C=CN, CN=SakuraFrp Automatic TLS sn.804961377
issuer =C=CN, CN=SakuraFrp Automatic TLS sn.804961377
```

链路本身已通：`curl -sk https://relay.example.com/healthz` 返回 **200**（`-k` 跳过校验）。
但手机 WebView 会因证书不受信任而拒绝连接。

**解法（无需买域名）**：樱花「子域绑定」提供免费 `nyat.app` 子域 + 可信证书。
官方文档：https://doc.natfrp.com/bestpractice/domain-bind.html

步骤：
1. 管理面板 → **子域绑定** (`https://www.natfrp.com/tunnel/domain`) → 申请一个子域
   （二级部分不能自定义，选 1～3 个单词生成，如 `xxx.yyy.nyat.app`）
2. 隧道的「自动 HTTPS」设为 **自动**（auto），你现在已是这个状态
3. **新建绑定**：域名选刚申请的，绑定隧道选这条 TCP 隧道，创建
4. **重启隧道**，日志出现 `已从服务器为 xxx.nyat.app 加载证书` 即成功
   （首次签发要几分钟，报「证书签发中」就等一会儿）
5. 公网地址变成 `https://xxx.nyat.app:443`，证书受信任
6. 拿到新域名后改本机 `.env`：`RELAY_PUBLIC_ORIGIN` / `RELAY_ALLOWED_ORIGINS`
   换成新域名，重启中继

注意：子域绑定域名已开 HSTS Preloading，**必须走 HTTPS**，别再用 `http://`。
不能用证书不匹配的节点域名（如 `frp.example.com`）替代访问，否则仍报证书错误。

## 浏览器实测结论（2026-11-28 20:57）

用 headless Edge 模拟手机 WebView 严格测试（`net::ERR_CERT_AUTHORITY_INVALID`）：

| 场景 | 结果 |
| --- | --- |
| `--ignore-certificate-errors` 模式下 healthz | **200 通** |
| 严格模式（证书错误不忽略）healthz | **net::ERR_CERT_AUTHORITY_INVALID** |
| 严格模式 CORS 预检 | 同样失败在证书 |
| 严格模式登录接口 | 同样失败在证书 |

**结论：链路、CORS、中继配置全部正常，唯一障碍是樱花免费域名的自签证书不被信任。**
中继侧已无可改项，必须换成受信任证书：
- 绑定自己的域名 → 樱花 ACME 签发 Let's Encrypt（推荐）
- 或手机安装樱花自签 CA（Android 7+ WebView 通常无效，不推荐）

## 验证命令

```bash
# 本机中继
curl http://127.0.0.1:8443/healthz

# 公网入口（隧道在线且自动 HTTPS 开启后应返回 200）
curl https://relay.example.com/healthz

# CORS / HTTPS 判定单测
node --env-file=.env test/frp-cors-test.mjs
```

## 流量提醒

免费账号 5 GB/月、10 Mbps。通过公网同步 200 MB 历史会消耗约 4% 月流量。
日常聊天够用，别在外网做全量导入或备份下载。
