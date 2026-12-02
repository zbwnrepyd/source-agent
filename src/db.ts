import postgres from "postgres";
import { config } from "./config.ts";

function numberType(oid: number) {
  return {
    to: oid,
    from: [oid],
    serialize: (x: number): string => String(x),
    parse: (x: string): number => Number(x),
  };
}

export const sql = postgres(config.databaseUrl, {
  max: Number(process.env["DATABASE_POOL_MAX"] ?? 10),
  idle_timeout: 600,
  connect_timeout: 10,
  onnotice: () => {},
  connection: { jit: "off" },
  types: {
    int8: numberType(20),
    numeric: numberType(1700),
  },
});

export type Sql = typeof sql;
export type Tx = import("postgres").TransactionSql;
export type Db = Sql | Tx;

export async function withCustomPlans<T>(fn: (db: Tx) => Promise<T>): Promise<T> {
  // postgres.js `begin` returns Promise<UnwrapPromiseArray<T>>; for a bare generic T the
  // conditional type does not reduce, so the resolved value needs an explicit cast.
  const result = await sql.begin(async (db) => {
    await db.unsafe("SET LOCAL plan_cache_mode = force_custom_plan");
    return fn(db as unknown as Tx);
  });
  return result as unknown as T;
}

export async function closeDb(): Promise<void> {
  await sql.end();
}

export function one<T>(rows: T[]): T | undefined {
  return rows[0];
}
