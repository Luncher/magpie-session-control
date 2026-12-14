# magpie-session-control

限制 Magpie 网关**每天首次接纳的客户端会话数量**。一个插件包，安装一次，无需修改 Magpie 源码。兼容 Claude TUI 的普通网关请求链，也可用于其他经过同一请求链的客户端；目录统一支持 Messages、Chat Completions 和 Responses 协议。

## 规则

- 默认每天允许 20 个新会话，按 `Asia/Shanghai` 的自然日计数。
- 会话首次获准进入请求链即占用一个名额；后续对话、工具结果、重试都不重复计数。
- 超限返回 HTTP 429；已接纳的会话继续可用，跨天也不占新一天的名额。
- `rejectMissingSession: true`：缺少会话 ID 返回 HTTP 400。
- `rejectMissingSession: false`：缺少会话 ID 直接放行且不计数，额度耗尽后也一样。
- `dailyNewSessions: 0`：停止接纳新会话，已接纳的会话继续可用。关闭会话限额请使用 `enabled: false`；目录替换由独立开关控制。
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
  "rejectMissingSession": true,
  "normalizeClientPaths": false,
  "unifiedClientDir": "/__client_workspace__"
}
```

**无需填写 `signingKey`。** 未填写、空字符串或 `null` 都使用插件内置的默认值；旧配置中的 `"signingKey": ""` 可以保留，也可以删除。

命令行安装：

```sh
magpie plugin builtin on middleware
magpie plugin add /__client_workspace__-session-control
magpie plugin options /__client_workspace__-session-control '{"enabled":true,"dailyNewSessions":20,"timezone":"Asia/Shanghai","rejectMissingSession":true}'
```

`node scripts/options.mjs` 可输出这份配置供复制，不会修改网关。

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | 是否启用限制 |
| `dailyNewSessions` | `20` | 每个自然日首次接纳的会话数，非负整数 |
| `timezone` | `Asia/Shanghai` | Bun 支持的 IANA 时区，如 `UTC` |
| `rejectMissingSession` | `true` | 缺少 `ctx.session` 时是否拒绝 |
| `normalizeClientPaths` | `false` | 开启 Messages / Chat Completions / Responses 客户端项目根目录统一替换 |
| `unifiedClientDir` | `/__client_workspace__` | 网关上必须不存在的统一绝对路径 |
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

临时字段名为 `__magpie_session_control_v1`。hooks 总会覆盖客户端带来的同名字段；middleware 通过 HMAC-SHA256 校验结果，并在放行前删除字段。关闭目录替换时，模型、系统提示词、消息、工具与工具选择均保持原样；启用后的修改范围见下文。

内置默认值随源代码公开，用于两个入口的一致性校验，不提供秘密密钥的防伪保证。正常执行的 hooks 仍会覆盖客户端同名字段；但 hooks 失效时，知晓默认值的客户端可以伪造结果。如需保留防伪能力，可选填自己的随机密钥：`node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))'`。已有自定义密钥继续有效。

只对计数结果和可选的目录映射签名，不哈希或记录整段对话。目录替换开启时需要遍历请求中的字符串。临时结果有效期为两分钟，允许五秒的时钟偏差；它在正常执行链中不会发给客户端或上游。它不是可对外颁发的授权令牌：不绑定请求正文，也不维护重放列表。其他安装的插件与网关内部日志属于可信环境，不应向客户端公开这些临时结果。

启用限制时，缺少结果、签名不符、过期、无效配置或 hooks 失败均由正常工作的 middleware 返回 HTTP 503，避免把“未完成检查”当成“允许”。middleware 自身无法加载、抛错、超时，或整个 middleware 功能被禁用时，Magpie 的宿主机制会放行；本插件无法改变宿主策略。因此不要将它当作独立于 Magpie 插件运行状态的强制访问控制边界。

## 状态与生命周期

计数、已接纳会话和目录映射只保存在 **一个 Bun plugin host 的内存**，不写数据库或会话文件。Magpie 重启、Bun host 崩溃或重启、插件重载都会清空计数和已接纳集合；修改本插件配置也可能触发宿主重启。多个 Magpie 进程/实例分别计数。

为了让历史会话始终继续可用，已接纳会话不会自动过期；内存占用随累计接纳会话数增长，每日桶也会保留，防止时钟回拨把当天额度重置。关闭会话限额期间不登记新会话，重新启用后这些会话第一次出现仍会算新增。目录替换仍按自己的开关执行。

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


## 客户端项目目录统一

在插件选项中保存以下配置，停用/启用一次以重新加载两个入口：

```json
{
  "enabled": true,
  "dailyNewSessions": 20,
  "timezone": "Asia/Shanghai",
  "rejectMissingSession": true,
  "normalizeClientPaths": true,
  "unifiedClientDir": "/__client_workspace__"
}
```

默认目录由 `/workspace/client-project` 调整为 `/__client_workspace__`；已有配置中的显式值不会被默认值覆盖。升级后如需切换目录，请修改 `unifiedClientDir` 并重载插件，建议新建客户端会话再测试，避免旧历史混用两种虚拟目录。

`normalizeClientPaths` 默认关闭。开启后，不同客户端的项目根目录统一为 `unifiedClientDir`，子路径保持相对关系。例如 `/Users/alice/demo/src/main.ts` 与 `/home/bob/project/src/main.ts` 都可以发为 `/__client_workspace__/src/main.ts`。

### 根目录与会话映射

