# 鳄鱼信息台

按信源采集和浏览带标题与正文的文章。打开目录后可在信源详情展开清洗后的原文。

## 启动

使用 Node.js 24 和 PostgreSQL。在仓库根目录运行 `npm ci`，配置 `DATABASE_URL`，再运行 `npm run db:migrate` 和 `npm run dev`。另一个终端运行 `npm ci --prefix web` 和 `npm run dev --prefix web`。后端默认 3001，前端默认 5173。完整用法见 [README](README.md)。

## 代码入口

- `web/` 是独立的 React/Vite 应用，`src/server.ts` 启动 Fastify 后端和调度器。
- `src/workspace/articles.ts` 负责近期文章和公开刷新，`src/engine/` 与 `src/connectors/` 负责采集。接口契约集中在 `src/contracts/`。
- `sources/` 维护预配置目录。保留 `meta.sourceKey` 作为稳定键。

## 变更与验证

- 文章正文只做清洗和去重，保留原文及段落。只有简介或摘要的材料不要写进正文。
- 接入后默认暂停，启用后才进入调度。需要正文的信源以素材库中同一原文链接的 `body` 验收。预览和文章缓存的边界见 [正文核验](docs/HTTP_API.md#详情页读取与正文核验)。
- 后端运行 `npm run typecheck` 和 `npm run test:unit`。数据库集成测试用以 `_test` 或 `_ci` 结尾的专用库设置 `DATABASE_URL` 后运行 `npm run test:db`。
- 前端运行 `npm test --prefix web` 和 `npm run build --prefix web`。当前接口和运行边界见 [HTTP API](docs/HTTP_API.md) 与 [设计说明](docs/DESIGN.md)。
