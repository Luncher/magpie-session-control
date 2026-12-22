# 验证记录

日期：2026-12-14（Asia/Shanghai）。

验证的 Magpie 源码：`db54f0bc746214ba5fb9be1cdd5a1527d80c4819`。

| 检查 | 结果 |
| --- | --- |
| `node --test test/*.test.mjs` | 11 passed，0 failed |
| `bun test test/*.test.mjs`，Bun 1.3.14 | 11 passed，0 failed |
| `npm run test:integration -- /path/to/magpie`，Go 1.26.8 | `TestBunAndMoejs` PASS |
| 实际 Bun host 并发接纳 | 每日额度 3，先接纳 1 个；12 个并发新会话放行 2 个、拒绝 10 个 |
| 实际 moejs middleware | 首轮 18 次调用，0 次运行失败；平均约 602 µs/次（仅该次本机记录） |
| 680,139 字节请求 | 模型、消息、工具内容保留，临时字段清除 |
| 修改配置后真实宿主联动 | 缺少 ID + 不拒绝 + 额度 0 → 放行；新 ID + 额度 0 → 429 |
| 缺少 hooks 结果 | 真实 middleware 返回 503 |

单元测试另覆盖：指定时区午夜跨天、昨日会话继续可用、时钟回拨、重复会话并发、缺少 ID 开关、额度为零、命名空间隔离、无效配置、签名篡改/过期、客户端同名字段覆盖、内存计数重建、portable HMAC 与 Node crypto 一致性。

集成测试在临时目录创建 Go module，并使用 Magpie 的 `testenv` 隔离配置；执行的是实际 `plugin.GatewayBegin` → `middleware.Begin`，测试结束前停止其启动的 Bun host。未修改 Magpie 核心代码或真实配置。

未执行：真实 HTTP 网关、真实 Claude TUI / Anthropic 请求、Linux/Windows 运行验证。此项目没有需要编译的 Go 产品代码，Go 仅用作可选的 Magpie 运行时联动测试。


## 0.1.1 默认配置修复

- 新增回归测试在旧实现上实际失败：不填/留空密钥及直接使用 package.json 示例均返回 503。
- 修复后 Node 与 Bun 各 13 项测试通过。
- 集成测试使用无 signingKey 配置，并补验空字符串配置、自定义密钥兼容性、680,139 字节请求和并发额度。
- 默认值公开，不再把默认模式的 HMAC 校验描述为秘密密钥防伪；需要该能力时可选填私有密钥。


## 0.2.0 客户端目录统一

Node / Bun 单元测试共 24 项：新增两个客户端归一化及还原、工具历史与描述、签名块与协议结构保留、空格/中文/HTML 实体、Windows、子目录变化/目录缺失、独立功能开关、拒绝已有统一路径、拒绝未支持协议、工具 JSON 的所有分片位置和多工具交错。

Magpie 实际 Bun + moejs 集成测试新增两份并发的不同目录请求，验证请求正文/工具描述统一、普通 JSON 工具参数还原、SSE 在路径中途分片后还原，最后检查运行失败数为 0。未调用真实 Claude TUI / Anthropic。


## 0.2.1 线上目录样本回归

- 原始样本完整保存在 `test/online-paths.json`：55 个目录，其中 POSIX 27 个、Windows 28 个。
- 初次回归实际发现 Windows 空格子路径分隔符转换不完整，以及重复分隔符的等价写法不能匹配；修复后同批用例通过。
- Node / Bun 各 81 项测试通过：每个样本的系统说明、工具描述、历史工具输入、工具结果、JSON 返回和逐字符 SSE 参数返回；另测父子目录和 Windows 大小写、斜杠、重复分隔符变体。
- 全部 55 个样本另通过真实 Magpie Bun + moejs 联动：与两个大请求一起共 342 次路径相关 middleware 调用，0 次运行失败。
- 测试把原始目录作为 `ctx.cwd` 输入，不代表任意位置的一段路径都会被 Magpie 识别为 cwd；识别由 Magpie 自身的环境文本解析规则负责。未调用真实 Claude TUI / Anthropic。


## 0.3.0 Chat Completions

