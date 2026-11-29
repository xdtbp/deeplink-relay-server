# 存储占用统计规则（storage-accounting-v1）

服务器上的"聊天数据占用"必须按本规则统计。**所有数字单位为字节（bytes）**，界面展示时用 1024 进制换算（1 MB = 1048576 B）。

## 为什么需要统一口径

同一个 200MB 的导入包，可以算出 13MB、183MB、191MB、650MB 等完全不同的数字——它们都没错，但口径不同：

| 数字 | 口径 | 含义 |
| --- | --- | --- |
| 13.9 MB | 数据库快照 | 只有正文 + 元数据，图片不在库里 |
| 183 MB | `app_files.size` 累加 | **逻辑引用总量**，同一图片被多次引用会重复算 |
| 191 MB | `files/blobs` 物理占用 | **去重后**的附件原件，权威值 |
| 650 MB | `data/` 整个目录 | 含备份副本和导入临时包，重复计数 |

因此必须固定口径，否则每次对话都要重新解释一遍。

## 规则

### 1. 分层，不混算

```
服务器数据
├─ 主数据（live）          ← 真正的数据，迁移/恢复只需要这部分
│   ├─ 聊天数据 chat        = relay.db 内的会话正文 + 元数据 + 同步流水
│   └─ 附件原件 attachments = files/blobs/ 物理文件
├─ 备份副本（backups）      ← 主数据的拷贝，单列，**不并入总数**
│   ├─ backups/*.db
│   └─ backups/blobs/
└─ 临时文件（tmp）          ← 导入中的 zip，正常应为 0
```

**`totalLive = chat + attachments`，不含 backups。**
需要带副本的总量另列 `totalWithBackups`。

### 2. 各项取值方式（唯一权威来源）

| 项 | 取值 | 说明 |
| --- | --- | --- |
| 会话正文 | `SUM(sessions.size) WHERE deleted=0` | `size` 存的是**写入时的原始 JSON 字节数**（历史设计：即使 payload 被 gzip 压缩，`size` 仍记压缩前长度）。这是"逻辑正文量"，不是磁盘上的压缩后字节；数据库真实磁盘占用另见 `databaseBytes`。 |
| 回收站正文 | `SUM(sessions.size) WHERE deleted=1` | 单列，不算入有效数据 |
| 会话元数据 | `COUNT(sessions)` | 行数；元数据本身很小，不单列字节 |
| 同步流水 | `COUNT(changes)` | 客户端增量同步用，超过保留期会清理 |
| 附件逻辑量 | `SUM(app_files.size) WHERE deleted=0` | **仅供参考**：同一原件被多会话引用会重复计数 |
| 附件物理量 | `files/blobs/` 目录 `stat().size` 累加 | **权威值**：内容寻址（文件名即 sha256），同一文件只存一份 |
| 附件文件数 | `files/blobs/` 递归文件计数 | 与 `app_files` 行数不同是正常的（去重 + 回收站） |
| 数据库文件 | `stat(config.dbFile).size` | 含索引、空闲页；`VACUUM` 后会收缩 |
| 备份数据库 | `backups/*.db` 大小累加 | 副本 |
| 备份附件 | `backups/blobs/` 大小累加 | 副本（增量镜像一份，不随备份份数增长） |
| 临时文件 | `files/tmp/` 大小累加 | 导入期间短暂存在，进程被杀会残留 |

### 3. 去重原则

- **附件按物理文件算**，绝不用 `app_files.size` 求和当"附件占用"——那会把同一张图算多次。
- `app_files.size` 保留为 `logicalBytes`，用于说明"原始文件总共多大"，但不能进 `totalLive`。
- 备份是主数据的副本，`totalLive` 不含备份；想看磁盘真实占用再看 `totalWithBackups`。

### 4. 展示规则

界面上必须**同时给出主数据和备份**，且明确标注：

- 「聊天数据」显示 `chat.payloadBytes`（会话正文的逻辑字节量），并在提示里说明"正文按原始 JSON 字节统计，实际落盘经过压缩；图片不计入此列"。数据库真实磁盘占用见 `databaseBytes`。
- 「附件原件」显示 `attachments.physicalBytes`，提示"按 sha256 去重，同一图片只存一份"
- 「备份副本」单独一组，显示 db 备份 + 附件备份
- 「合计（不含备份）」= `totalLive`

### 5. 接口

`GET /api/v1/storage`（需登录，管理员可看全局，普通用户看自己）

返回示例：

```json
{
  "rule": "storage-accounting-v1",
  "units": "bytes",
  "scope": "global",
  "chat": {
    "sessions": 1477,
    "payloadBytes": 36200000,
    "trashSessions": 5,
    "trashBytes": 120000,
    "changes": 2956,
    "databaseBytes": 16777216
  },
  "attachments": {
    "records": 654,
    "logicalBytes": 183300000,
    "physicalFiles": 640,
    "physicalBytes": 191129456
  },
  "backups": {
    "dbFiles": 3,
    "dbBytes": 44000000,
    "blobFiles": 640,
    "blobBytes": 191129456
  },
  "tmp": { "files": 0, "bytes": 0 },
  "totalLive": 227329456,
  "totalWithBackups": 453458912
}
```

## 验证方式

跑 `node test/storage-rule-test.mjs`：上传两张不同图片 + 一条同图重复引用，
断言 `physicalBytes` 只算一次物理文件，而 `logicalBytes` 按引用累加——
以此证明去重口径生效。
