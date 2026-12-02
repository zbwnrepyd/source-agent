# Source Agent 修复计划与执行记录

> 实施日期：2026-11-19。本记录取代此前按“补齐所有模块”排列的计划。

**Goal:** 使采集调用具备正确的生命周期、身份边界和原子提交语义，修复数据丢失与误报成功，保留现有单进程架构。

**Architecture:** 单进程 Fastify、PostgreSQL、共享 Collector；MCP 协议对象按请求隔离。网络请求在数据库事务外；条目、成功游标和回执完成状态一起提交。

**Tech Stack:** Node.js >=24、TypeScript、Fastify、postgres.js、MCP SDK、Zod、node:test、Undici MockAgent。

## 被推翻的假设

| 原建议 | 反证 | 修订决定 |
| --- | --- | --- |
| 给 detailNeed 的返回条件加 `need.body` 就能补正文 | fetchDetail 明确只复用元数据请求的 HTML；只有 body 提示时直接返回 null，不发请求 | 不改变正文获取策略；修复重复采集把已有正文清空的问题，并明确全文不保证 |
| 缺少公众号适配，应立即接通 Dajiala | 现有 provider 只读最新第一页，缺分页/回填编排；直接接入会漏文且使预览产生新费用 | 维持主动采集未实现，返回真实错误并退避；保留 external 推送路径 |
| 缺付费表，补表即可 | 原逻辑把缺预算当无限额；仅补表可能使已有 Key 获得无上限调用 | 补齐表并统一要求显式额度；不维护易过时的服务种子列表 |
| 先给条目判重加冲突处理即可 | 条目先提交、游标后提交，后者失败会留下部分条目；批次原子化又可能出现反序死锁 | 统一短事务提交，并固定所有条目的写锁顺序 |
| 为采集加数据库长事务锁更可靠 | 网络请求耗时不可控，且回执代码需要独立事务；占满连接池后可能自锁 | 遵守单进程边界，用共享进程互斥覆盖 collect/更新/删除；不声称支持多实例 |

## 根因与影响推演

1. **协议状态与业务状态混淆。** 复用无状态 MCP transport，第二次请求失败；并发客户端可使用相同 JSON-RPC id，协议状态会串线。每请求创建 server/transport，共用 Collector；响应关闭清理协议资源，避免额外引入会话路由和恢复状态。
2. **本轮未提供与主动删除混淆。** 详情缓存命中后列表缺少正文，原存储把旧正文、摘要、封面、作者和规则元数据覆盖为空。后续缓存失效又重新抓取，可能形成请求/付费振荡。现在缺失字段保留旧值，meta 顶层合并；主动清空未来需显式协议。
3. **身份范围不一致。** 表按 source+identity 唯一，详情缓存却只按 identity 跨源查询。同 URL 的另一信源可影响当前信源准入或详情处理。现查询、判重和更新都按同一信源范围。
4. **提交边界不完整。** 原先写条目不在游标事务中，失败后残留数据、旧游标和错误统计。现只在完整提交成功后报告 created/duplicated；外部批次也全成或全败。
5. **并发修复引入新锁顺序问题。** 两个批次按 [A,B] 与 [B,A] 写可造成真实 PostgreSQL 死锁。现 collect/ingest 按统一 source+identity 次序写，返回 itemIds 仍保持输入顺序。
6. **配置与游标生命周期脱节。** 旧配置采集中修改配置会提交旧水位到新定义。现编辑/删除与采集共用互斥；配置语义变化重置游标，运行设置变化保留。代价是改 config 会触发一次有上限的重新回填，应让用户可预期。
7. **时间精度跨边界丢失。** PostgreSQL 微秒经 JS Date 缩为毫秒，分页会跳过条目；即使输出完整字符串，驱动按 timestamptz 参数序列化也会再次截断。现格式化微秒字符串，并以 text 参数在数据库内转回时间戳。
8. **成功/失败语义不真实。** 公众号未实现却返回成功零条，MCP 也把有 error 的摘要写成成功。现正式采集返回错误、记录退避，MCP 设置 isError。HTTP 继续返回摘要，调用方必须读取 error。

## 实施与测试记录

