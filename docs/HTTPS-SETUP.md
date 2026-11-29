# HTTPS 与隧道配置说明

## 一、先厘清：你的链路其实是两段

```
浏览器 ──HTTPS──▶ frp 服务端(relay.example.com:443) ──?──▶ frpc ──HTTP──▶ 中继(127.0.0.1:8443)
        ↑第一段加密              ↑第二段是否加密取决于 frpc 配置        ↑本地回环，不出网卡
```

你的理解**基本正确**：公网那一段确实是 HTTPS，转成 HTTP 只发生在最后一跳。

关键点：
- **第一段**（浏览器 → frp 服务端）：HTTPS，加密。
- **第二段**（frp 服务端 → frpc）：取决于 `transport.useEncryption`。**默认是明文**，虽然走的是 frp 自己的协议。
- **第三段**（frpc → 127.0.0.1:8443）：本地回环，不经过任何网卡，**不存在被窃听的可能**。

所以真正要看的不是「最后一跳是不是 HTTP」，而是**第二段有没有加密**。

## 二、中继为什么会显示「HTTP」

中继判断「本次请求是否安全」只看两个来源：

```js
secure || x-forwarded-proto === 'https'
```

- `secure` = 中继自己有没有配 TLS 证书（你没有，靠隧道，所以是 false）
- `X-Forwarded-Proto` = 上游有没有告诉它「用户其实是走 HTTPS 来的」

**frp 默认不传这个头**，所以中继只知道「有人用 HTTP 连我」，于是：
- 界面显示「HTTP」
- 会话 Cookie **不带 `Secure` 属性**（少一层保护：理论上一旦有明文段，Cookie 可能被截）

注意：`.env` 里配置 `RELAY_PUBLIC_ORIGIN=https://relay.example.com` 后，生成的链接是对的，只是协议识别和 Cookie 属性这两件事没跟上。

## 三、先自证：到底传没传

用浏览器或 curl 访问（需要管理员令牌）：

```
GET https://relay.example.com/api/v1/relay/diagnose
Header: x-relay-token: shr_xxx
```

看返回里的 `protocol` 字段：

```json
"protocol": {
  "secure": false,
  "forwardedProto": null,        // ← null 说明隧道没传
  "host": "relay.example.com:443",
  "publicOrigin": "https://relay.example.com",
  "hint": "未能识别为 HTTPS：若公网确实走 HTTPS，请在隧道/反代上传 X-Forwarded-Proto: https"
}
```

- `forwardedProto: "https"` → 已正确，无需改动
- `forwardedProto: null` → 按下面方案改

## 四、两种改法

### 方案 A：用内置 HTTPS 桥（推荐，无需安装任何软件）

v2.6.9 起中继自带一个桥接监听，专门解决这个问题。

**第 1 步**：在 `.env` 里加一行（默认已给你配好）

```ini
RELAY_HTTPS_BRIDGE_PORT=8444
```

**第 2 步**：重启中继

```bash
start-windows.bat
```

启动日志会多一行：

```
HTTPS 桥已监听 127.0.0.1:8444（把隧道出口指向这里）
```

**第 3 步**：把 frpc 的 `localPort` 从 `8443` 改成 `8444`

```toml
[[proxies]]
name = "relay"
type = "https"              # 或 tcp，按你原来的写法
customDomains = ["你的域名.frp.example.com"]
localPort = 8444            # ← 只改这一行
```

**第 4 步**：重载 frpc，然后访问诊断接口确认

```json
"protocol": {
  "secure": true,
  "forwardedProto": "https",
  "hint": "协议识别正常，Cookie 会带 Secure"
}
```

**原理**：桥监听在 8444，收到请求后补上 `X-Forwarded-Proto: https` 再转给 8443。
因为桥只监听 `127.0.0.1`，局域网其他机器碰不到它，不增加暴露面。

**已验证的行为**（`test/https-bridge-test.mjs`，8 项全过）：
- 直连 8443 仍识别为 HTTP，走桥 8444 识别为 HTTPS
- 隧道传来的真实客户端 IP 被保留（`X-Forwarded-For` 追加而非覆盖）
- WebUI 登录 Cookie 带 `Secure`
- **SSE 不被缓冲**（首字节 < 1.5s，AI 流式输出与实时同步不受影响）
- 请求体与响应体完整透传（大文件导入、批量同步正常）

### 方案 A'：用 Caddy（如果你已经装了）

效果相同，但需要额外进程：

```
:8444 {
    reverse_proxy 127.0.0.1:8443 {
        header_up X-Forwarded-Proto https
    }
}
```

frpc 的 `localPort` 同样改成 8444。

### 方案 B：frpc 用 https2http 插件

仅当 **frpc 自己持有证书**时可用（如果 frp-fan 服务端已终止 TLS，这招用不了）。

```toml
# frpc.toml
serverAddr = "frp.example.com"
serverPort = 7000
auth.token = "你的 frp token"

[[proxies]]
name = "relay"
type = "https"
customDomains = ["你的域名.frp.example.com"]

[proxies.plugin]
type = "https2http"
localAddr = "127.0.0.1:8443"
crtPath = "./cert.pem"
keyPath = "./key.pem"
hostHeaderRewrite = "127.0.0.1"
requestHeaders.set.x-forwarded-proto = "https"
requestHeaders.set.x-forwarded-for = "{{.RemoteAddr}}"
```

### 方案 C：什么都不改，只补隧道加密

如果你能改 frpc，加这一行把第二段也加密：

```toml
[[proxies]]
transport.useEncryption = true
```

这样三段实际全是加密的，Cookie 不带 `Secure` 的风险就极低了。界面仍显示 HTTP，但那只影响观感。

**我的建议：A（内置桥）或 C（加密隧道）二选一。** A 更彻底（协议识别正确、Cookie 带 Secure、日志里的 IP 也是真实客户端），而且不用装任何软件。

## 五、改完之后应该看到什么

| 位置 | 改前 | 改后 |
| --- | --- | --- |
| 设置 → 中继配置 → 协议 | HTTP | HTTPS |
| 下方小字 | 「上游未声明 HTTPS」 | 「已识别为 HTTPS，Cookie 带 Secure」 |
| 登录响应 Set-Cookie | 无 Secure | `...; Secure` |
| 审计日志的 IP | 127.0.0.1 | 真实客户端 IP |

## 六、一个必须提醒的点

如果最终公网确实是 HTTPS，**务必确认 frpc 的 `localPort` 只监听 127.0.0.1**，不要 `0.0.0.0`。你的 `.env` 已经设了 `RELAY_HOST=127.0.0.1`，这一点是对的——中继不会被局域网其他机器直接摸到。
