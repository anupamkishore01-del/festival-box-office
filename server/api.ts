import { randomUUID } from "node:crypto";
import express, {
  type Request,
  type Response,
  type NextFunction,
} from "express";
import type pg from "pg";
import { BookingError, bookingService, type Clock } from "./booking";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cookieName = "festival_visitor";

export function createApi(db: pg.Pool, clock?: Clock, holdMs?: number) {
  const router = express.Router();
  const bookings = bookingService(db, clock, holdMs);

  router.use("/api", express.json({ limit: "8kb" }), (req, res, next) => {
    const cookie = req.headers.cookie
      ?.split(";")
      .map((item) => item.trim())
      .find((item) => item.startsWith(cookieName + "="))
      ?.slice(cookieName.length + 1);
    const visitor =
      cookie && uuid.test(cookie) ? cookie.toLowerCase() : randomUUID();
    if (visitor !== cookie) {
      res.cookie(cookieName, visitor, {
        httpOnly: true,
        sameSite: "strict",
        path: "/",
      });
    }
    res.locals.visitor = visitor;
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  function route(
    run: (req: Request, visitor: string) => Promise<unknown>,
    status = 200,
  ) {
    return (req: Request, res: Response, next: NextFunction) => {
      void run(req, res.locals.visitor).then(
        (value) => res.status(status).json(value),
        next,
      );
    };
  }

  function holdId(req: Request) {
    if (!uuid.test(req.params.id))
      throw new BookingError(404, "hold", "Hold not found.");
    return req.params.id;
  }

  router.get(
    "/api/performances",
    route(() => bookings.performances()),
  );
  router.get(
    "/api/performances/:id/availability",
    route((req, visitor) => bookings.availability(req.params.id, visitor)),
  );
  router.get(
    "/api/hold",
    route((_req, visitor) => bookings.currentHold(visitor)),
  );
  router.post(
    "/api/holds",
    route(async (req, visitor) => {
      const { performanceId, seatIds, requestKey } = req.body ?? {};
      if (
        typeof performanceId !== "string" ||
        !/^[a-z0-9-]{1,60}$/.test(performanceId) ||
        typeof requestKey !== "string" ||
        !uuid.test(requestKey) ||
        !Array.isArray(seatIds) ||
        seatIds.length < 1 ||
        seatIds.length > 8 ||
        new Set(seatIds).size !== seatIds.length ||
        !seatIds.every(
          (seat) => typeof seat === "string" && /^[A-Z][0-9]{1,2}$/.test(seat),
        )
      ) {
        throw new BookingError(
          400,
          "input",
          "Choose one to eight distinct seats and provide a request key.",
        );
      }
      return bookings.createHold(visitor, performanceId, seatIds, requestKey);
    }, 201),
  );
  router.delete(
    "/api/holds/:id",
    route(async (req, visitor) => {
      await bookings.release(visitor, holdId(req));
      return { released: true };
    }),
  );
  router.post(
    "/api/holds/:id/confirm",
    route(async (req, visitor) => bookings.confirm(visitor, holdId(req))),
  );
  router.use("/api", (_req, res) =>
    res.status(404).json({ code: "route", message: "Endpoint not found." }),
  );
  router.use(
    (error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      if (error instanceof BookingError) {
        res.status(error.status).json({
          code: error.code,
          message: error.message,
          seatIds: error.seatIds,
        });
        return;
      }
      if (
        error instanceof SyntaxError &&
        "status" in error &&
        error.status === 400
      ) {
        res.status(400).json({ code: "input", message: "Send valid JSON." });
        return;
      }
      console.error(error);
      res.status(500).json({
        code: "server",
        message: "The box office could not complete the request. Try again.",
      });
    },
  );
  return router;
}
