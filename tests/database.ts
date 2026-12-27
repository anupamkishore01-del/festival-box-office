import pg from "pg";
import { pool } from "../server/db";

export function testDatabase(schema: "festival_integration" | "festival_e2e") {
  return new pg.Pool({
    connectionString:
      process.env.DATABASE_URL ??
      "postgresql://festival@127.0.0.1:55432/festival",
    options: `-c search_path=${schema}`,
  });
}

export async function createTestSchema(
  schema: "festival_integration" | "festival_e2e",
) {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
}

export async function clearReservations(db: pg.Pool) {
  await db.query(`BEGIN;
    DELETE FROM booking_seats;
    DELETE FROM bookings;
    UPDATE seats SET hold_id = NULL WHERE hold_id IS NOT NULL;
    DELETE FROM holds;
    COMMIT;`);
}

export async function bookedRows(db: pg.Pool) {
  const result = await db.query<{
    performance_id: string;
    seat_id: string;
    price_paise: number;
  }>(
    "SELECT performance_id, seat_id, price_paise FROM booking_seats ORDER BY performance_id, seat_id",
  );
  return result.rows;
}