- 新增 7 项回归测试在旧版本上实际失败（Chat 400、JSON/SSE 工具路径未还原），修复后 Node / Bun 各 88 项通过。
- 新测试覆盖 Chat 系统消息、历史 arguments、工具结果与描述；JSON 多 choice、旧版 function_call；SSE 每个可能分片位置、多 choice/工具交错、工具数组顺序变化、仅 ID 标识和 index/ID 别名、普通正文/reasoning/usage 保留，以及全部 55 个线上根目录。
- 参考 `internal/redact/writer.go` 的 pieces 与 `internal/redact/stream_texts_test.go`，按 choice、工具 index/ID 归属参数片段，不按工具数组位置盲拼接。
- 实际 Magpie Bun/moejs 集成：Messages + Chat 各运行 55 个线上目录及 2 个大请求，验证 JSON 和 SSE 工具参数还原；路径相关 middleware 共 627 次调用、0 次运行失败。
- 未执行真实 Claude TUI / Anthropic 或其他在线提供商请求；Responses / Gemini 保持不支持目录替换。


## 0.4.0 Responses

- 参考核心脱敏 `internal/redact/writer.go` 的 per-text tail 和 `pieces` 身份规则，以及 Responses 的分片回归样例。
- 新增 8 项测试，旧版实际出现 Responses 400 / 未还原路径的失败；修复后 Node、Bun 各 96 项通过。
- 覆盖 instructions/input/tool history 请求改写、加密 reasoning 保留；JSON output、参数 delta 的所有切分位置、ID-only/index-only 交错、added/done/completed/incomplete/failed 快照，以及自由文本 custom tool 分片与边界。
- 真实 Bun + moejs Responses 集成遍历全部 55 个目录：605 次 middleware 调用、0 次运行失败。Messages / Chat 既有 627 次路径调用同样通过。
- 未调用真实在线上游、Codex / Claude TUI；未单独验证 Responses WebSocket 通道。


## 第二批线上目录（34 行）

- 34 个原始目录中 4 个与前批重复，新增 30 个，累计 85 个唯一目录。请求数不是路径的一部分。
- 新批无需修改路径替换代码。Node / Bun 各 127 项通过，覆盖三个协议的请求替换与 JSON/SSE 返回路径还原、目录子树及相似前缀隔离。
- 新增相似前缀回归：marvis-cloud-agent 不匹配 marvis-cloud-agent-2；启动失败不匹配启动失败_分析；同一会话切至这些兄弟目录仍按现有规则返回 409。
- 初次全量集成一次发起 174 个并发运行，超过 Magpie Hook 宿主 128 个 live runs 上限，部分 hook absent；测试改为最多 16 个并发，不改变产品逻辑。重跑通过：Messages/Chat 路径调用 957 次、Responses 935 次，均 0 次 middleware 运行失败。
- 目录已作为 ctx.cwd 传入是这些回归的前提，不验证原始客户端文本能否被 Magpie 识别，也未请求真实上游。


## 普通回答目录还原

日期：2026-12-15（Asia/Shanghai）。

- 新增 9 项普通回答回归在旧代码上全部失败；修复后 Node / Bun 各 136 项通过。
- 普通 JSON 覆盖 Messages text、Chat 字符串/文本块/refusal、Responses message text/refusal；签名块、reasoning、URL、ID 和 usage 保留。
- SSE 覆盖三个协议的单片路径还原、实际左边界、片尾不确定根路径、跨片段原文保留、交错文本身份、Windows 中文空格路径、结束事件不变。Responses 另覆盖 done、content_part、item 和最终 response 快照。
- 实际 Bun + moejs 完整集成通过，新增三协议 × 两类客户端目录的 JSON/SSE writer 用例，middleware 失败数为 0。既有配额并发、85 个线上目录、工具参数及大请求回归通过。
- 参考 Magpie `internal/redact/writer.go` 的文本身份与边界处理；普通文本不扣留尾部，因为当前 JS middleware 没有补发事件或流结束回调。不保证跨片路径都被还原，Responses 最终快照不回写此前已发送的 delta。
- 未修改 Magpie 核心、真实配置或客户端连接地址；未调用在线模型。集成使用源码 `db54f0bc746214ba5fb9be1cdd5a1527d80c4819`，不等同于已对所有服务器版本逐一验证。


## 配置驱动的普通正文前缀缓存

