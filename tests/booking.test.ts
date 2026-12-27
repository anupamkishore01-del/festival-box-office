import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../server/api";
import { pool, setupDatabase } from "../server/db";
import { nearbyAlternative, type Seat } from "../shared/domain";
import {
  bookedRows,
  clearReservations,
  createTestSchema,
  testDatabase,
} from "./database";

let now = 0;
let server: Server | undefined;
let base = "";
const db = testDatabase("festival_integration");
const show = "paper-monsoon";

async function visitor() {
  const response = await fetch(base + "/performances");
  expect(response.status).toBe(200);
  const cookie = response.headers.get("set-cookie")!.split(";")[0];
  return (path: string, method = "GET", body?: object) =>
    fetch(base + path, {
      method,
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
}

const selection = (...seatIds: string[]) => ({
  performanceId: show,
  seatIds,
  requestKey: randomUUID(),
});

beforeAll(async () => {
  await createTestSchema("festival_integration");
  await setupDatabase(db);
  server = express()
    .use(createApi(db, async () => new Date(now), 60_000))
    .listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Expected a TCP listener");
  base = `http://127.0.0.1:${address.port}/api`;
});
beforeEach(async () => {
  now = Date.parse("2026-09-18T11:00:00.000Z");
  await clearReservations(db);
});
afterAll(async () => {
  if (server)
    await new Promise<void>((resolve, reject) =>
      server!.close((error) => (error ? reject(error) : resolve())),
    );
  await Promise.all([db.end(), pool.end()]);
});

describe("PostgreSQL-backed booking endpoints", () => {
  it("serializes overlapping groups, safely retries the winner and persists only its booking", async () => {
    const first = await visitor();
    const second = await visitor();
    const a = selection("A3", "A4");
    const b = selection("A4", "A5");
    const [left, right] = await Promise.all([
      first("/holds", "POST", a),
      second("/holds", "POST", b),
    ]);
    expect([left.status, right.status].sort()).toEqual([201, 409]);
    const leftWon = left.status === 201;
    const [winner, loser] = leftWon ? [first, second] : [second, first];
    const [winningRequest, losingRequest] = leftWon ? [a, b] : [b, a];
    const hold = await (leftWon ? left : right).json();
    expect(await (leftWon ? right : left).json()).toMatchObject({
      code: "unavailable",
      seatIds: ["A4"],
    });
    expect(
      await (await winner("/holds", "POST", winningRequest)).json(),
    ).toEqual(hold);
    expect(
      (await winner("/holds", "POST", { ...winningRequest, seatIds: ["A8"] }))
        .status,
    ).toBe(409);
    expect(await (await loser("/hold")).json()).toBeNull();
    expect((await loser(`/holds/${hold.id}/confirm`, "POST")).status).toBe(404);
    expect((await loser(`/holds/${hold.id}`, "DELETE")).status).toBe(404);
    expect(await bookedRows(db)).toEqual([]);
    const other = losingRequest.seatIds.find((seat) => seat !== "A4");
    expect(
      (await (await loser(`/performances/${show}/availability`)).json()).find(
        (seat: Seat) => seat.id === other,
      ).status,
    ).toBe("available");
    const droppedResponse = await winner(`/holds/${hold.id}/confirm`, "POST");
    expect(droppedResponse.status).toBe(200);
    await droppedResponse.body?.cancel();
    now += 90_000;
    const receipt = await (
      await winner(`/holds/${hold.id}/confirm`, "POST")
    ).json();
    expect(receipt).toMatchObject({
      seatIds: winningRequest.seatIds,
      totalPaise: 90000,
    });
    expect((await db.query("SELECT id FROM bookings")).rows).toEqual([
      { id: receipt.id },
    ]);
    expect(await bookedRows(db)).toEqual(
      winningRequest.seatIds.map((seat_id) => ({
        performance_id: show,
        seat_id,
        price_paise: 45000,
      })),
    );
  });

  it("rejects confirmation exactly at expiry and lets another visitor hold without cleanup", async () => {
    const first = await visitor();
    const second = await visitor();
    const hold = await (
      await first("/holds", "POST", selection("D3", "D4"))
    ).json();
    now = Date.parse(hold.expiresAt) - 1;
    expect((await second("/holds", "POST", selection("D4"))).status).toBe(409);
    expect(await (await first("/hold")).json()).toMatchObject({ id: hold.id });
    now += 1;
    const expired = await first(`/holds/${hold.id}/confirm`, "POST");
    expect(expired.status).toBe(409);
    expect(await expired.json()).toMatchObject({ code: "expired" });
    expect(await (await first("/hold")).json()).toBeNull();
    expect(
      (await db.query("SELECT state FROM holds WHERE id = $1", [hold.id])).rows,
    ).toEqual([{ state: "held" }]);
    const seats: Seat[] = await (
      await second(`/performances/${show}/availability`)
    ).json();
    expect(seats.find((seat) => seat.id === "D4")?.status).toBe("available");
    expect((await second("/holds", "POST", selection("D4"))).status).toBe(201);
    expect(await bookedRows(db)).toEqual([]);
  });

  it("confirms one millisecond before expiry and releases safely on a repeated request", async () => {
    const first = await visitor();
    const second = await visitor();
    const old = await (await first("/holds", "POST", selection("A3"))).json();
    expect((await first(`/holds/${old.id}`, "DELETE")).status).toBe(200);
    expect((await first(`/holds/${old.id}`, "DELETE")).status).toBe(200);
    expect((await first(`/holds/${old.id}/confirm`, "POST")).status).toBe(409);
    const current = await (
      await second("/holds", "POST", selection("A3"))
    ).json();
    now = Date.parse(current.expiresAt) - 1;
    expect((await second(`/holds/${current.id}/confirm`, "POST")).status).toBe(
      200,
    );
    expect(await bookedRows(db)).toEqual([
      { performance_id: show, seat_id: "A3", price_paise: 45000 },
    ]);
  });

  it("prefers an available seat of the same kind and band and excludes selected seats", async () => {
    const first = await visitor();
    const seats: Seat[] = await (
      await first(`/performances/${show}/availability`)
    ).json();
    const target = seats.find((seat) => seat.id === "A4")!;
    expect(nearbyAlternative(seats, target, ["A4", "A3"])?.id).toBe("A5");
    const wheelchair = seats.find((seat) => seat.id === "A1")!;
    expect(nearbyAlternative(seats, wheelchair, ["A1"])).toBeUndefined();
  });
});
