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

直接使用 Magpie request hook 提供的 `ctx.session` 字符串。会话 ID 的提取由 Magpie 负责，插件不重复解析请求头或请求体，也不生成兜底会话 ID。

计数键为 `JSON.stringify([ctx.key?.id ?? "", ctx.agent ?? "", ctx.session])`。同一网关密钥、同一客户端类型、同一会话 ID 视作一个会话；换网关密钥或客户端类型会产生新的计数键。`ctx.key.id` 是 Magpie 识别的密钥编号，不是密钥内容。密钥与客户端类型只是隔离命名空间，不是用户身份鉴定。

**额度是整个插件共享的每日总额度**，不是每个网关密钥各有一份。客户端应持续发送稳定的、Magpie 能识别的会话 ID，例如 `X-Magpie-Session` 或其原生会话头。

Magpie 已识别的会话 ID（包括从请求头或请求体识别的 ID）都会通过 `ctx.session` 提供给插件。

`rejectMissingSession` 只检查最终的 `ctx.session` 是否为非空字符串：缺失时，`true` 返回 HTTP 400；`false` 放行且不计数。有有效 `ctx.session` 时，正常执行会话复用和每日新增额度检查。

## 安装与配置

需要支持 request hooks 和 JS 网关 middleware 的 Magpie。

在 Magpie 的“插件 → 已安装”中展开本插件的选项，直接粘贴并保存：

```json
{
  "enabled": true,
  "dailyNewSessions": 20,
  "timezone": "Asia/Shanghai",
  "rejectMissingSession": true,
  "normalizeClientPaths": true,
  "stripClientTimezone": true,
  "stripClientEnvironmentDetails": true,
  "unifiedClientDir": "/__client_workspace__",
  "unifiedMemoryDir": "/__client_memory__",
  "unifiedHomeDir": "/__client_home__"
}
```

下面五个布尔开关在未配置时均默认 `true`；已有显式 `false` 仍保持关闭。

**无需填写 `signingKey`。** 未填写、空字符串或 `null` 都使用插件内置的默认值；旧配置中的 `"signingKey": ""` 可以保留，也可以删除。

命令行安装：

```sh
cd /path/to/magpie-session-control
magpie plugin builtin on middleware
magpie plugin add .
magpie plugin options magpie-session-control '{"enabled":true,"dailyNewSessions":20,"timezone":"Asia/Shanghai","rejectMissingSession":true}'
```

`node scripts/options.mjs` 可输出这份配置供复制，不会修改网关。

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | 会话限额开关：控制每日新增计数、超限拒绝和缺少会话 ID 的检查；不控制目录与环境信息处理 |
| `dailyNewSessions` | `20` | 每个自然日首次接纳的会话数，非负整数 |
| `timezone` | `Asia/Shanghai` | 每日额度按哪个时区划分自然日；使用 Bun 支持的 IANA 时区，如 `UTC`，不改写客户端时区 |
| `rejectMissingSession` | `true` | 仅在 `enabled: true` 时生效：缺少有效 `ctx.session` 则拒绝；设为 `false` 时放行且不计数 |
| `normalizeClientPaths` | `true` | 统一项目、记忆、HOME 三类目录，并在响应中还原对应路径；支持 Messages / Chat Completions / Responses |
| `stripClientTimezone` | `true` | 删除匹配规则的客户端时区、日期和当前时间声明；具体范围见下文 |
| `stripClientEnvironmentDetails` | `true` | 删除环境说明中的精确 OS 版本和用户名 |
| `unifiedClientDir` | `/__client_workspace__` | 开启目录统一后，由 `ctx.cwd` 确定的客户端项目根目录使用此路径；网关上必须不存在 |
| `unifiedMemoryDir` | `/__client_memory__` | 开启目录统一后，明确声明的客户端记忆目录使用此路径 |
| `unifiedHomeDir` | `/__client_home__` | 从记忆声明提取的客户端主目录使用此路径 |
| `signingKey` | 内置默认值 | 可选；自定义时须为 64 个十六进制字符。省略、空字符串或 `null` 均使用默认值 |

### 开关分别控制什么

