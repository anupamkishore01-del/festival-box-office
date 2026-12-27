import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import axe from "axe-core";
import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";
import type { Hold, Receipt } from "../shared/domain";
import { bookedRows, clearReservations, testDatabase } from "./database";
import { pool } from "../server/db";

async function accessibilityViolations(page: Page) {
  await page.addScriptTag({ content: axe.source });
  return page.evaluate(
    async () =>
      (await (window as Window & { axe?: typeof axe }).axe!.run()).violations,
  );
}

const db = testDatabase("festival_e2e");
const show = "paper-monsoon";

const seat = (page: Page, id: string) =>
  page.getByRole("button", { name: new RegExp(`^Seat ${id},`) });

async function tabTo(page: Page, target: Locator) {
  for (let index = 0; index < 30; index++) {
    if (await target.evaluate((element) => element === document.activeElement))
      return;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

async function keyboardActivate(page: Page, target: Locator) {
  await tabTo(page, target);
  await page.keyboard.press("Enter");
}

async function seatsReady(page: Page) {
  await expect(
    page.getByRole("grid", { name: "Auditorium seats" }),
  ).toBeVisible();
}

async function holdOn(api: APIRequestContext, ids: string[]) {
  return api.post("/api/holds", {
    data: { performanceId: show, seatIds: ids, requestKey: randomUUID() },
  });
}

test.beforeEach(async () => {
  await clearReservations(db);
});
test.afterAll(async () => {
  await Promise.all([db.end(), pool.end()]);
});

test("keyboard selection, conflict recovery, mobile booking, real names and live updates", async ({
  browser,
}, info) => {
  const mobile = await browser.newContext({
    viewport: { width: 360, height: 800 },
    isMobile: true,
    hasTouch: true,
  });
  const rival = await browser.newContext();
  const page = await mobile.newPage();
  await page.goto("/");
  await seatsReady(page);
  await expect(
    page.getByText("Select up to eight seats to see them here."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Hold seats" })).toBeDisabled();
  const wide = await rival.newPage();
  await wide.goto("/");
  await seatsReady(wide);
  await wide.screenshot({
    path: info.outputPath("seat-map-desktop.png"),
    fullPage: true,
  });
  expect(await accessibilityViolations(wide)).toEqual([]);
  expect(await seat(page, "A1").getAttribute("aria-label")).toBe(
    "Seat A1, Orchestra, wheelchair location, ₹450, Available",
  );
  await expect(seat(page, "A2")).toHaveAccessibleName(
    "Seat A2, Orchestra, companion seat, ₹450, Available",
  );
  await expect(seat(page, "A2")).toHaveAttribute("tabindex", "-1");

  await tabTo(page, seat(page, "A1"));
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(seat(page, "A3")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.getByTestId("booking-status")).toHaveAttribute(
    "role",
    "status",
  );
  await expect(page.getByTestId("booking-status")).toHaveText(
    "Seat A3 selected. 1 seat, ₹450.",
  );
  expect((await holdOn(rival.request, ["A3"])).status()).toBe(201);
  await keyboardActivate(
    page,
    page.getByRole("button", { name: "Hold seats" }),
  );
  await expect(seat(page, "A4")).toBeFocused();
  await expect(page.getByTestId("booking-status")).toBeVisible();
  await page.screenshot({
    path: info.outputPath("conflict-focus-mobile.png"),
    fullPage: true,
  });
  await expect(page.getByTestId("booking-status")).toContainText(
    "No seats were held. Try nearby seat A4 at ₹450.",
  );
  await expect(seat(page, "A3")).toHaveAccessibleName(
    "Seat A3, Orchestra, ₹450, Held by another visitor",
  );
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowRight");
  await expect(seat(page, "A5")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.locator(".total")).toContainText("₹900");

  await keyboardActivate(page, page.getByRole("button", { name: "List" }));
  await expect(page.locator(".total")).toContainText("₹900");
  await tabTo(page, page.getByRole("searchbox", { name: "Search seats" }));
  await page.keyboard.type("A4");
  await expect(
    page.getByRole("status").filter({ hasText: "1 seat found" }),
  ).toBeVisible();
  await expect(seat(page, "A4")).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.screenshot({
    path: info.outputPath("seat-list-mobile.png"),
    fullPage: true,
  });

  await keyboardActivate(
    page,
    page.getByRole("button", { name: "Hold seats" }),
  );
  await expect(
    page.getByRole("button", { name: "Confirm reservation" }),
  ).toBeFocused();
  await expect(page.getByRole("timer")).toHaveAttribute("aria-live", "off");
  await page.reload();
  await expect(page.getByTestId("booking-status")).toContainText(
    "Your hold was restored",
  );
  await keyboardActivate(
    page,
    page.getByRole("button", { name: "Confirm reservation" }),
  );
  await expect(
    page.getByRole("heading", { name: "Reservation confirmed" }),
  ).toBeFocused();
  await expect(page.getByTestId("booking-status")).toContainText(
    "Reservation confirmed for seats A4, A5",
  );
  await page.screenshot({
    path: info.outputPath("receipt-mobile.png"),
    fullPage: true,
  });
  expect(await bookedRows(db)).toEqual(
    ["A4", "A5"].map((seat_id) => ({
      performance_id: show,
      seat_id,
      price_paise: 45000,
    })),
  );
  await mobile.close();
  await rival.close();
});

test("competing browser sessions and a lost confirmation response", async ({
  browser,
}, info) => {
  const left = await browser.newContext();
  const right = await browser.newContext();
  const groups = [
    ["A3", "A4"],
    ["A4", "A5"],
  ];
  await Promise.all([
    left.request.get("/api/performances"),
    right.request.get("/api/performances"),
  ]);
  const responses = await Promise.all([
    holdOn(left.request, groups[0]),
    holdOn(right.request, groups[1]),
  ]);
  expect(responses.map((response) => response.status()).sort()).toEqual([
    201, 409,
  ]);
  const won = responses[0].status() === 201 ? 0 : 1;
  const lost = 1 - won;
  const winner: Hold = await responses[won].json();
  const rivalBody = await responses[lost].json();
  expect(rivalBody).toMatchObject({ seatIds: ["A4"] });
  const winningContext = won === 0 ? left : right;
  const losingContext = won === 0 ? right : left;
  const page = await winningContext.newPage();
  await page.goto("/");
  await expect(page.getByTestId("booking-status")).toContainText(
    "Your hold was restored",
  );
  const foreign = await losingContext.request.post(
    `/api/holds/${winner.id}/confirm`,
  );
  expect(foreign.status()).toBe(404);
  let committed!: Receipt;
  const confirmRoute = `**/api/holds/${winner.id}/confirm`;
  await page.route(
    confirmRoute,
    async (route) => {
      const response = await route.fetch();
      committed = await response.json();
      await route.abort();
    },
    { times: 1 },
  );
  await keyboardActivate(
    page,
    page.getByRole("button", { name: "Confirm reservation" }),
  );
  await expect(
    page.getByRole("button", { name: "Retry confirmation" }),
  ).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Reservation confirmed" }),
  ).toHaveCount(0);
  await page.reload();
  await keyboardActivate(
    page,
    page.getByRole("button", { name: "Retry confirmation" }),
  );
  await expect(
    page.getByRole("heading", { name: "Reservation confirmed" }),
  ).toBeVisible();
  await expect(page.getByText(committed.id)).toBeVisible();
  const finalSeats = await bookedRows(db);
  expect(finalSeats.map((row) => row.seat_id)).toEqual(groups[won]);
  expect((await db.query("SELECT id FROM bookings")).rows).toEqual([
    { id: committed.id },
  ]);
  await writeFile(
    info.outputPath("competing-requests.json"),
    JSON.stringify(
      {
        requests: responses.map((response, index) => ({
          visitor: index === 0 ? "left" : "right",
          seats: groups[index],
          status: response.status(),
          ...(index === won ? { holdId: winner.id } : { response: rivalBody }),
        })),
        foreignConfirmation: foreign.status(),
        firstConfirmation:
          "Committed in PostgreSQL; response dropped by Playwright",
        retryReceipt: committed,
        databaseBookingSeats: finalSeats,
      },
      null,
      2,
    ),
  );
  await left.close();
  await right.close();
});

test("loading, request error, offline recovery, performance change and sold-out section", async ({
  browser,
}, info) => {
  const context = await browser.newContext({
    viewport: { width: 360, height: 780 },
  });
  const page = await context.newPage();
  let failAvailability!: () => void;
  const blocked = new Promise<void>((resolve) => {
    failAvailability = resolve;
  });
  await page.route(
    "**/availability",
    async (route) => {
      await blocked;
      await route.fulfill({
        status: 503,
        json: {
          code: "server",
          message: "Seat availability is temporarily unavailable.",
        },
      });
    },
    { times: 1 },
  );
  await page.goto("/");
  await expect(
    page.getByRole("status").filter({ hasText: "Loading seating" }),
  ).toBeVisible();
  failAvailability();
  await expect(page.getByRole("alert")).toContainText(
    "Seat availability is temporarily unavailable.",
  );
  await keyboardActivate(
    page,
    page.getByRole("button", { name: "Retry loading seats" }),
  );
  await seatsReady(page);
  await tabTo(page, seat(page, "A1"));
  await page.keyboard.press("Enter");
  await context.setOffline(true);
  await expect(page.getByRole("alert")).toContainText("You are offline");
  await expect(page.getByRole("button", { name: "Hold seats" })).toBeDisabled();
  await context.setOffline(false);
  await expect(page.getByRole("button", { name: "Hold seats" })).toBeEnabled();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByLabel("Change performance")).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "After the Bell" }),
  ).toBeVisible();
  await expect(page.locator(".total")).toContainText("₹0");
  await expect(page.getByTestId("booking-status")).toContainText(
    "Seat selection cleared",
  );

  for (const row of ["F", "G"]) {
    const response = await context.request.post("/api/holds", {
      data: {
        performanceId: "after-the-bell",
        requestKey: randomUUID(),
        seatIds: Array.from({ length: 8 }, (_, index) => row + (index + 1)),
      },
    });
    expect(response.status()).toBe(201);
    const held: Hold = await response.json();
    expect(
      (await context.request.post(`/api/holds/${held.id}/confirm`)).status(),
    ).toBe(200);
  }
  await page.reload();
  // The default performance on a fresh page is Paper Monsoon.
  await seatsReady(page);
  await tabTo(page, page.getByLabel("Change performance"));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("rowgroup", { name: "Gallery" })).toContainText(
    "Sold out",
  );
  await expect(seat(page, "F1")).toHaveAccessibleName(
    "Seat F1, Gallery, ₹180, Booked",
  );
  await page.screenshot({
    path: info.outputPath("gallery-sold-out.png"),
    fullPage: true,
  });
  expect(await bookedRows(db)).toHaveLength(16);
  await context.close();
});

