import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { Hold, Receipt, Seat } from "../shared/domain";
import { transaction } from "./db";

export class BookingError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public seatIds: string[] = [],
  ) {
    super(message);
  }
}

type HoldRow = {
  id: string;
  performance_id: string;
  seat_ids: string[];
  expires_at: Date;
  state: "held" | "released" | "booked";
};

export type Clock = (db: pg.Pool | pg.PoolClient) => Promise<Date>;

const databaseClock: Clock = async (db) =>
  (await db.query<{ now: Date }>("SELECT clock_timestamp() AS now")).rows[0]
    .now;

function publicHold(row: HoldRow, now: Date): Hold {
  return {
    id: row.id,
    performanceId: row.performance_id,
    seatIds: row.seat_ids,
    expiresAt: row.expires_at.toISOString(),
    serverNow: now.toISOString(),
  };
}

export function bookingService(
  db: pg.Pool,
  clock: Clock = databaseClock,
  holdMs = 120_000,
) {
  async function lockVisitor(client: pg.PoolClient, visitor: string) {
    // Parallel requests from one cookie must agree on the active hold and retry key.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [visitor],
    );
  }

  async function lockSeats(
    client: pg.PoolClient,
    performanceId: string,
    seatIds: string[],
  ) {
    return client.query<{
      id: string;
      price_paise: number;
      hold_id: string | null;
    }>(
      `SELECT id, price_paise, hold_id FROM seats
       WHERE performance_id = $1 AND id = ANY($2::text[])
       ORDER BY id FOR UPDATE`,
      [performanceId, seatIds],
    );
  }

  async function readReceipt(
    client: pg.PoolClient,
    hold: HoldRow,
  ): Promise<Receipt> {
    const {
      rows: [booking],
    } = await client.query<{ id: string; total_paise: number }>(
      "SELECT id, total_paise FROM bookings WHERE hold_id = $1",
      [hold.id],
    );
    return {
      id: booking.id,
      performanceId: hold.performance_id,
      seatIds: hold.seat_ids,
      totalPaise: booking.total_paise,
    };
  }

  return {
    async performances() {
      const result = await db.query(
        "SELECT id, title, schedule FROM performances ORDER BY id DESC",
      );
      return result.rows;
    },

    async availability(performanceId: string, visitor: string) {
      const now = await clock(db);
      const { rows } = await db.query<Seat>(
        `SELECT s.id, s.section, s.row_label AS row, s.position, s.kind,
           s.price_paise AS "pricePaise",
           CASE WHEN bs.seat_id IS NOT NULL THEN 'booked'
             WHEN h.state = 'held' AND h.expires_at > $2
             THEN CASE WHEN h.visitor = $3 THEN 'yours' ELSE 'held' END
             ELSE 'available' END AS status
         FROM seats s LEFT JOIN holds h ON h.id = s.hold_id
         LEFT JOIN booking_seats bs ON (bs.performance_id, bs.seat_id) = (s.performance_id, s.id)
         WHERE s.performance_id = $1 ORDER BY s.row_label, s.position`,
        [performanceId, now, visitor],
      );
      if (!rows.length)
        throw new BookingError(404, "performance", "Performance not found.");
      return rows;
    },

    async currentHold(visitor: string) {
      const now = await clock(db);
      const {
        rows: [hold],
      } = await db.query<HoldRow>(
        "SELECT * FROM holds WHERE visitor = $1 AND state = 'held' AND expires_at > $2",
        [visitor, now],
      );
      return hold ? publicHold(hold, now) : null;
    },

    async createHold(
      visitor: string,
      performanceId: string,
      inputSeats: string[],
      requestKey: string,
    ) {
      const seatIds = [...inputSeats].sort();
      return transaction(db, async (client) => {
        await lockVisitor(client, visitor);
        const {
          rows: [existing],
        } = await client.query<HoldRow>(
          "SELECT * FROM holds WHERE visitor = $1 AND request_key = $2",
          [visitor, requestKey],
        );
        if (existing) {
          if (
            existing.performance_id !== performanceId ||
            existing.seat_ids.join() !== seatIds.join()
          ) {
            throw new BookingError(
              409,
              "request_key",
              "This request key belongs to a different selection.",
            );
          }
          const now = await clock(client);
          if (existing.state !== "held" || existing.expires_at <= now) {
            throw new BookingError(
              409,
              "ended",
              "This hold has ended. Select seats again.",
            );
          }
          return publicHold(existing, now);
        }

        const locked = await lockSeats(client, performanceId, seatIds);
        if (locked.rowCount !== seatIds.length) {
          throw new BookingError(
            400,
            "seats",
            "One or more seats are outside this performance.",
          );
        }
        // Read time and current blockers after waiting for seat locks. A fresh SQL
        // statement sees the transaction that won the lock under READ COMMITTED.
        const now = await clock(client);
        await client.query(
          "UPDATE holds SET state = 'released' WHERE visitor = $1 AND state = 'held' AND expires_at <= $2",
          [visitor, now],
        );
        const active = await client.query(
          "SELECT 1 FROM holds WHERE visitor = $1 AND state = 'held'",
          [visitor],
        );
        if (active.rowCount)
          throw new BookingError(
            409,
            "active",
            "You already have an active hold.",
          );
        const blocked = await client.query<{ id: string }>(
          `SELECT s.id FROM seats s LEFT JOIN holds h ON h.id = s.hold_id
           LEFT JOIN booking_seats bs ON (bs.performance_id, bs.seat_id) = (s.performance_id, s.id)
           WHERE s.performance_id = $1 AND s.id = ANY($2::text[])
             AND (bs.seat_id IS NOT NULL OR (h.state = 'held' AND h.expires_at > $3))
           ORDER BY s.id`,
          [performanceId, seatIds, now],
        );
        if (blocked.rowCount) {
          throw new BookingError(
            409,
            "unavailable",
            "Some seats are no longer available.",
            blocked.rows.map((row) => row.id),
          );
        }
        const expiresAt = new Date(now.getTime() + holdMs);
        const id = randomUUID();
        const {
          rows: [hold],
        } = await client.query<HoldRow>(
          "INSERT INTO holds VALUES ($1, $2, $3, $4, $5, $6, 'held') RETURNING *",
          [id, visitor, performanceId, requestKey, seatIds, expiresAt],
        );
        await client.query(
          "UPDATE seats SET hold_id = $3 WHERE performance_id = $1 AND id = ANY($2::text[])",
          [performanceId, seatIds, id],
        );
        return publicHold(hold, now);
      });
    },

    async release(visitor: string, id: string) {
      await transaction(db, async (client) => {
        await lockVisitor(client, visitor);
        const result = await client.query(
          `UPDATE holds SET state = CASE WHEN state = 'held' THEN 'released' ELSE state END
           WHERE id = $1 AND visitor = $2`,
          [id, visitor],
        );
        if (!result.rowCount)
          throw new BookingError(404, "hold", "Hold not found.");
      });
    },

    async confirm(visitor: string, id: string) {
      return transaction(db, async (client) => {
        await lockVisitor(client, visitor);
        const {
          rows: [hold],
        } = await client.query<HoldRow>(
          "SELECT * FROM holds WHERE id = $1 AND visitor = $2 FOR UPDATE",
          [id, visitor],
        );
        if (!hold) throw new BookingError(404, "hold", "Hold not found.");
        if (hold.state === "booked") return readReceipt(client, hold);

        const locked = await lockSeats(
          client,
          hold.performance_id,
          hold.seat_ids,
        );
        const now = await clock(client);
        if (
          hold.state !== "held" ||
          hold.expires_at <= now ||
          locked.rowCount !== hold.seat_ids.length ||
          locked.rows.some((seat) => seat.hold_id !== id)
        ) {
          throw new BookingError(
            409,
            "expired",
            "This hold has ended. Select seats again.",
          );
        }
        const bookingId = randomUUID();
        const total = locked.rows.reduce(
          (sum, seat) => sum + seat.price_paise,
          0,
        );
        await client.query("INSERT INTO bookings VALUES ($1, $2, $3, $4, $5)", [
          bookingId,
          id,
          hold.performance_id,
          now,
          total,
        ]);
        await client.query(
          `INSERT INTO booking_seats (booking_id, performance_id, seat_id, price_paise)
           SELECT $1, performance_id, id, price_paise FROM seats
           WHERE performance_id = $2 AND id = ANY($3::text[])`,
          [bookingId, hold.performance_id, hold.seat_ids],
        );
        await client.query("UPDATE holds SET state = 'booked' WHERE id = $1", [
          id,
        ]);
        return readReceipt(client, hold);
      });
    },
  };
}
