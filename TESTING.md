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