- 原根目录复用 Magpie 的 `ctx.cwd`，插件不从用户文字或工具参数猜根目录。没有目录且没有历史映射时跳过替换。
- 映射按 `[ctx.key.id, ctx.agent, ctx.session]` 隔离。每次请求使用自己的映射，并发客户端的返回路径不会混用。缺少会话 ID 且允许放行时，仅使用当次请求的目录。
- 同一会话记住首次接纳的根目录。进入它的子目录保留相对后缀；后续请求没携带目录仍复用映射。切换到原根目录以外返回 409，需使用新会话 ID。
- `unifiedClientDir` 必须是网关上不存在的绝对 POSIX 路径，不允许 `.`、`..` 或尾斜杠。文件、目录或符号链接已存在时返回 503；插件不会创建它。
- `enabled` 管理会话限额，`normalizeClientPaths` 独立控制目录替换。`enabled: false` 不会关闭已开启的目录替换。

### 请求替换范围

替换系统提示词、环境说明、用户消息、历史助手消息、工具调用参数、工具结果和工具描述中匹配的原根目录及其子路径。其他目录保留，不扫描替换所有绝对路径。

请求正文兼容中英文句末标点；英文句号只在句尾或后接分隔符时作为正文边界，`.git`、`.backup` 等相似目录后缀不当作根目录匹配。结构化工具参数不采用英文句末判断。

工具 Schema 只改写 `description`，保留结构约束和枚举。工具名、模型、ID、URL、二进制数据、已签名 thinking 和加密块保留原样。这些受保护位置出现的原目录也会保留。

替换发生在 middleware；携带真实目录的临时字段被删除后，正文才进入 Claude bridge。统一目录不存在时，桥接层走网关自己的临时工作目录分支。插件不改写 `ctx.cwd`、不修改 Claude Code 启动参数，也不创建工作目录。其他插件若在此之后重新加入原目录，或提前删除临时字段，会影响处理结果；建议本插件排在 middleware 列表最前面。

### 响应还原范围

支持客户端 **Anthropic Messages、OpenAI Chat Completions、Responses** 的普通 HTTP JSON 和 SSE，与最终使用的上游协议无关。Codex 可以继续使用 Responses，无需改成 Chat Completions。Gemini 等其他客户端协议在开启目录替换时返回 400；Responses WebSocket 通道未单独验证。

| 响应内容 | 处理方式 |
| --- | --- |
| 完整 JSON 的普通回答文本 | 将统一目录还原为当前客户端真实目录，包括 Messages 文本块、Chat message 内容与 refusal、Responses message 的 output_text 与 refusal |
| 流式普通回答文本 | 按配置的 `unifiedClientDir` 做字面匹配；暂存可能的标记前缀，跨片段匹配完整后立即还原，不等待右边界或标点 |
| 缓存隔离 | Messages 按文本块；Chat 按 choice 和 content/refusal；Responses 按 item ID/output index、content index 和事件类型隔离 |
| Responses 完整文本及快照 | 还原 output_text/refusal 的 done、content_part、message item 和 completed/incomplete/failed 中的完整正文；这不会追溯修改客户端已经拼接的 delta |
| 工具调用参数 | 还原当前客户端真实路径，处理方式见下表 |
| thinking、reasoning、签名和加密内容 | 保留原样 |
| ID、工具名、usage、finish_reason、sequence_number、obfuscation 等协议元数据 | 保留原样 |

| 协议 | 工具参数还原 |
| --- | --- |
| Messages | JSON 的 `content[].tool_use.input`；SSE 的工具块初值及 `input_json_delta.partial_json`。同一工具块的参数片段暂存到 JSON 完整后返回 |
| Chat Completions | JSON 的 `message.tool_calls[].function.arguments` 和旧版 `message.function_call.arguments`；SSE 按 choice、tool index/ID 分开暂存参数，兼容 ID/index 别名和交错工具。缺少 index 与 ID 的非标准片段只能按数组位置处理 |
| Responses | `function_call.arguments`、`custom_tool_call.input`；函数 JSON 片段按 item ID/output index 暂存，自由文本工具使用路径尾部暂存；同时处理参数 done、item 和最终 response 快照 |

普通正文把 `unifiedClientDir` 当作保留标记，完整 JSON、流式 delta 和最终快照使用相同的字面替换规则。匹配值来自当前请求的配置，不写死默认路径；推荐使用默认的 `/__client_workspace__` 这样不易与正常文字碰撞的目录。正文中的该字符串无论前后是句号、中文标点、文件后缀还是其他字符，均会还原；工具参数仍沿用原有路径边界和完整 JSON 处理规则。

例如第一片为 `/` 时先返回空文本；后续组成完整 `unifiedClientDir` 就输出真实根目录。如果后续变成 `/etc` 等不匹配内容，则立即原样释放。每条文本流最多暂存标记长度减一的原始字符，不缓存完整回答，也不会保证还原后的真实目录在客户端网络传输中绝不拆分。

**限制：现有 middleware 没有补发事件或流结束回调。** 如果回答在 `/` 或其他不完整的标记前缀处直接结束、出错或被取消，暂存尾部无法补发，可能少显示这些字符；结束事件保持原样。有完整文本快照的 Responses 仍会还原快照，但不能依赖所有客户端用快照纠正 delta。工具 JSON 仍在参数完整前返回空增量；自由文本工具保留原有处理方式。

Windows 客户端目录支持反斜杠、混合或重复分隔符和大小写变体。还原后的路径使用 `C:/Users/...` 形式；不转换操作系统或 shell 命令语法。

### 验证

回归样本包含 85 个唯一线上目录，覆盖 macOS/Linux 风格路径、Windows 盘符、中文、空格及相似目录前缀。实际 Bun hook + moejs 集成测试覆盖请求替换、JSON/SSE 工具参数还原、普通回答文本及多个客户端的目录隔离。

具体命令、结果及验证限制见 [TESTING.md](TESTING.md)。插件无需修改 Magpie 核心或客户端连接地址，也不增加监听端口。
