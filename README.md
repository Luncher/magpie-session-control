# magpie-session-control

限制 Magpie 网关**每天首次接纳的客户端会话数量**。一个插件包，安装一次，无需修改 Magpie 源码。兼容 Claude TUI 的普通网关请求链，也可用于其他经过同一请求链的客户端。

## 规则

- 默认每天允许 20 个新会话，按 `Asia/Shanghai` 的自然日计数。
- 会话首次获准进入请求链即占用一个名额；后续对话、工具结果、重试都不重复计数。
- 超限返回 HTTP 429；已接纳的会话继续可用，跨天也不占新一天的名额。
- `rejectMissingSession: true`：缺少会话 ID 返回 HTTP 400。
- `rejectMissingSession: false`：缺少会话 ID 直接放行且不计数，额度耗尽后也一样。
- `dailyNewSessions: 0`：停止接纳新会话，已接纳的会话继续可用。关闭整个限制请使用 `enabled: false`。
- 上游报错、请求取消或后面的插件拒绝请求不退回名额；相同会话重试仍然可以使用原名额。

## 会话身份

直接使用 Magpie request hook 提供的 `ctx.session` 字符串，不重新解析请求头，不从提示词、消息或 `metadata` 猜测，不生成兜底会话 ID。

计数键为 `JSON.stringify([ctx.key?.id ?? "", ctx.agent ?? "", ctx.session])`。同一网关密钥、同一客户端类型、同一会话 ID 视作一个会话；换网关密钥或客户端类型会产生新的计数键。`ctx.key.id` 是 Magpie 识别的密钥编号，不是密钥内容。密钥与客户端类型只是隔离命名空间，不是用户身份鉴定。

**额度是整个插件共享的每日总额度**，不是每个网关密钥各有一份。客户端应持续发送稳定的、Magpie 能识别的会话 ID，例如 `X-Magpie-Session` 或其原生会话头。Magpie 未识别到时 `ctx.session` 为空；即使 body 中出现 `metadata.user_id`，本插件也不会自行补认。

## 安装与配置

需要支持 `magpie.hooks`、`ctx.session`、`ctx.key` 和 `ctx.reject` 的 Magpie。已通过本机 Magpie 源码提交 `db54f0bc746214ba5fb9be1cdd5a1527d80c4819` 的实际 Bun host 与 moejs middleware 联动验证。

在 Magpie 的“插件 → 已安装”中展开本插件的选项，直接粘贴并保存：

```json
{
  "enabled": true,
  "dailyNewSessions": 20,
  "timezone": "Asia/Shanghai",
  "rejectMissingSession": true
}
```

**无需填写 `signingKey`。** 从 0.1.1 起，未填写、空字符串或 `null` 都使用插件内置的默认值；旧配置中的 `"signingKey": ""` 可以保留，也可以删除。

命令行安装：

```sh
magpie plugin builtin on middleware
magpie plugin add /Users/chen.lin/work/magpie-session-control
magpie plugin options /Users/chen.lin/work/magpie-session-control '{"enabled":true,"dailyNewSessions":20,"timezone":"Asia/Shanghai","rejectMissingSession":true}'
```

`node scripts/options.mjs` 可输出这份配置供复制，不会修改网关。

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | 是否启用限制 |
| `dailyNewSessions` | `20` | 每个自然日首次接纳的会话数，非负整数 |
| `timezone` | `Asia/Shanghai` | Bun 支持的 IANA 时区，如 `UTC` |
| `rejectMissingSession` | `true` | 缺少 `ctx.session` 时是否拒绝 |
| `signingKey` | 内置默认值 | 可选；自定义时须为 64 个十六进制字符。省略、空字符串或 `null` 均使用默认值 |

Magpie 必须启用内置的 **middleware** 功能，否则不会执行拒绝入口。该内置功能是 Magpie 的请求处理组件，本项目仍然只安装一个扩展插件。建议把本插件排在插件列表最前面，以尽早去掉临时字段，避免其他 middleware 提前结束请求链。

