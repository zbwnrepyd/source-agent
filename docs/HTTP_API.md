# HTTP API

Fastify 提供 JSON API。管理工作台由独立前端交付，前端通过代理调用这些路由。

## 通用

- 成功：200（列表/读取）、201（创建）、204（无返回体）。
- 失败：`{ "error": string }`，4xx/5xx 对应状态码。

## 路由

| 方法 | 路径 | 请求体 | 返回 |
|---|---|---|---|
| GET | `/healthz` | - | `{ ok: true }` |
| GET | `/api/v1/sources` | - | `SourceRecord[]` |
| GET | `/api/v1/sources/:id` | - | `SourceRecord` 或 404 |
| POST | `/api/v1/sources` | `SourceInput` | 201 `SourceRecord` |
| PUT | `/api/v1/sources/:id` | `SourceInput` | `SourceRecord` |
| DELETE | `/api/v1/sources/:id` | - | 204 |
| POST | `/api/v1/sources/preview` | `SourceInput` | `PreviewResult`（试抓，不落库） |
| POST | `/api/v1/sources/:id/collect` | - | `CollectRunSummary` |
| POST | `/api/v1/sources/:id/pause` | - | 204 |
| POST | `/api/v1/sources/:id/resume` | - | 204 |
| GET | `/api/v1/items?source_id=&q=&limit=&cursor=` | - | `{ items: Item[], nextCursor: string|null }` |
| GET | `/api/v1/health` | - | `SourceHealth[]` |
| POST | `/api/ingest/items` | 外部条目 | 201（可选 INGEST_TOKEN 鉴权） |

### 工作台路由

| 方法 | 路径 | 请求体 | 返回 |
| --- | --- | --- | --- |
| GET | `/api/v1/workspace/sources` | - | `WorkspaceSource[]` |
| GET | `/api/v1/workspace/sources/:key/articles` | - | `WorkspaceArticles` |
| POST | `/api/v1/workspace/sources/:key/articles/refresh` | - | `WorkspaceArticles` |
| POST | `/api/v1/workspace/sources/:key/import` | - | `{ sourceId }` |
| POST | `/api/v1/workspace/sources/:key/preview` | - | `PreviewResult` |
| PATCH | `/api/v1/workspace/sources/:key` | 可选 `description`、`group`、`intervalMinutes` | `WorkspaceSource` |
| GET | `/api/v1/workspace/evidence?item_id=` | - | `EvidenceNote[]` |
| POST / PUT | `/api/v1/workspace/evidence` / `/api/v1/workspace/evidence/:id` | `EvidenceInput` | `EvidenceNote` |
| DELETE | `/api/v1/workspace/evidence/:id` | - | 204，已关联决策时 409 |
| GET | `/api/v1/workspace/decisions` | - | `DecisionCase[]` |
| POST / PUT | `/api/v1/workspace/decisions` / `/api/v1/workspace/decisions/:id` | `DecisionInput` | `DecisionCase` |

工作台类型定义在 `src/contracts/workspace.ts`。目录键 `key` 用于浏览、预览、添加和编辑信源，添加后保持稳定。采集记录 ID `sourceId` 用于采集、启停和筛选入库素材，为 `null` 时仍可浏览和刷新符合条件的公开信源。从目录首次添加会复制预置配置，并关闭自动采集。重复添加直接返回现有 `sourceId`。要更新已接入信源的连接器配置，用 `PUT /api/v1/sources/:id` 提交合并后的完整 `SourceInput`，保留原来的名称、类型、元数据、间隔和启用状态等字段。

`contentKind` 表示信源的阅读类型，`article` 提供文章入口，`program` 提供节目链接与简介。`material` 是展示文案。目录的 `hasArticles` 表示按详情页的正文判断规则已有文章可读。

文章刷新只写按目录键保存的阅读缓存。文章页合并该缓存和已有正文的入库素材。证据关联入库素材，决策至少关联两份不同原始材料的证据。包含已记证据的信源删除请求返回 409。

### 近期文章

