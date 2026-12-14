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
