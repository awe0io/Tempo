# Tempo同步协议 v1

## 扫码配对扩展

同步仍沿用现有 Bearer 密钥，新设备可通过服务器生成的一次性二维码完成凭据交换。

- `POST /v1/pairing/create`：需要现有管理员 Bearer 密钥，仅接受无代理转发头的本机回环连接；由服务器 CLI 调用，不向应用提供生成入口。
- 创建结果为随机 256-bit `code` 与 `expiresAt`。5 分钟有效，内存中只保存一份活动邀请的 SHA-256 摘要；新邀请撤销旧邀请，重启也使邀请失效。
- `POST /v1/pairing/redeem`：请求体仅含 `code`；无需预先持有同步密钥。匹配、消费在同一互斥锁内完成，并发请求只有一次可成功。
- 成功兑换为这台设备发放自己的凭据，返回 `token` 和 `deviceId`（见[设备凭据](#设备凭据)），响应禁止缓存。无效、过期、重复使用均返回 `401`，错误不回显输入。客户端通过 HTTPS 交换，拒绝重定向并在验证后才保存到 Keychain。
- 二维码内容为 JSON，字段仅包含 `type: tempo-sync-pair`、`v: 1`、HTTPS 根地址 `server` 和临时 `code`；不包含长期密钥，不使用查询参数传递凭据。

配对不修改同步数据。邀请失效不等于设备凭据被停用；停用设备见下一节。

操作说明见 [扫码配对](PAIRING.md)。

## 设备凭据

每台设备有自己的同步凭据，可以单独停用。

- **凭据**：`HMAC-SHA256(SYNC_TOKEN, "tempo-device-v1" | 设备 id | 随机数)` 的十六进制，64 个字符，和原来的同步密钥格式相同，所以已发布的客户端能直接使用。服务端在 `devices.json`（默认放在 `store.json` 同目录，可用 `SYNC_DEVICES_FILE` 指定）里只记设备 id、随机数、名称、创建时间和停用时间，不保存凭据本身。设备名称取自设备同步时上报的 `deviceId`。
- **发放**：扫码配对时，`/v1/pairing/redeem` 为这台设备发一份新凭据，返回 `{"token":"…","deviceId":"…"}`（值都是字符串），不再返回 `SYNC_TOKEN`。
- **从共享密钥迁移**：以前配对的设备持有的是 `SYNC_TOKEN` 本身。用它同步时，`/v1/sync` 返回 `"credential":"shared"`（用自己的凭据时是 `"device"`）。新版客户端随后调用 `POST /v1/devices/register`（用共享密钥鉴权，请求体 `{"name":"设备名"}`），拿到自己的凭据后存进 Keychain，同步状态不变。已经在用设备凭据时调用返回 `409 already_device_credential`。服务端会记下自本次启动以来还在用共享密钥的设备。
- **停用共享密钥**：所有设备都换成自己的凭据后，设置 `SYNC_DISABLE_SHARED_TOKEN=true`。之后 `SYNC_TOKEN` 只能在服务器本机回环上使用（配对、设备管理命令），应用用它会返回 `401 shared_token_disabled`。
- **停用设备**：`GET /v1/devices` 列出设备，`POST /v1/devices/revoke {"id":"…"}` 停用一台。两者都只接受服务器本机回环上的 `SYNC_TOKEN`，由 `tempo-sync devices` 命令调用。停用立即生效，记录一直保留，被停用的凭据之后返回 `401 device_revoked`，其他设备不受影响。
- **备份不会让停用的设备复活**：停用记录在 `devices.json`，同步数据在 `store.json`，两个文件分开。文档的备份只打包 `store.json`，恢复也只替换它，所以恢复数据不会改动任何凭据。整卷快照会把旧的 `devices.json` 一起带回来，这时可以再执行一次停用，也可以轮换 `SYNC_TOKEN`：所有设备凭据都由它派生，而它只在环境变量里、不在任何数据备份里，换掉后所有凭据一起失效，再让设备重新配对即可。


本文描述当前服务端已经实现并由自动化测试覆盖的 HTTP/JSON 协议。示例基址为 `https://todo.darker.one`；自托管时替换为自己的 HTTPS 域名。

返回：[文档首页](index.md) · [系统架构](ARCHITECTURE.md) · [部署说明](DEPLOYMENT.md)

## 约定

- 生产环境只使用 HTTPS。
- `/v1/*` 使用 `Authorization: Bearer <设备凭据>`（迁移期间也接受 `SYNC_TOKEN`），一次性配对码兑换接口除外。
- `SYNC_TOKEN` 必须是 64 个十六进制字符，即 256-bit 随机值。
- JSON 编码为 UTF-8；接口响应包含 `Cache-Control: no-store`。
- 时间使用 UTC RFC 3339，客户端应优先生成带毫秒或更高精度的值。
- 未说明的字段应被旧客户端忽略，以便协议向后兼容。

## 接口一览

| 方法 | 路径 | 鉴权 | 用途 |
| --- | --- | --- | --- |
| `GET` | `/health` | 否 | 检查进程与数据目录可写性 |
| `GET` | `/v1/ping` | 是 | 测试地址和密钥，不读写数据 |
| `POST` | `/v1/sync` | 是 | 合并并返回任务、番茄钟与 RSS 状态 |
| `GET` | `/v1/changes?since=<revision>` | 是 | 等待修订号变化，最长 25 秒 |
| `POST` | `/v1/tasks/purged` | 是 | 查询哪些任务的删除墓碑已被回收（见[墓碑回收](#墓碑回收)） |
| `POST` | `/v1/ai` | 是 | 可选 RSS 摘要、翻译、任务规划、一句话添加任务和今日简报代理 |
| `POST` | `/v1/pairing/create` | 是，且仅本机 | 服务器终端生成一次性邀请 |
| `POST` | `/v1/pairing/redeem` | 临时配对码 | 兑换设备连接凭据，不修改同步数据 |
| `POST` | `/v1/devices/register` | 共享 `SYNC_TOKEN` | 用共享密钥换这台设备自己的凭据 |
| `GET` | `/v1/devices` | `SYNC_TOKEN`，且仅本机 | 列出设备 |
| `POST` | `/v1/devices/revoke` | `SYNC_TOKEN`，且仅本机 | 停用一台设备 |

## 健康检查

```http
GET /health
```

成功：

```json
{"status":"ok"}
```

健康检查不仅确认 HTTP 进程存在，还确认数据目录可写。存储不可用时返回 `503` 和 `{"status":"unavailable"}`。

## 验证连接

```http
GET /v1/ping
Authorization: Bearer <SYNC_TOKEN>
```

成功只返回：

```json
{"status":"ok"}
```

该接口不会读取、修改或返回用户数据，客户端“测试连接”使用它验证配置。

## 双向同步

```http
POST /v1/sync
Authorization: Bearer <SYNC_TOKEN>
Content-Type: application/json
```

请求示例：

```json
{
  "deviceId": "iphone",
  "tasks": [
    {
      "id": "task-1",
      "title": "提交周报",
      "notes": "",
      "status": "open",
      "projectId": null,
      "startAt": "2026-08-28T09:00:00.000Z",
      "deadlineAt": null,
      "completedAt": null,
      "order": 0,
      "createdAt": "2026-08-28T08:00:00.000Z",
      "updatedAt": "2026-08-28T08:30:00.000Z",
      "deletedAt": null
    }
  ],
  "pomodoro": {
    "mode": "focus",
    "status": "running",
    "remainingSeconds": 1500,
    "completedFocusSessions": 2,
    "focusMinutes": 25,
    "shortBreakMinutes": 5,
    "longBreakMinutes": 15,
    "endsAt": "2026-08-28T08:55:00.000Z",
    "updatedAt": "2026-08-28T08:30:00.000Z"
  },
  "rss": {
    "subscriptions": [],
    "folders": [],
    "articleStates": [],
    "updatedAt": "2026-08-28T08:30:00.000Z"
  }
}
```

响应返回服务端合并后的完整状态：

```json
{
  "tasks": [],
  "pomodoro": {
    "mode": "focus",
    "status": "running",
    "remainingSeconds": 1500,
    "completedFocusSessions": 2,
    "focusMinutes": 25,
    "shortBreakMinutes": 5,
    "longBreakMinutes": 15,
    "endsAt": "2026-08-28T08:55:00.000Z",
    "updatedAt": "2026-08-28T08:30:00.000Z"
  },
  "rss": {
    "subscriptions": [],
    "folders": [],
    "articleStates": [],
    "updatedAt": "2026-08-28T08:30:00.000Z"
  },
  "serverTime": "2026-08-28T08:30:01.123Z",
  "revision": 1787905801123,
  "storeId": "3f1c2a9be0d84e7f9a6b5c4d3e2f1a0b"
}
```

`deviceId` 长度为 1–128 个字符，只用于日志识别。服务端解释任务的 `id`、`updatedAt` 与 `deletedAt`，其余字段作为完整 JSON 保存，因此客户端可以在不迁移服务端代码的情况下增加普通任务字段。

客户端可以省略 `pomodoro` 或 `rss`。服务端会保留已有文档，不会因请求缺少字段而清空数据。


## 合并规则

### 任务

1. `id` 是任务的永久身份。
2. 相同 `id` 比较 UTC `updatedAt`，较新的完整任务获胜。
3. 时间相同时保留服务端副本；若活动副本与删除墓碑冲突，墓碑获胜。客户端合并服务端返回的任务时执行同一规则。
4. `deletedAt` 非空表示软删除，并且不得晚于 `updatedAt`。
5. 墓碑在保留期内继续保存并返回，防止离线旧设备恢复已删除任务；过了保留期按[墓碑回收](#墓碑回收)清理。
6. 比服务器当前时间超前超过 5 分钟的 `updatedAt` 会被拒绝（`400 future_updated_at`）。客户端据响应的 HTTP `Date` 头校准时钟偏移，把待上传记录中超前的 `updatedAt` 改为校准后的当前时间再重试。
7. 重复提交相同快照是幂等操作。
8. 客户端每次最多上传 500 条待同步任务，其余在随后的同步中分批发送，避免换服或重新配对时一次请求超过请求体和单次任务数上限。

### 墓碑回收

服务端只保留最近一段时间的完整删除墓碑，避免墓碑一直累积，最后撞上任务总数上限。保留天数由 `SYNC_TOMBSTONE_RETENTION_DAYS` 设置，默认 180 天，`0` 表示永久保留，最少 30 天。机制借鉴 CouchDB 的 purge 和保留窗口，没有照搬。

- **回收**：`updatedAt` 早于“当前时间减保留期”的墓碑，在启动时和每次同步时从任务列表中移除，修订号加一。服务端为每条被移除的墓碑留一条**回收记录**：任务 `id` 的 64 位哈希，加上墓碑精确到纳秒的 `updatedAt`（Unix 秒和纳秒，RFC 3339 允许的年份都能表示，包括 1970 年以前），共 20 字节，打包后存在 `store.json` 的 `purgedTombstones` 字段。回收记录最多保留 50,000 条（约 1.3 MiB）。超出时丢掉最旧的；按每天删 5 条估算，大约 27 年才会达到这个上限。
- **回收后仍按精确 LWW 合并**：上传的任务 `id` 服务端没有、但命中回收记录时，拿上传的 `updatedAt` 和记录里的墓碑时间比较，和墓碑还在时一样。不晚于墓碑时间就忽略（时间相同时墓碑胜出），修订号不变。晚于墓碑时间（删除之后才做的编辑），就作为普通任务写入，并删掉这条回收记录。没命中回收记录的任务一律照常写入。所以：
  - 错过删除的旧设备或长期离线的设备再上传旧副本，已删除的任务不会复活。旧版客户端在修订号倒退后全量重传时也一样。
  - 从没上传过的旧任务不会被误当成已删除，旧版客户端交上来的也会照常保存。
- **查询接口** `POST /v1/tasks/purged`（需要鉴权）：请求 `{"ids":["task-1", …]}`，每次最多 10,000 个 `id`；返回 `{"purged":[{"id":"task-1","updatedAt":"…"}]}`，只列出服务端当前没有、且有回收记录的 `id`。
- **客户端**：每次同步后，找出本地是活动任务、不在服务端完整列表里、也没有待上传改动的任务（这类任务通常没有，有时才多发一次请求），用上面的接口查询：
  - 被回收，且本地副本不晚于墓碑时间：说明已在别的设备删除。把本地副本改成这条墓碑并保留，这样以后服务端恢复备份、需要全量重传时，删除也会一起传上去。
  - 被回收，但本地副本更新：这是删除之后的编辑，按 LWW 胜出，标为待上传。
  - 没被回收：服务端从没有过它，或者把它丢了（恢复了备份），标为待上传。
  - 服务端不支持这个接口（`404`，旧版服务，从不回收）：同样标为待上传。

  标为待上传的任务会在这次同步里立即补传，关闭了自动同步、手动同步一次也会传完。同一条任务每次启动 App 只补传一次：服务端仍不保留时，同步显示失败（“服务器没有保存部分任务”），不会反复重试。

  客户端不需要自己推断哪些任务服务端见过，所以升级时没有猜测的余地：客户端上传了但服务端没保留的（输给了已回收的删除），也会落到上面这一步，由服务端的回答决定。
- **边界**：被回收的删除，旧版客户端收不到（它们不调用查询接口），本地会留着那条任务，别的设备看不到；那台设备升级后会自动删掉它。如果在那台旧设备上又改了这条任务，这次编辑晚于删除，按 LWW 会让任务重新出现，这和墓碑还在时的结果一样。回收记录超出上限、被丢掉的那部分，就不再能挡住旧副本。

### 番茄钟

番茄钟是单例 LWW 文档，同样比较 `updatedAt`。运行状态使用绝对 UTC `endsAt`；暂停或空闲时以 `remainingSeconds` 为权威值。

- `phaseID`：每次开始、恢复或自动进入下一阶段时更新，防止系统实时活动复用上一阶段的倒计时视图。
- `dailyFocusGoal`：1–24 的每日番茄目标，在所有设备之间共享。
- `focusHistory`：已完成或主动结束的专注记录；客户端据此计算当天进度与 GitHub 风格年度热力图。它不跟随文档整体 LWW，而是按记录 `id` 取并集（旧记录 `id` 为空时以 `endedAt` 加 `durationSeconds` 识别），按 `endedAt` 倒序保留最近 730 条。因此离线设备完成的专注，即使其计时状态被更新的文档覆盖，记录也会保留；服务端与客户端执行相同规则，重复提交不会改变修订号。

新增字段保持向后兼容：旧客户端未发送这些字段时，服务端保留现有番茄文档；新客户端读取旧文档时使用默认目标 4，并生成本地阶段标识。

`focusMinutes`、`shortBreakMinutes` 和 `longBreakMinutes` 保存自定义阶段时长。客户端用响应中的 `serverTime` 计算本地时钟偏移，使不同设备显示同一个剩余时间。

### RSS

RSS 是单例文档，保存：

- 订阅地址和来源信息（`subscriptions`）。
- 来源分类（`folders`）。
- 每篇文章的稳定 ID、已读、收藏和阅读进度（`articleStates`）。

三个列表都按条目合并，不做整份覆盖：同一 `id` 比较条目自己的 `updatedAt`（旧订阅没有 `updatedAt` 时用 `createdAt`），较新的获胜；时间相同时保留服务端副本，但删除墓碑（带 `deletedAt`）胜过活动副本。只有一方知道的条目都保留，所以两台设备分别加订阅、读文章不会互相覆盖；删除订阅或分类以墓碑同步。文档的 `updatedAt` 取两者较晚值。`articleStates` 最多保留 5000 条：收藏的全部保留，其余保留最近变更的。服务端与客户端执行相同规则，重复提交不改变修订号。

客户端只为用户动过的文章上传状态（从未打开、收藏或标记过的文章不生成状态，避免用“未读”默认值盖掉别的设备的已读），并且上传本机记得的全部文章状态，包括已不在本机缓存里的文章。没有本地改动时只拉取（`rss` 省略）。主同步观察到新修订号时会通知 RSS 拉取；服务端修订号倒退或 store ID 变化时 RSS 重新上传全部状态。

文章标题、摘要、HTML 和正文不上传同步服务。每台设备自行抓取来源内容，再按稳定文章 ID 应用同步状态。

## 实时变更通知

```http
GET /v1/changes?since=1787905801123&store=3f1c2a9be0d84e7f9a6b5c4d3e2f1a0b
Authorization: Bearer <SYNC_TOKEN>
```

数据变化时立即返回：

```json
{"revision":1787905801124,"changed":true,"storeId":"3f1c2a9be0d84e7f9a6b5c4d3e2f1a0b"}
```

25 秒内没有变化时返回当前修订号与 `changed: false`。`store` 可选，填客户端记录的 store ID；与服务端当前 ID 不同时立即返回当前修订号与 `changed: true`。不带 `store` 且 `since` 大于服务端当前修订号（服务端恢复了旧备份）时，同样等到超时或有变化，再返回较小的当前修订号与 `changed: true`（不立即返回，避免旧客户端反复空转）。该接口不携带用户数据，客户端只在返回的修订号与本地记录不同时调用 `/v1/sync`。客户端长轮询请求的超时必须长于 25 秒，并且不叠加普通请求的内部重试。

前台设备只保持一个休眠请求；每 60 秒一次完整同步用于网络切换和断线恢复。客户端持久化最近修订号，并在失败时使用 1、2、4、8、16 秒封顶的带抖动退避。反向代理的读取超时应大于 25 秒，并且不得缓存此接口。

`revision` 是持久化的单调修订标识，不是业务时间戳，只在同一个 `storeId` 内可比较。正常重启不会让修订号倒退。

`storeId` 是 32 位十六进制随机值，标识数据文件的一段连续历史，保存在 `store.json` 里。服务端每次写数据文件时，在同目录的 `.store.json.head` 里记下这次写入的 store ID、修订号和文件的 SHA-256。启动时数据文件与它对不上（恢复了备份、手工改过文件，或者没有这个文件），就换一个新的 store ID，修订号沿用文件里的值，并写日志。按[部署说明](DEPLOYMENT.md#恢复)只恢复 `store.json` 时，旧的 head 留在原处，对不上，所以一定会换 ID；整卷快照会把 head 一起恢复，所以恢复流程最后要显式执行 `tempo-sync rotate-store-id`。

客户端持久化最近的修订号和 store ID。完整同步返回的 store ID 与记录不同，或（服务端不返回 store ID 时）修订号小于记录，就说明服务端丢了数据：客户端采用新的修订号和 ID，把本地全部任务和番茄钟标为待上传，并让 RSS 重新上传全部状态，补回服务端丢失的数据。第一次见到 store ID 时只记录，不重传。更换服务器时清空记录的修订号和 store ID。旧版客户端只比较修订号：恢复后服务端报告备份里的（较小的）修订号，旧客户端在服务端又写入到超过它的记录之前同步，就能发现。

## AI 代理

只有服务器配置了 `AI_API_KEY` 时该接口可用：

```http
POST /v1/ai
Authorization: Bearer <SYNC_TOKEN>
Content-Type: application/json
```

### RSS 摘要

```json
{
  "mode": "rss_summary",
  "title": "文章标题",
  "content": "文章正文",
  "prompt": "可选的自定义摘要要求"
}
```

`prompt` 为空时使用内置默认要求：一句话结论、3 个关键点和一个可执行行动，总计不超过 260 个汉字。

### RSS 翻译

```json
{
  "mode": "rss_translation",
  "content": "[\"First paragraph\",\"Second paragraph\"]"
}
```

`content` 是一个 JSON 字符串数组的序列化文本，最多 40 段。响应保持段落数量与顺序，供客户端覆盖原文节点而不是打开第二个翻译页面。

### 任务规划

```json
{
  "mode": "task_plan",
  "goal": "今天完成报告并留出复习时间",
  "tasks": [
    {"title": "写报告", "scheduledAt": "2026-08-28T09:00:00Z"}
  ]
}
```

最多提交 200 个任务。模型被要求返回不超过 6 个、未来 0–14 天内的简洁建议。

### 一句话添加任务

```json
{
  "mode": "task_parse",
  "content": "明天下午三点和老王开会，挺急的",
  "today": "2026-12-07 星期一"
}
```

`content` 最多 500 字。`today` 是设备本地日期，用来理解「明天」「下周一」；为空时用服务器日期。模型返回 JSON 文本：`{"title":"15:00 和老王开会","dayOffset":1,"priority":"high","notes":""}`，`dayOffset` 和 `priority` 可为 `null`。

### 今日简报

```json
{
  "mode": "daily_brief",
  "today": "2026-12-07 星期一",
  "tasks": [
    {"title": "交房租", "status": "overdue"},
    {"title": "写周报", "status": "open"}
  ]
}
```

`status` 为 `open`、`overdue` 或 `completed`，最多 200 个任务。模型返回两句、不超过 90 个汉字的纯文本简报。

AI 成功响应统一为：

```json
{"text":"模型返回文本"}
```

未配置 AI 返回 `503 ai_not_configured`；上游模型不可用返回 `502 ai_request_failed`。AI 请求正文上限为 80 KiB，不影响普通同步接口。

## 限制

| 项目 | 默认限制 |
| --- | --- |
| 同步请求体 | 2 MiB，可用 `SYNC_MAX_BODY_BYTES` 调整 |
| 单次任务数 | 10,000 |
| 服务端任务总数 | 20,000，包含保留期内的墓碑 |
| 任务 JSON 总量 | 8 MiB |
| 磁盘状态文件 | 10 MiB |
| `deviceId` | 1–128 个字符 |
| 未来时钟偏差 | 最多 5 分钟 |
| 变更等待 | 最长 25 秒 |

当前服务面向一个人的私有部署：一份 `SYNC_TOKEN` 对应一个 `store.json`，不提供多账户或租户隔离。不要把同一实例作为面向陌生用户的共享同步服务；多人需要分别部署独立实例、密钥和数据卷。

当前服务只支持单实例写入；多个进程不得共享同一个 `store.json`。

## 错误格式

```json
{
  "error": {
    "code": "invalid_task",
    "message": "..."
  }
}
```

| HTTP 状态 | 常见原因 |
| --- | --- |
| `400` | 非法 JSON、时间、任务、修订号或 AI 参数 |
| `401` | Bearer 凭据缺失或错误；`device_revoked` 表示设备已被停用，`shared_token_disabled` 表示共享密钥已停用 |
| `403` | 浏览器 Origin 不在允许列表 |
| `405` | HTTP 方法不受支持 |
| `413` | 请求体超过限制 |
| `500` | 存储写入失败 |
| `502` | AI 上游失败 |
| `503` | 数据目录不可用或 AI 未配置 |
| `507` | 服务端任务数量或数据容量超限 |

## 协议演进

磁盘格式具有显式版本号。v1 客户端必须忽略不认识的普通任务字段；服务端保留完整任务 JSON。未来若引入增量 operation log、端到端加密或多用户认证，将使用明确的新版本或迁移流程，不会静默改变本文的 v1 语义。
