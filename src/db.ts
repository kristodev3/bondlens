import pg from "pg";
import { env } from "./config.js";

export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  max: 10,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
});

// An idle connection dropped by the server (restart, network loss) emits "error" on
// the pool, which would crash the process if unhandled. The pool discards that client.
pool.on("error", (err) => {
  process.stderr.write(`idle database connection error: ${err.message}\n`);
});

export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let releaseError: Error | undefined;
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackErr) {
      // A connection that cannot roll back is discarded instead of returned to the pool.
      releaseError = rollbackErr instanceof Error ? rollbackErr : new Error(String(rollbackErr));
    }
    throw err;
  } finally {
    client.release(releaseError);
  }
}

/** Formats an embedding as a pgvector literal, e.g. "[0.1,0.2]". */
export function toVector(values: readonly number[]): string {
  return `[${values.join(",")}]`;
}