日期：2026-12-15（Asia/Shanghai）。

- 默认目录改为 `/__client_workspace__`；实际匹配取当前请求映射中的 `unifiedClientDir`，测试也覆盖旧自定义目录及含重复前缀的目录。
- Node / Bun 各 153 项通过。新增/更新用例覆盖三协议所有切分位置、逐字符拆分、首片 `/`、匹配失败释放、连续标记、根路径在片尾结束、中英文标点、JSON 形式正文、并发客户端与交错文本流、Responses ID/index 别名、signed/reasoning/元数据保留。将旧 paths.mjs 换回后新增正文回归失败，记录见本次测试日志。
- 实际 Bun + moejs 完整集成通过；普通 SSE writer 用自定义临时虚拟目录覆盖首片 `/`、逐字符分片、重复标记及不匹配 URL。Messages/Chat 路径调用 957 次、Responses 935 次，运行失败均为 0；配额、大请求及 85 个线上目录的既有回归通过。
- 请求侧补齐中文标点、正文英文句末判断；结构化工具参数保持原有文件名后缀约束。
- 缓存只保留可能的标记前缀，正文还原使用字面匹配，工具仍用既有边界规则。结束/取消/错误时无法补发未完成前缀（包括末尾孤立 `/`），此限制有测试及 README 说明。
- 只修改独立插件，未修改 Magpie 核心、连接地址或新增端口；未调用真实 Claude Code / Anthropic。集成使用上述 Magpie 源码提交，不等同于真实在线上游验证。


## 删除客户端环境时区

日期：2026-12-16（Asia/Shanghai）。

- 新增 `stripClientTimezone`，默认关闭；只在请求侧处理 `<env>`、`<environment_context>`、`<codex_apps_client_time_context>` 完整环境块中的独立 Timezone 行和 timezone 标签。
- Node / Bun 各 160 项通过。新增 7 项测试覆盖三协议、线上环境文本形式、多块/嵌套、CRLF/空白、独立开关、日期及偏移保留、正文/助手历史/工具/签名/加密保护、不完整标签与跨文本块跳过、目录归一化组合、响应不变。换回旧配置及 middleware 后专项测试失败，确认覆盖新增行为。
- 实际 Bun + moejs 全量集成通过，新增 6 个场景（三协议 × 单独开启/与会话限额及目录替换组合开启），middleware 无运行失败。原有会话额度、大请求、线上路径和 JSON/SSE 响应测试通过。
- 仅修改独立插件；未修改网关配置、Magpie 核心或客户端连接地址。未调用真实 Claude Code / Anthropic。完整环境块的识别依据是文本标签，无法鉴定标签是否由客户端自动生成，README 已说明完整引用块也会被处理。


## 删除客户端 current_time 提示

日期：2026-12-16（Asia/Shanghai）。

- 沿用 `stripClientTimezone`，删除完整 system-reminder 内的完整 current_time 标签块，不保留失去时区说明的时间。外部日期、时间及 GMT+8 保留。
- Node / Bun 各 165 项通过。新增 5 项覆盖实际 additional-data 提醒、三协议字段、多次/嵌套提醒、大小写/空白/CRLF、任意时间值、开关关闭、未闭合/跨文本块保留，以及工具/助手历史/签名保护。换回旧 timezone.mjs 后专项回归失败。
- 实际 Bun + moejs 全量集成通过；三协议 × 独立功能/组合限额及目录替换均验证完整时间块删除和响应原样保留，middleware 无运行失败。
- 未修改本机配置和 Magpie 核心，未请求真实 Claude Code / Anthropic。


## 中文上海时区声明

日期：2026-12-16（Asia/Shanghai）。

- 沿用 `stripClientTimezone`，补充系统指令和 system/developer/user 消息文本中行首 `时区：Asia/Shanghai` 声明的删除，兼容反引号、英文冒号、缩进和列表符号；同一行声明后的说明文字保留。声明以外的普通时区提及、助手历史、工具、签名和加密块不改。
- 删除后整条文本仅剩空白时改为 `[timezone omitted]`，避免空文本块。任务说明中的同类中文声明也在范围内，README 已明确说明。
- Node / Bun 各 167 项通过。新增两项涵盖线上两种写法、反引号/列表/CRLF、后续正文、相似字符串隔离、独立开关及工具保护；旧实现下新增用例失败。
- 实际 Bun + moejs 全量集成通过，三协议单独处理和组合额度/目录处理均覆盖中文声明，middleware 无运行失败。未修改本机配置或 Magpie 核心，未请求真实 Claude Code / Anthropic。


