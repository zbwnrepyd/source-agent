// 数据库测试必须先导入本模块；无数据库测试不导入。
// 确保测试连的是以 _test/_ci 结尾的库，避免误伤真实数据。
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

const url = process.env["DATABASE_URL"];
if (!url) {
  throw new Error("DATABASE_URL must be set for tests (db name must end with _test or _ci)");
}
const m = url.match(/\/([^/?]+)(?:\?|$)/);
const db = m?.[1] ?? "";
if (!db.endsWith("_test") && !db.endsWith("_ci")) {
  throw new Error(`test DATABASE_URL must end with _test or _ci (got "${db}")`);
}

// 若有迁移文件，测试前不自动执行；由各测试自行建表，避免隐式副作用。
export const migrationsDir = path.resolve(import.meta.dirname, "../migrations");
export function hasMigrations(): boolean {
  return existsSync(migrationsDir) && readdirSync(migrationsDir).some((file) => file.endsWith(".sql"));
}
