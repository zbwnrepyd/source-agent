# 生产镜像：Node 24 原生 TS 类型擦除（无 tsc 构建、无 tsx），依赖只装运行时。
# Node 22.6+ 支持 --experimental-strip-types，Node 23+ 默认开启；tsconfig 用
# erasableSyntaxOnly 保证源码没有 enum/namespace 等不可擦除语法，故 node 可直接运行 .ts。
FROM node:24-slim

WORKDIR /app
ENV NODE_ENV=production

# 先装依赖（利用层缓存），再拷源码。
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY scripts ./scripts
COPY migrations ./migrations
COPY sources ./sources

EXPOSE 3001
CMD ["node", "src/server.ts"]