## 为什么同一插件有两个入口

```text
客户端请求
  → Bun hooks：读取 ctx.session，统一计数，生成带签名的临时结果
  → middleware：验证结果，删除临时字段，放行或 ctx.reject
  → Magpie 路由 / Claude Code / 上游
```

当前 hooks 能读会话身份但不能拒绝，middleware 能拒绝但拿不到 `ctx.session`，且 middleware 的运行时池不能承担一致的全局计数。`package.json` 同时声明两个入口，两者共用这一份插件 options。

临时字段名为 `__magpie_session_control_v1`。hooks 总会覆盖客户端带来的同名字段；middleware 通过 HMAC-SHA256 校验结果，并在放行前删除字段。模型、系统提示词、消息、工具与工具选择均保持原样。

内置默认值随源代码公开，用于两个入口的一致性校验，不提供秘密密钥的防伪保证。正常执行的 hooks 仍会覆盖客户端同名字段；但 hooks 失效时，知晓默认值的客户端可以伪造结果。如需保留防伪能力，可选填自己的随机密钥：`node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))'`。已有自定义密钥继续有效。

只对小型计数结果签名，不遍历、哈希或记录整段对话。临时结果有效期为两分钟，允许五秒的时钟偏差；它在正常执行链中不会发给客户端或上游。它不是可对外颁发的授权令牌：不绑定请求正文，也不维护重放列表。其他安装的插件与网关内部日志属于可信环境，不应向客户端公开这些临时结果。

启用限制时，缺少结果、签名不符、过期、无效配置或 hooks 失败均由正常工作的 middleware 返回 HTTP 503，避免把“未完成检查”当成“允许”。middleware 自身无法加载、抛错、超时，或整个 middleware 功能被禁用时，Magpie 的宿主机制会放行；本插件无法改变宿主策略。因此不要将它当作独立于 Magpie 插件运行状态的强制访问控制边界。

## 状态与生命周期

全部状态只保存在 **一个 Bun plugin host 的内存**，不写数据库或会话文件。Magpie 重启、Bun host 崩溃或重启、插件重载都会清空计数和已接纳集合；修改本插件配置也可能触发宿主重启。多个 Magpie 进程/实例分别计数。

为了让历史会话始终继续可用，已接纳会话不会自动过期；内存占用随累计接纳会话数增长，每日桶也会保留，防止时钟回拨把当天额度重置。关闭限制期间不登记新会话，重新启用后这些会话第一次出现仍会算新增。

本插件作用于经过 hooks → middleware 的客户端网关请求，不按最终路由的提供商筛选。Magpie 内部直接发起的请求及绕过该链的特殊通道不在其范围内。它限制显式会话 ID 的新增数；多个真实对话复用同一 ID 时会被看作同一会话。

## 测试

无 npm 运行时依赖，无需 `npm install`：

```sh
npm test
npm run test:bun
npm run test:integration -- /path/to/magpie
```

集成测试需要 Go、Bun 和本地 Magpie 源码。脚本在临时目录生成独立 Go module，调用 Magpie 实际 `plugin.GatewayBegin` 和 `middleware.Begin`，不会改 Magpie 仓库。Go 测试通过 Magpie 的 `testenv` 隔离 HOME、配置、代理与外部程序，并在结束前停止 Bun host；不会安装到你的实际网关，不会请求 Anthropic。

测试覆盖新增/复用、缺少 ID 开关、额度为零、并发、指定时区跨天、时钟回拨、密钥与客户端命名空间、无效配置、临时字段清理、签名校验、hooks 缺失、宿主重新创建。集成测试验证真实 Bun 与 moejs 之间的协议与并发额度，不包含真实 HTTP 网关或 Claude 账号调用。

## 独立仓库

本目录可直接作为独立 Git 仓库使用。`package.json`、入口、共享逻辑、测试、脚本与文档均在本目录内；集成测试通过路径参数引用本地 Magpie，不在项目内硬编码 Magpie 源码位置。发布 npm 包时 `files` 仅包含运行文件、README 和许可证。