test("server accepts a valid hold after the browser countdown reaches zero", async ({
  page,
}, info) => {
  await page.clock.install();
  await page.goto("/");
  await seatsReady(page);
  await tabTo(page, seat(page, "A1"));
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space");
  await keyboardActivate(
    page,
    page.getByRole("button", { name: "Hold seats" }),
  );
  await expect(page.getByRole("timer")).toHaveText(/^[12]:/);
  await page.clock.fastForward(95_000);
  await expect(
    page.getByRole("status").filter({ hasText: "About thirty seconds" }),
  ).toBeVisible();
  await page.clock.fastForward(16_000);
  await expect(
    page.getByRole("status").filter({ hasText: "About ten seconds" }),
  ).toBeVisible();
  await page.clock.fastForward(15_000);
  await expect(page.getByRole("timer")).toHaveText("0:00");
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "The local timer has reached zero" }),
  ).toBeVisible();
  await page.screenshot({
    path: info.outputPath("browser-countdown-zero.png"),
    fullPage: true,
  });
  await keyboardActivate(
    page,
    page.getByRole("button", { name: "Confirm reservation" }),
  );
  await expect(
    page.getByRole("heading", { name: "Reservation confirmed" }),
  ).toBeFocused();
  expect(await bookedRows(db)).toEqual([
    { performance_id: show, seat_id: "A3", price_paise: 45000 },
  ]);
});