## 删除环境 current_date

日期：2026-12-16（Asia/Shanghai）。

- `stripClientTimezone` 继续扩展：删除三种已支持环境块内完整的 current_date 标签和日期内容；其余正文日期、工具内容、助手历史和签名块保留。
- Node / Bun 各 169 项通过。新增两项覆盖三环境块、三协议、内联/独立行/CRLF/大小写/多行、开关关闭、未闭合/跨块跳过及保护范围；旧实现下专项回归失败。
- 实际 Bun + moejs 全量集成通过，三协议独立与组合限额/目录替换均覆盖环境日期删除，middleware 无运行失败。未改本机配置及 Magpie 核心，未调用真实上游。


## 英文当前日期声明

日期：2026-12-16（Asia/Shanghai）。

- 沿用 `stripClientTimezone`，删除系统指令和 system/developer 消息中的独立 `Today's date is YYYY-MM-DD.` 行；完整 system-reminder 内的 `# currentDate` 与相邻日期行作为一组删除，其他提醒内容保留。普通 user 正文不适用系统日期规则。
- Node / Bun 各 172 项通过。新增三项测试覆盖系统/消息角色区分、三协议、CRLF/空白/大小写/重复日期、整条日期文本非空占位、开关关闭、示例/普通日期规则/工具/签名/助手内容保留及不完整/跨块提醒跳过。换回旧实现后专项回归失败。
- 实际 Bun + moejs 全量集成通过，三协议独立与组合限额/目录替换均覆盖英文日期及提醒标题删除，middleware 无运行失败。未改本机配置或 Magpie 核心，未调用真实 Claude Code / Anthropic。


## 客户端记忆目录映射

日期：2026-12-16（Asia/Shanghai）。

- 新增 `unifiedMemoryDir`，默认 `/__client_memory__`，由 `normalizeClientPaths` 控制。从明确的 persistent file-based memory 英文声明提取根路径，按会话与项目根分别保存；无 cwd 时也可单独工作，省略声明后复用历史映射。
- Node / Bun 各 190 项通过，新增 18 项覆盖声明提取、目录缺失/变化/冲突、独立配置、Windows/空格/中文及 HTML 实体、实际根目录嵌套、虚拟目录冲突、会话/密钥/并发隔离、三协议 JSON 与 SSE 每个切分位置、逐字符正文/工具参数、Responses 自由文本工具及最终快照。旧实现下专项测试失败。
- 实际 Bun + moejs 全量集成通过。新增三协议 × 两客户端并发 × 两轮请求，验证独立记忆映射、缺省声明/cwd 的复用、JSON/SSE 正文与工具参数还原；包含多次匹配的大请求，middleware 无运行失败。原有额度、时区删除、线上目录回归通过。
- 请求多路径替换对原文本匹配，嵌套根优先较长路径，避免生成后的虚拟路径再被其他映射替换。响应正文按独立虚拟标记还原，流式缓存只留可能的前缀；原有 EOF 未完成前缀无法补发限制保留。
- 未修改 Magpie 核心、本机配置或客户端地址，未调用真实 Claude Code / Anthropic。


## 默认开启目录统一和环境时间清理

日期：2026-12-16（Asia/Shanghai）。

- `normalizeClientPaths`、`stripClientTimezone` 的运行时默认值、package 编辑器示例、options 脚本及 README 同步为 true；显式 false 保留且两项可分别关闭。
- Node / Bun 各 192 项通过。新增默认配置用例覆盖省略选项、两个独立关闭组合、package 示例与 options 脚本一致性。
- 实际 Bun + moejs 全量集成通过，新增无选项默认开启及显式关闭用例，middleware 无运行失败。未修改本机 Magpie 配置。


## 精确 OS 版本与环境用户名清理

日期：2026-12-16（Asia/Shanghai）。