- GET 读取已有的文章缓存和入库正文。文章按发布时间从近到远排序，缺少发布时间的排在最后。同一信源内按链接去重，最多返回 12 篇。
- `articles[]` 的基础字段为 `url`、`title`、`body` 和可为 `null` 的 `publishedAt`。`body` 是清洗后的原文纯文本，保留段落换行。翻译就绪时，文章和素材条目都包含可选的 `translation: { title, body }`，其中是简体中文标题和正文。
- `checkedAt` 记录文章刷新检查时间，首次检查前为 `null`。`message` 是可向用户展示的状态，正常时可为 `null`。成功响应中的空数组表示当前无可展示正文。
- `canRefresh=true` 表示可主动读取公开的 RSS、网页列表或 JSON 来源。POST 保存近期文章和检查结果，必要时额外读取最多 6 个原文详情页。读取失败时返回此前文章与状态信息。该路由不启用定时采集，也不调用付费回退。
- 不存在的信源返回 404。仅提供节目链接或简介、需要已有授权或只能接收推送的信源，页面会依据 `canRefresh` 和 `message` 展示实际状态。

### 详情页读取与正文核验

- RSS、网页列表和 JSON 连接器先读取入口给出的字段，如标题、日期、链接、简介或正文。`detail.maxFetches` 是每个信源在一轮采集中的详情页尝试上限，省略时为 `0`。
- 已配置 `detail` 且有额度时，采集器会按需为候选补标题、日期或简介。为了补这些字段拿到完整 HTML 时，它会复用同一页面提取缺失的正文。只缺正文的候选会跳过详情请求。
- GetLatka 的预置用 `detail.summarySelector: "meta[name=description]"` 补简介，并将 `detail.maxFetches` 设为 `6`。已有简介的候选不会通过补简介规则触发读取。要用原页的标题或日期触发，先核对站点的字段和取值。
- 两个预览接口都读取入口候选。验证正文入库时，对启用的信源调用 `POST /api/v1/sources/:id/collect`，检查返回的 `error`，再通过 `GET /api/v1/items?source_id=...` 查找同一篇样本。按原文链接核对 `body` 有可读正文。入库条数只说明条目已保存，文章刷新结果属于阅读缓存。
- 修改连接器配置后，下一轮按首次回填范围读取。同源同标识的条目再次出现时可以补写正文。超出回填范围或已从入口移除的文章需要按原文链接另行补采。现有条目 API 提供查询，重复推送会跳过已存在的同源条目。

## MCP

- 端点：`POST /mcp`（无状态 Streamable HTTP，每请求独立协议对象；GET/DELETE 返回 405）。
- 工具：`source_upsert` / `source_list` / `source_get` / `source_preview` / `source_collect` / `source_pause` / `source_resume` / `ingest_items`。
- 输出条目在工具结果里标注 `untrusted_external_data`。

## 行为边界

- 请求形状使用共享契约 `src/contracts/inputs.ts`；信源另校验支持的配置键、必要地址和部分值约束。
- 输入错误返回 400，更新不存在信源返回 404，采集中编辑/删除该源返回 409。单进程同源重复 collect 在摘要中返回 `error: "busy"`，不会增加失败计数。
- collect 的 HTTP 返回值仍是摘要，调用方需检查 error；MCP 对摘要中的错误设置 isError。mp_account 尚未实现，会明确报错并进入失败退避。
- 更新 kind/config 会重置游标和采集状态；修改名称、meta、tier、间隔或 enabled 保留游标。已有条目不删除。
- 推送批次全成或全败。条目 URL 必须是 HTTP(S)，publishedAt 若提供需是带时区的有效 ISO 时间。
- limit 为 1–200 整数。可选 `q` 在标题和摘要中做不区分大小写的字面匹配。翻页时保持信源与关键词参数，并原样传回不透明的 `nextCursor`。
- `ingest_items` 是已有条目的查询工具，写入通过 HTTP `/api/ingest/items`。预览不写业务条目，但付费读取可能产生费用并保存回执。
- 本服务只支持单采集进程；暂停和断开客户端连接不承诺取消已在途的采集。

## 类型

见 `src/engine/collector.ts`（SourceInput / PreviewResult / CollectRunSummary / SourceHealth / ListItemsResult）、`src/contracts/connector.ts`（SourceRecord / Candidate）、`src/contracts/item.ts`（Item）。
