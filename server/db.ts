import "dotenv/config";
import pg from "pg";
import { readFile, readdir } from "node:fs/promises";
import { performances, venue } from "../shared/domain";

export const pool = new pg.Pool({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://festival@127.0.0.1:55432/festival",
});

export async function transaction<T>(
  db: pg.Pool,
  work: (client: pg.PoolClient) => Promise<T>,
) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function setupDatabase(db: pg.Pool) {
  await transaction(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(4576213)");
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)",
    );
    const directory = new URL("../db/migrations/", import.meta.url);
    const files = (await readdir(directory))
      .filter((file) => file.endsWith(".sql"))
      .sort();
    for (const file of files) {
      const result = await client.query(
        "SELECT 1 FROM schema_migrations WHERE name = $1",
        [file],
      );
      if (result.rowCount) continue;
      await client.query(await readFile(new URL(file, directory), "utf8"));
      await client.query("INSERT INTO schema_migrations VALUES ($1)", [file]);
    }
    for (const performance of performances) {
      await client.query(
        "INSERT INTO performances VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET title = excluded.title, schedule = excluded.schedule",
        [performance.id, performance.title, performance.schedule],
      );
      for (const section of venue.sections) {
        for (const row of section.rows) {
          const pair = venue.accessiblePairs.find((item) => item.row === row);
          for (let position = 1; position <= venue.seatsPerRow; position++) {
            const kind =
              position === pair?.wheelchair
                ? "wheelchair"
                : position === pair?.companion
                  ? "companion"
                  : "standard";
            await client.query(
              `INSERT INTO seats (performance_id, id, section, row_label, position, kind, price_paise)
              VALUES ($1, $2, $3, $4, $5, $6, $7)
              ON CONFLICT (performance_id, id) DO UPDATE SET section = excluded.section,
                kind = excluded.kind, price_paise = excluded.price_paise`,
              [
                performance.id,
                row + position,
                section.name,
                row,
                position,
                kind,
                section.pricePaise,
              ],
            );
          }
        }
      }
    }
  });
}