- 新增 `stripClientEnvironmentDetails`，默认 true；只删除已识别环境块或 Environment/Environment update 段内的 OS Version、User name 声明行。Platform、Shell、Git user、工作目录、工具内容、助手历史及签名块保留，响应不改。
- 从 acls431/2026-12-14/114650、amcsea1/2026-12-14/114045、amc-newj1/2026-12-11/151200 三批归档提取 8 段连续环境片段，保存在 test/environment-vps-fixtures.json。保留批次、归档 ID、JSON 路径；个人用户名统一替为 fixture-user，未复制请求头、凭据和完整对话。
- Node / Bun 各 206 项通过。覆盖样本原文与期望结果逐字对比、三协议位置、开关关闭、独立配置、Windows/Linux/macOS、CRLF/空白/内联闭标签、普通正文和工具内容保护，与目录/时间清理组合。旧配置及 middleware 下新用例失败。
- 实际 Bun + moejs 全量集成通过；新增 8 样本 × 3 协议 × 开关开启/关闭，共 48 场景，验证系统及用户文本清理、工具结果保持原样，middleware 无运行失败。未修改本机配置或 Magpie 核心，未调用真实 Claude Code / Anthropic。


## 用户消息的 Environment 日期提醒

日期：2026-12-16（Asia/Shanghai）。

- `stripClientTimezone` 补删完整 system-reminder 中以 `# Environment` 或 `# Environment update` 开头的环境说明内独立英文日期行，保留标题、Platform、Shell、工作目录和其他规则。普通 user 日期、无环境开头的提醒、工具和签名内容不处理。
- Node / Bun 各 209 项通过。新增三项涵盖三协议、CRLF、多条日期、日期紧邻结束标签、开关关闭、不完整/跨文本块提醒跳过及保护范围。换回旧实现后两项专项回归失败。
- 插件全量 Bun + moejs 集成在更新后的 Magpie `6e7acb5ee271f5d041bed06b6a4816221bd6d563` 通过，包括新增环境日期删除；未调用真实 Claude Code / Anthropic，未修改本机配置。
- 最新 gateway 原函数验证使用临时 Go overlay，核心文件不改：12 组改写前后输入（含 8 段 VPS 环境样本）验证默认提示词识别、callerContext/movedParts、lean/append 分支和合并结果；4 个假 TUI 进程检查实际 system-prompt-file / append-system-prompt-file，及原有合并相关回归均通过。新增用户环境提醒中的日期已不再进入合并结果，其他指令保留。


## 客户端 HOME 提取与统一映射

日期：2026-12-17（Asia/Shanghai）。

- unifiedHomeDir 默认 /__client_home__，沿用 normalizeClientPaths。优先当前会话 HOME 映射，其次原始记忆声明/已存记忆中第一个完整 `.claude` 目录段之前的绝对路径；缺少记忆来源时补充读取顶层 `safeguards[].classifier_context.home_dir`。不从 cwd、普通文本、历史安全上下文或其他会话补猜；空前缀、文件系统根及含 `.`/`..` 段的前缀跳过。
- 三组根映射同时匹配原文，最长根优先，生成与还原结果不串联重写。HOME 恰好等于项目/记忆根时保留已有别名；虚拟路径需互不包含且不存在。正文、工具参数和结果等处理范围及协议保护规则保持一致。
- Node / Bun 各 228 项通过。新增 19 项覆盖三组映射优先级、并发隔离、会话复用、无 cwd/无声明、Windows 混合大小写及分隔符/空格/中文、自定义标记、同根去重、虚拟路径校验、三协议所有切分位置、逐字符流、JSON/工具/Responses 快照及自由文本工具还原。替换为旧 hook/配置/middleware 后 19 项新增测试失败。
- 三个 VPS 批次的原始记忆声明及 cwd 提取为 test/home-vps-fixtures.json，共 8 组（用户名匿名化），覆盖 macOS、Windows、Linux、root。预期 HOME 为 `.claude` 前的路径，非 OS 查询结果；附加文件路径为派生测试探针。真实 Bun + moejs 全量集成通过，新增 8 样本 × 三协议 × 两轮请求 = 48 场景，验证映射、后续复用、JSON 工具及逐字符 SSE 文本还原，middleware 无运行失败。
- 对 Magpie 6e7acb5ee 的临时 overlay 验证通过：12 组输入检查默认提示词识别、callerContext/movedParts 与合并分支；4 个隔离假 TUI 进程检查实际 system-prompt-file / append-system-prompt-file 含 HOME 别名且指令保留。未调用真实 Claude Code / Anthropic，未修改核心或本机配置。既有 EOF 半截标记无法补发限制保留。