- [x] MCP 生命周期：先 1 通过 / 5 失败，修复后 6 项通过；包括两个真实 SDK 客户端并发、错误请求恢复和资源单次关闭。无状态 GET/DELETE 返回 405。
- [x] 核心状态机第一轮：先 1 通过 / 7 失败，修复后 8 项通过；覆盖详情保留、信源隔离、原子提交、并发采集/推送、批次回滚和未支持能力。
- [x] 二阶回归：先 8 通过 / 4 失败，实测配置竞态、旧游标、批次死锁和微秒分页跳行；修复后通过。
- [x] 真实读取器：Undici MockAgent 模拟 HTTP，执行实际 RSS/web_list/json_list 解析。发现并修复 304 后丢失 RSS 条件请求游标。
- [x] 付费存储：缺表时 8 项失败；只补表后 6 通过 / 2 失败；收紧缺预算默认并纠正自动恢复提示后 8 项通过。
- [x] 共享输入：HTTP/MCP 使用同一 schema，Collector 再校验，避免直接调用绕过边界；API 保留受控 4xx。字段、URL、日期、分页和错误信号有回归。
- [x] 启动脚本读取可选 .env，数据库测试守卫由 DB 测试显式导入，无 DB 测试可独立运行。
- [x] README、接口和面板提示与当前能力同步。未新增公众号网络调用、动态连接器注册或会话框架。

## 文件变更地图

- `src/server.ts`、`src/mcp/index.ts`：协议生命周期、共享校验和真实错误信号。
- `src/engine/impl.ts`、`src/engine/errors.ts`：原子提交、字段保留、信源范围、互斥、配置状态和分页。
- `src/contracts/inputs.ts`、`src/api/*`、`src/connectors/config-keys.ts`：共享输入和必要配置边界。
- `src/connectors/mp.ts`、`src/engine/catalog.ts`：明确未实现状态。
- `migrations/0002_paid_providers.sql`、`src/providers/receipts.ts`：现有付费路径的存储与显式预算。
- `tests/*`、`package.json`：回归测试、测试分层和启动命令。
- README、HTTP_API、DESIGN、面板、环境变量示例及契约注释：同步真实语义。

## 验证命令

```sh
npm run typecheck
npm run test:unit
DATABASE_URL=<专用_test或_ci库连接串> npm test
DATABASE_URL=<空的专用测试库连接串> npm run db:migrate
```

全套测试使用隔离 PostgreSQL 16；provider 使用注入回调，读取器使用 MockAgent，不调用真实付费服务。最终执行结果以交付说明为准。

## 保留的明确边界

- 同一数据库只运行一个采集进程；进程 Set 不提供分布式互斥。
- 改 kind/config 会重置采集状态，但不删除已有条目。改名、meta、tier、间隔和 enabled 保留游标。
- 暂停不会取消已经在途的网络/业务操作；关闭客户端连接也不承诺取消已发生的付费请求。
- 公众号主动采集与完整正文获取不是这次修复的新功能。
- unknown 付费回执不会自动重发；没有自动恢复任务或恢复管理面板。
- 无真实 provider 端到端计费验证；Docker 完整镜像构建和浏览器视觉验收不等同于当前自动回归结果。

## 最终验收结果

- 类型检查通过；无需数据库的 18 项通过；全套 44 项通过，含 year 0000 / 超范围时区的 HTTP、MCP 与 Collector 拒绝回归。
- 隔离 PostgreSQL 16 的空库安装、重复迁移通过。
- npm start 实际进程的 HTTP 创建/推送/删除及 MCP 查询/可信度标记与 PostgreSQL 联动通过。
- Docker Compose 配置校验通过；未执行完整镜像构建、浏览器视觉验收或真实付费服务端到端调用。
- 实际启动进程已停止，本次创建的临时数据库容器已移除。

## 完整改动清单

- `.env.example`
- `README.md`
- `docs/DESIGN.md`
- `docs/HTTP_API.md`
- `docs/superpowers/plans/2026-11-19-source-agent-repair.md`
- `migrations/0002_paid_providers.sql`
- `package.json`
- `src/api/index.ts`
- `src/api/schemas.ts`
- `src/connectors/config-keys.ts`
- `src/connectors/mp.ts`
- `src/console/index.html`
- `src/contracts/connector.ts`
- `src/contracts/inputs.ts`
- `src/engine/catalog.ts`
- `src/engine/collector.ts`
- `src/engine/errors.ts`
- `src/engine/impl.ts`
- `src/mcp/index.ts`
- `src/providers/receipts.ts`
- `src/server.ts`
- `tests/api.test.ts`
- `tests/collection.test.ts`
- `tests/config.test.ts`
- `tests/databases.ts`
- `tests/receipts.test.ts`
- `tests/server.test.ts`
- `tests/smoke.test.ts`
