import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { sql, closeDb } from "../src/db.ts";

const dir = path.resolve(import.meta.dirname, "../migrations");
const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
for (const f of files) {
  const body = await readFile(path.join(dir, f), "utf8");
  await sql.unsafe(body);
  console.log(`applied ${f}`);
}
await closeDb();