- **`enabled`：会话限额。** `true` 时检查会话 ID、对首次接纳的会话计数，超限拒绝；`false` 时关闭这些检查。它不是整个插件的总开关，其他功能仍按各自开关执行。
- **`rejectMissingSession`：缺少会话 ID 时的策略。** 只在会话限额开启时生效。`true` 返回 HTTP 400；`false` 放行且不计数，即使当天额度已用完也会放行。若目录统一开启，没有会话 ID 的请求仍可使用当次识别的路径，但不保存会话映射。
- **`normalizeClientPaths`：三类目录替换及响应还原。** `true` 时将项目目录替换为 `unifiedClientDir`、明确声明的记忆目录替换为 `unifiedMemoryDir`、从记忆声明提取的 HOME 替换为 `unifiedHomeDir`；响应正文和工具参数中的对应路径还原给客户端。`false` 时关闭这三类目录的替换、还原及映射检查。三类目录共用这个开关，没有各自的独立开关；缺少某类目录来源且没有历史映射时，仅跳过该类。
- **`stripClientTimezone`：请求中的环境时间清理。** `true` 时删除下文列出的时区、日期和当前时间声明；`false` 时保留。不影响额度配置 `timezone`，也不修改服务器时区或响应。
- **`stripClientEnvironmentDetails`：请求中的环境详情清理。** `true` 时删除匹配环境段里的精确 `OS Version` 和 `User name` 行；`false` 时保留。保留 `Platform`、`Shell` 等其他环境说明，响应不处理。

常见组合：只使用目录统一及环境清理，设 `enabled: false`，其余三个功能开关保持 `true`；只使用会话限额，将 `normalizeClientPaths`、`stripClientTimezone`、`stripClientEnvironmentDetails` 都设为 `false`。关闭全部功能时将 `enabled` 和这三个功能开关都设为 `false`，或直接停用插件。

`dailyNewSessions`、`timezone`、三个 `unified…Dir` 和 `signingKey` 是参数，不是开关。三个统一目录参数仅用于目录统一功能；配置校验始终执行，关闭相关功能时也应保留合法值。

保存配置后，停用再启用插件以重新加载。修改三个统一目录值后，请新建客户端会话，避免旧历史混用不同的虚拟路径。

### `stripClientEnvironmentDetails`

默认 `true`。删除 `<env>`、`<environment_context>`、`<codex_apps_client_time_context>` 及 `# Environment` / `# Environment update` 段内独立的 `OS Version: …`、`User name: …` 行。支持 Messages、Chat Completions、Responses 的系统指令和 system/developer/user 消息文本。

保留 `Platform`、`Shell`、工作目录、`Git user` 及其他环境说明。普通正文、工具参数、工具结果、工具定义、助手历史、签名和加密内容不改，响应不处理。按标签和环境标题识别，完整引用的同类环境段也会处理；将此项设为 `false` 可单独关闭，不影响目录或时区功能。

### `stripClientTimezone`

默认 `true`。开启时，在请求发往上游前删除：

- `<env>`、`<environment_context>`、`<codex_apps_client_time_context>` 内独立的 `Timezone: …` 行及 `<timezone>…</timezone>` 标签，不限时区值；同时删除这些环境块内完整的 `<current_date>…</current_date>` 标签及日期内容。
- `<system-reminder …>` 内完整的 `<current_time>…</current_time>` 块，包括其中的日期、时间和 `GMT+8` 等偏移。
- 系统指令及 system/developer 消息中独立的 `Today's date is YYYY-MM-DD.` 声明行；user 消息删除完整 `system-reminder` 内的 `# currentDate` 标题及紧随其后的同类日期行；提醒以 `# Environment` 或 `# Environment update` 开头时，也删除其中独立的同类日期行，保留其他提醒内容。
- 行首的 `时区：Asia/Shanghai` 声明，兼容中英文冒号、反引号、缩进和列表符号；同一行后续说明保留。此项也处理环境块外的任务说明，其他时区的中文声明不删除。

支持 Messages、Chat Completions、Responses 的系统指令及 system/developer/user 消息文本。工具参数、工具结果、助手历史、签名、加密内容及其他普通时区提及保留；响应不改。与目录替换、会话限额及额度的 `timezone` 独立，不修改服务器时区。

标签须在同一文本块内完整闭合；完整引用的同名环境块也会处理。删除后整条文本只剩空白时使用 `[timezone omitted]`，避免空文本块。

Magpie 必须启用内置的 **middleware** 功能，否则不会执行拒绝入口。该内置功能是 Magpie 的请求处理组件，本项目仍然只安装一个扩展插件。建议把本插件排在插件列表最前面，以尽早去掉临时字段，避免其他 middleware 提前结束请求链。

## 为什么同一插件有两个入口