### HOME 提取规则回归

- HOME 改为取原始记忆声明中第一个完整 `.claude` 目录段之前的绝对路径；缺失时跳过新建 HOME 映射，仍复用已保存的记忆映射。
- 三批 VPS 中提取到的 802 条记忆声明全部通过新规则，结果与原规则一致；另覆盖自定义位置、近似名称、嵌套目录、Windows 大小写与混合分隔符、根目录和点路径。旧规则运行新增用例失败。
- Node 与 Bun 各 229 项通过，真实 Bun hook + moejs 全量集成通过，包含 48 个 HOME 映射场景；未调用真实 Claude Code / Anthropic。

### 从安全上下文补充 HOME 来源

- 新增 `test/safeguard-home.test.mjs`：不带记忆声明、仅 HOME/无 cwd、后续省略来源、会话/key/agent 隔离、无 ID 不保存、拒绝请求不保存、来源冲突不覆盖不新增拒绝、项目根去重、Windows/中文/空格、无效及已归一化来源跳过。
- 两批 VPS 各保留一组原始最小字段作为 `test/safeguard-home-vps-fixtures.json`；另离线读取升级后全部 32 条实际无记忆声明子代理 body，隔离使用空 cwd（归档已是项目虚拟路径，不假设原始 cwd）验证 HOME 替换和 JSON 工具还原，32/32 通过。
- Node/Bun 各 240 项通过；旧 hook 在新增回归中失败。实际 Bun host + moejs 全量集成通过，HOME 样本由 48 扩展到 60 场景（新增两台子代理样本 × 三协议 × 两轮），覆盖 JSON 工具和逐字符 SSE。
- 三协议沿用相同替换/还原器；权限规则结构、用户身份和非路径数据保持原处理规则。冲突只在内部签名结果和 `ctx.state.homeConflict` 留标记，不新增请求体字段或 HTTP 错误。
- 当前插件产生的 6 组改写前/后请求通过 Magpie 实际 bridge/提示词合并函数回归：默认身份识别、system 与环境消息提取、append 分支及合并指令保留均一致；安全上下文 HOME 已替换。使用临时 overlay，未修改核心，未调用真实 Anthropic。

### Windows 盘符别名及同段多路径回归

- 只在当前请求或会话已有明确同盘符 Windows 路径时，将 `/c/...` 等 shell 表示作为盘符根的别名，用于项目/记忆/HOME 来源比较及映射复用。替换器从明确的盘符根匹配其 shell 表示；响应仍还原成已有的 `C:/...` 格式。没有同盘符依据的 POSIX 路径、不同用户名和不同盘符不合并。
- Windows 单根与多根转换共用原文匹配流程，扫描子路径时停在下一处根匹配或 URL 前，避免第二处 Markdown 链接、`(was 原目录)` 被后缀转换吞掉，避免损坏 URL 中的 `://`。保留空格、中文、混合/重复分隔符、最长根优先和原有字段保护。
- 新增 `test/windows-alias.test.mjs` 共 9 项，修复前新增首批回归失败；全部既有 240 项保持通过，Node、Bun 合计各 249 项通过。集成增加同一 Windows 别名样本在三协议及两轮请求中的验证，实际 Bun + moejs 全套通过，HOME 场景由 60 增至 66。
- acls431 908 份和 amc-newj1 313 份历史请求使用当前 Magpie 实际解析得到 cwd/session 后离线回放：635/635 记忆声明、142/142 顶层 HOME、142/142 live_cwd 转换成功；独立及同会话顺序回放 HOME 冲突均为 0，转换第二遍不再发现新增路径修改。
- 父/兄弟目录切换策略保持：同会话顺序回放仍有 25+1 条因切出首次根而返回 409。该回放假设每批单 host、单 key、无中间重启，且存在截断归档，不代表历史线上实际拒绝数。6 组 TUI 提示词兼容回归通过；未调用真实 Claude/Anthropic。
