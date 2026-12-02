# 鳄鱼信息台

按信源浏览近期文章的本地信息采集工具。React/Vite 前端和 Fastify/PostgreSQL 后端分别构建。采集后端复用了 [AIHOT](https://github.com/KKKKhazix/AIHOT) 的读取器，通过 HTTP 和 MCP 提供采集接口。

## 当前能力

| 类型 | 状态 |
| --- | --- |
| rss | RSS / Atom / RDF，条件请求与增量状态 |
| web_list | HTML / Markdown 列表与详情元数据 |
| json_list | JSON 接口或 HTML 内嵌 JSON |
| x_search | 复用 SocialData，需要 Key 和显式预算 |
| external | 通过 HTTP 接收推送，不主动抓取 |
| mp_account | 主动采集尚未实现；明确报错，可改用 external 接收其他系统推送 |

单进程 Fastify 服务共用 Collector 门面，提供 HTTP 和无状态 MCP。React/Vite 工作台独立构建，通过 HTTP 访问服务。连接器目录是静态列表，保存前会校验配置项和入口。

常规采集保存信源实际提供的标题、正文或简介。X 和使用 Jina 地址的网页或 JSON 读取可能收费。

## 快速开始

本地开发使用 Node.js 24 和 PostgreSQL。

```bash
npm ci
cp .env.example .env
# 编辑 .env，配置 DATABASE_URL
npm run db:migrate
npm run dev
```

另开一个终端，从项目根目录启动前端。

```bash
npm ci --prefix web
npm run dev --prefix web
```

打开[本地工作台](http://127.0.0.1:5173/)。Vite 将 API 请求代理到 `http://127.0.0.1:3001`，可用 `SOURCE_API_ORIGIN` 指向另一个开发后端。后端启动、开发和迁移脚本会读取可选的本地环境文件。HTTP API 在 `/api/v1`，MCP 在后端的 `/mcp`。

也可从项目根目录运行 `docker compose up --build`。Compose 分别运行前端、Fastify 和 PostgreSQL，前后端各自构建、各自启动，主机端口默认绑定回环地址。

## 浏览文章与管理信源

- **信源目录**列出预配置和手动添加的信源名称与简介。已采到正文的信源排在前面，尚未采到正文的来源和以节目链接、简介为主的来源可以展开查看。
- **信源详情**显示近期带标题和正文的文章，每个信源最多 12 篇。显示发布日期和约 220 字符的开头，可以在当前页展开全文或打开原网页。有中文译文时默认显示译文，可切回英文原文。
- **刷新文章**用于检查公开信源。首次打开可刷新的信源且没有文章和检查记录时，页面会自动尝试一次。后续可以点击「刷新文章」。失败时会保留此前采到的文章。
- **管理信源**用于从目录接入或手动添加信源、设置间隔和启用定时采集。接入后默认暂停，启用后可点「立即采集」。在素材库可查找和摘录已入库材料，在决策档案里关联证据。

三批[信源配置](sources/)提供目录预置。后端在启动时加载预置，Docker 镜像在构建时复制这些文件。修改预置后，可用 `docker compose up -d --build source-agent` 重新构建并启动后端。已接入的信源使用数据库里的配置，更新连接器配置用 `PUT /api/v1/sources/:id`。管理界面的编辑表单可以改描述、分组和采集间隔。

首次接入需要全文的信源时，选一篇有正文的样本立即采集，再在素材库核对同一链接的正文。文章页的「刷新文章」写入阅读缓存。详情页读取条件和入库验收方法见 [HTTP API](docs/HTTP_API.md#详情页读取与正文核验)。

## 英文文章翻译

后台任务把英文标题和全文译成简体中文，覆盖已入库素材、文章阅读缓存和后续采集的文章。原文与译文独立保存。同一份原文复用已有译文，标题或正文更新后会重新翻译。译文就绪后重新打开页面即可看到。

- 配置 `DEEPSEEK_API_KEY` 后，`npm run translate:watch` 默认使用 DeepSeek Flash，同时处理最多 12 篇。任务关闭思考后按整篇请求，译文未通过完整性检查时改用分段重试。可先运行 `npm run translate:watch -- --sample 20`，试跑最多 20 个整篇请求并输出耗时和 token 用量。
- 使用 Docker Compose 时，从主机运行上面的命令，并将 `DATABASE_URL` 指向 Compose 使用的 PostgreSQL。每个数据库运行一个翻译进程。
- 本机直接运行后端时，设置 `ARTICLE_TRANSLATION_MODEL=deepseek-flash` 和 `DEEPSEEK_API_KEY` 可让后端启动后台任务。使用 Ollama 时，将 `ARTICLE_TRANSLATION_MODEL` 设为本机已安装的模型。

## 调用与状态语义

- MCP 仅支持 POST；每个请求创建并清理独立协议对象，不维护会话。`ingest_items` 是兼容保留的**条目查询**工具；写入走 `POST /api/ingest/items`。
- 推送接口配置 INGEST_TOKEN 后需要对应请求头。管理 HTTP/MCP 没有统一鉴权，默认监听回环地址；当前面板定位是本机运维。
- 同源 collect 在单进程内互斥，重复触发返回摘要 `error: "busy"`；编辑或删除忙碌信源返回 HTTP 409。暂停不会取消已经开始的一轮采集。
- 修改 kind/config 会重置游标、失败状态和下次采集时间，下一轮按首次回填上限读取；改名称、meta、tier、间隔或启用状态不会重置游标。已有条目保留。
- 同一源按 `(source_id, identity_key)` 判重。列表本轮没有提供的字段保留旧值；不使用空值隐式删除已存详情。重复条目可能补充字段，duplicated 不表示完全没有写操作。
- 条目、成功游标和该轮需要完成的付费回执在同一事务提交；网络抓取在事务外。外部推送批次全成或全败，重复推送不会报唯一键错误。
- nextCursor 是不透明字符串，客户端应原样传回；保留数据库微秒精度，仍接受旧毫秒游标。条目 createdAt 的 JSON 显示仍使用毫秒精度。

当前只支持**一个采集进程管理同一数据库**。条目唯一键能承受并发推送，但单进程采集互斥不提供多实例调度保障。

## 付费采集预算

Key 与 budgets 表额度必须同时配置。缺少预算行或任一窗口额度为 0 时，不发送新付费请求；迁移不会自动授予额度。以下是手动配置 SocialData 的示例，请按实际需要调整：

```sql
INSERT INTO budgets (service, per_minute, per_hour, per_day)
VALUES ('socialdata', 1, 10, 100)
ON CONFLICT (service) DO UPDATE SET
  per_minute = EXCLUDED.per_minute,
  per_hour = EXCLUDED.per_hour,
  per_day = EXCLUDED.per_day;
```

Jina 对应 service 是 `jina`。额度统计实际请求尝试次数，不是金额或条目数；重试也计数。预览不写信源或条目，但付费预览可能产生费用并保存回执。

已收到的响应可以复用，即使之后删除预算也不会重新付费。结果 unknown 时保留回执、拒绝自动重发；当前没有管理端或自动恢复任务。DAJIALA_KEY 只用于保留的 provider 代码，填入不会启用公众号主动采集。

## 测试

```bash
npm run typecheck
npm run test:unit
DATABASE_URL=postgres://127.0.0.1:5432/source_agent_test npm test
npm test --prefix web
npm run build --prefix web
```

数据库测试只接受库名以 `_test` 或 `_ci` 结尾的显式 DATABASE_URL。`test:unit` 无需数据库；`test:db` 只跑数据库集成测试。RSS、网页、JSON 的 HTTP 响应使用 Undici MockAgent，真实 provider 调用不参与自动测试。

代码结构见 [设计说明](docs/DESIGN.md)。2026-11-19 的采集引擎修复反例和回归记录见 [历史修复记录](docs/superpowers/plans/2026-11-19-source-agent-repair.md)。