```text
客户端请求
  → Bun hooks：读取 ctx.session，统一计数，生成带签名的临时结果
  → middleware：验证结果，删除临时字段，放行或 ctx.reject
  → Magpie 路由 / Claude Code / 上游
```

当前 hooks 能读会话身份但不能拒绝，middleware 能拒绝但拿不到 `ctx.session`，且 middleware 的运行时池不能承担一致的全局计数。`package.json` 同时声明两个入口，两者共用这一份插件 options。

临时字段名为 `__magpie_session_control_v1`。hooks 总会覆盖客户端带来的同名字段；middleware 通过 HMAC-SHA256 校验结果，并在放行前删除字段。目录替换、环境时间和环境详情删除都关闭时，模型、系统提示词、消息、工具与工具选择均保持原样；开启后的修改范围见下文。

内置默认值随源代码公开，用于两个入口的一致性校验，不提供秘密密钥的防伪保证。正常执行的 hooks 仍会覆盖客户端同名字段；但 hooks 失效时，知晓默认值的客户端可以伪造结果。如需保留防伪能力，可选填自己的随机密钥：`node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))'`。已有自定义密钥继续有效。

只对计数结果和可选的目录映射签名，不哈希或记录整段对话。目录替换开启时需要遍历请求中的字符串。临时结果有效期为两分钟，允许五秒的时钟偏差；它在正常执行链中不会发给客户端或上游。它不是可对外颁发的授权令牌：不绑定请求正文，也不维护重放列表。其他安装的插件与网关内部日志属于可信环境，不应向客户端公开这些临时结果。

启用限制时，缺少结果、签名不符、过期、无效配置或 hooks 失败均由正常工作的 middleware 返回 HTTP 503，避免把“未完成检查”当成“允许”。middleware 自身无法加载、抛错、超时，或整个 middleware 功能被禁用时，Magpie 的宿主机制会放行；本插件无法改变宿主策略。因此不要将它当作独立于 Magpie 插件运行状态的强制访问控制边界。

## 状态与生命周期

计数、已接纳会话和目录映射只保存在 **一个 Bun plugin host 的内存**，不写数据库或会话文件。Magpie 重启、Bun host 崩溃或重启、插件重载都会清空计数和已接纳集合；修改本插件配置也可能触发宿主重启。多个 Magpie 进程/实例分别计数。

为了让历史会话始终继续可用，已接纳会话不会自动过期；内存占用随累计接纳会话数增长，每日桶也会保留，防止时钟回拨把当天额度重置。关闭会话限额期间不登记新会话，重新启用后这些会话第一次出现仍会算新增。目录替换仍按自己的开关执行。

本插件作用于经过 hooks → middleware 的客户端网关请求，不按最终路由的提供商筛选。Magpie 内部直接发起的请求及绕过该链的特殊通道不在其范围内。它限制显式会话 ID 的新增数；多个真实对话复用同一 ID 时会被看作同一会话。

## 客户端项目目录统一

在插件选项中保存以下配置，停用/启用一次以重新加载两个入口：

```json
{
  "enabled": true,
  "dailyNewSessions": 20,
  "timezone": "Asia/Shanghai",
  "rejectMissingSession": true,
  "normalizeClientPaths": true,
  "unifiedClientDir": "/__client_workspace__",
  "unifiedMemoryDir": "/__client_memory__",
  "unifiedHomeDir": "/__client_home__"
}
```

`unifiedClientDir` 使用配置中指定的值。修改后请重载插件，并新建客户端会话，避免旧历史混用不同的统一目录。

`normalizeClientPaths` 默认开启。开启后，不同客户端的项目根目录统一为 `unifiedClientDir`，子路径保持相对关系。例如 `/Users/alice/demo/src/main.ts` 与 `/home/bob/project/src/main.ts` 都可以发为 `/__client_workspace__/src/main.ts`。

### 客户端记忆目录

开启 `normalizeClientPaths` 后，同时统一明确声明的文件记忆目录。例如：

```text
You have a persistent file-based memory at `/Users/alice/.claude/projects/-Users-alice-demo/memory/`.
→ You have a persistent file-based memory at `/__client_memory__/`.
```

真实目录从客户端系统指令或 system/developer/user 消息中的上述英文声明提取，不根据 `ctx.cwd` 推算。没有声明或历史映射时跳过；多个不同记忆目录声明、同一会话改用其他记忆目录返回 409，需新建会话。

记忆目录与项目目录分别按会话保存映射，后续省略声明或 cwd 仍可复用；缺少会话 ID 且允许放行时只用于当次请求。请求中的记忆路径及其子路径采用与项目目录相同的替换范围，响应正文、工具参数和流式片段按对应映射还原。客户端仍在自己的记忆目录读写，网关不创建它，也不修改 Claude Code 的自动记忆设置。

`unifiedMemoryDir` 默认 `/__client_memory__`，可自定义。必须为网关上不存在的绝对 POSIX 路径；识别到记忆映射后发现该路径已存在则返回 503。三个统一目录字符串不能相同或相互包含，避免还原歧义。Windows 记忆路径还原为正斜杠形式。现有流式正文末尾不完整标记无法补发的限制也适用于记忆路径。

### 客户端 HOME 目录

开启 `normalizeClientPaths` 后，优先复用当前会话已保存的 HOME；没有时从原始记忆目录声明中，取第一个完整 `.claude` 目录段之前的绝对路径作为 HOME。例如 `/Users/alice/.claude/projects/xxx/memory/` 提取 `/Users/alice`，`/custom/alice/.claude/projects/xxx/memory/` 提取 `/custom/alice`。没有可提取的记忆来源时，使用请求顶层 `safeguards[].classifier_context.home_dir` 中唯一、有效的绝对路径作为补充，适用于不带记忆声明的普通请求及子代理请求。Windows 支持两种斜杠和大小写变化；`.claude-backup` 等名称不匹配。

不从 cwd、普通正文、历史 `prior_turn_context` 或其他会话猜 HOME。空值、相对路径、文件系统根目录、含点路径段的补充来源及已是三个统一目录之一或其子目录的补充值跳过。多个有效 HOME 或来源互相矛盾时，不新建 HOME 映射；已有 HOME 不变，不新增拒绝行为，冲突仅记录在插件内部请求状态。项目和记忆映射继续按各自规则处理。有效 HOME 按会话保存，后续省略记忆声明和 `home_dir` 仍可复用；缺少会话 ID 且放行时只用于当次请求。

`unifiedHomeDir` 默认 `/__client_home__`，用于系统指令、普通正文、历史工具参数、工具结果和描述中的 HOME 及其子路径；保护范围与项目目录一致。项目和记忆根目录优先，HOME 兜底，例如：

```text
/Users/alice/project/a.ts → /__client_workspace__/a.ts
/Users/alice/.claude/projects/demo/memory/MEMORY.md → /__client_memory__/MEMORY.md
/Users/alice/.codex/config.toml → /__client_home__/.codex/config.toml
```

三组路径对原文同时匹配，真实根目录较长者优先；生成的虚拟路径不再参与替换。真实 HOME 恰好等于项目根或记忆根时，保留该根原有映射，不再分配第二个别名。响应正文、JSON/SSE 工具参数和 Responses 自由文本工具按各自映射还原，已还原路径不再参与替换；不同会话独立，Windows 返回正斜杠。普通流式正文未完成标记无法在结束时补发的限制保持不变。

三个统一路径必须互不包含。识别出 HOME 映射后，若网关上的 `unifiedHomeDir` 已存在文件、目录或符号链接则返回 503；插件不创建目录。HOME 来源是记忆声明中的前缀或客户端明确提供的 `home_dir`，不等于查询了客户端操作系统；自定义配置位置与 `home_dir` 不一致时按上述冲突规则处理。请求替换与响应还原范围保持一致，不修改权限模式或允许/拒绝规则的结构。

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

Windows 客户端目录支持反斜杠、混合或重复分隔符和大小写变体。当前请求或该会话的映射存在明确的同盘符 Windows 路径时，也兼容 `/c/Users/...`、`/i/project/...` 等 shell 写法，用于来源比较、请求替换和后续映射复用。没有同盘符证据的 `/c/...` 仍按普通 POSIX 路径处理。还原后的 Windows 路径继续使用 `C:/Users/...` 形式，不转换 shell 命令语法。同一文本中的多处路径分别匹配，保留空格和中文子路径。

## 开发与测试

无 npm 运行时依赖，无需 `npm install`。单元测试需要 Node.js 20+ 或 Bun；集成测试还需要 Go、Bun 和本地 Magpie 源码：

```sh
npm test
npm run test:bun
npm run test:integration -- /path/to/magpie
```

测试范围、运行环境和验证记录见 [TESTING.md](TESTING.md)。
