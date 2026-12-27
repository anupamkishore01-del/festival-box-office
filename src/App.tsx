import { useEffect, useRef, useState } from "react";
import {
  money,
  nearbyAlternative,
  venue,
  type Hold,
  type Performance,
  type Receipt,
  type Seat,
} from "../shared/domain";
import { ApiError, readSaved, request, save } from "./api";
import { Seats } from "./Seats";

type HoldAttempt = {
  performanceId: string;
  seatIds: string[];
  requestKey: string;
};
const holdKey = "festival.pending-hold";
const confirmKey = "festival.pending-confirmation";

function HoldTimer({ hold, uncertain }: { hold: Hold; uncertain: boolean }) {
  const [seconds, setSeconds] = useState(() =>
    Math.max(
      0,
      Math.ceil(
        (Date.parse(hold.expiresAt) - Date.parse(hold.serverNow)) / 1000,
      ),
    ),
  );
  useEffect(() => {
    const remaining = Date.parse(hold.expiresAt) - Date.parse(hold.serverNow);
    const deadline = performance.now() + remaining;
    const update = () =>
      setSeconds(Math.max(0, Math.ceil((deadline - performance.now()) / 1000)));
    update();
    const interval = window.setInterval(update, 250);
    return () => window.clearInterval(interval);
  }, [hold]);

  const minutes = Math.floor(seconds / 60);
  const warning = uncertain
    ? "Confirmation outcome unknown. Retry to retrieve the result."
    : seconds === 0
      ? "The local timer has reached zero. You can check with the box office."
      : seconds <= 10
        ? "About ten seconds or less remain on your hold."
        : seconds <= 30
          ? "About thirty seconds or less remain on your hold."
          : "";
  return (
    <div className="timer">
      <div>
        <span>Hold time remaining</span>
        <strong role="timer" aria-label="Hold time remaining" aria-live="off">
          {minutes}:{String(seconds % 60).padStart(2, "0")}
        </strong>
      </div>
      <p role="status" aria-atomic="true">
        {warning}
      </p>
    </div>
  );
}

export function App() {
  const [shows, setShows] = useState<Performance[]>([]);
  const [showId, setShowId] = useState("");
  const [seats, setSeats] = useState<Seat[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [view, setView] = useState<"map" | "list">("map");
  const [hold, setHold] = useState<Hold | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [attempt, setAttempt] = useState<HoldAttempt | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [visibleFeedback, setVisibleFeedback] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [problem, setProblem] = useState("");
  const [focusRequest, setFocusRequest] = useState<{ id: string } | null>(null);
  const [loadVersion, setLoadVersion] = useState(0);
  const [mapVersion, setMapVersion] = useState(0);
  const primary = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const receiptHeading = useRef<HTMLHeadingElement>(null);
  const focusPrimary = useRef(false);
  const previousShow = useRef("");
  const show = shows.find((item) => item.id === showId);
  const selectedSeats = (seats ?? []).filter((seat) =>
    selected.includes(seat.id),
  );
  const chosen = hold?.seatIds ?? selected;
  const total = selectedSeats.reduce((sum, seat) => sum + seat.pricePaise, 0);

  useEffect(() => {
    const onChange = () => setOffline(!navigator.onLine);
    window.addEventListener("online", onChange);
    window.addEventListener("offline", onChange);
    return () => {
      window.removeEventListener("online", onChange);
      window.removeEventListener("offline", onChange);
    };
  }, []);

  useEffect(() => {
    let live = true;
    setProblem("");
    async function initialize() {
      try {
        // The first response establishes the visitor cookie for all subsequent requests.
        const performances = await request<Performance[]>("/performances");
        const current = await request<Hold | null>("/hold");
        if (!live) return;
        const pendingConfirm = readSaved<Hold>(confirmKey);
        const pendingHold = readSaved<HoldAttempt>(holdKey);
        const restored = current ?? pendingConfirm;
        if (pendingConfirm && pendingConfirm.id !== restored?.id)
          save(confirmKey, null);
        setShows(performances);
        setInitialized(true);
        setShowId(
          restored?.performanceId ??
            pendingHold?.performanceId ??
            performances[0]?.id ??
            "",
        );
        setHold(restored);
        setUncertain(
          Boolean(pendingConfirm && pendingConfirm.id === restored?.id),
        );
        setAttempt(restored ? null : pendingHold);
        setSelected(restored?.seatIds ?? pendingHold?.seatIds ?? []);
        if (restored) {
          save(holdKey, null);
          setMessage(
            pendingConfirm
              ? "A confirmation can be retried."
              : "Your hold was restored.",
          );
        }
      } catch (error) {
        if (live) setProblem((error as Error).message);
      }
    }
    void initialize();
    return () => {
      live = false;
    };
  }, [loadVersion]);

  useEffect(() => {
    if (!showId) return;
    const controller = new AbortController();
    if (previousShow.current !== showId) setSeats(null);
    previousShow.current = showId;
    void request<Seat[]>(`/performances/${showId}/availability`, {
      signal: controller.signal,
    })
      .then(setSeats)
      .catch((error: Error) => {
        if (!controller.signal.aborted) setProblem(error.message);
      });
    return () => controller.abort();
  }, [showId, mapVersion]);

  useEffect(() => {
    if (!busy && focusPrimary.current) {
      focusPrimary.current = false;
      primary.current?.focus();
    }
  }, [busy, hold]);

  useEffect(() => {
    if (receipt) receiptHeading.current?.focus();
  }, [receipt]);

  function changePerformance(next: string) {
    if (next === showId || hold || attempt) return;
    setSeats(null);
    setVisibleFeedback(false);
    setSelected([]);
    setProblem("");
    setReceipt(null);
    setFocusRequest(null);
    setShowId(next);
    setMessage(
      `${shows.find((item) => item.id === next)?.title ?? "Performance"} selected. Seat selection cleared.`,
    );
  }

  function suggestion(target: Seat, updated: Seat[], remaining: string[]) {
    const alternative = nearbyAlternative(updated, target, [
      ...remaining,
      target.id,
    ]);
    return {
      alternative,
      text: alternative
        ? ` Try nearby seat ${alternative.id} at ${money(alternative.pricePaise)}.`
        : "",
    };
  }

  function activate(seat: Seat) {
    if (hold || busy || attempt || receipt) return;
    setProblem("");
    setVisibleFeedback(
      seat.status !== "available" ||
        (!selected.includes(seat.id) && selected.length === 8),
    );
    if (seat.status !== "available") {
      setMessage(
        `Seat ${seat.id} is unavailable.${suggestion(seat, seats ?? [], selected).text}`,
      );
      return;
    }
    const removing = selected.includes(seat.id);
    if (!removing && selected.length === 8) {
      setMessage("You can select up to eight seats.");
      return;
    }
    const next = removing
      ? selected.filter((id) => id !== seat.id)
      : [...selected, seat.id];
    setSelected(next);
    const nextTotal = (seats ?? [])
      .filter((item) => next.includes(item.id))
      .reduce((sum, item) => sum + item.pricePaise, 0);
    setMessage(
      `Seat ${seat.id} ${removing ? "removed" : "selected"}. ${next.length} ${next.length === 1 ? "seat" : "seats"}, ${money(nextTotal)}.`,
    );
  }

  async function startHold() {
    if (!chosen.length || !showId || busy || offline) return;
    setVisibleFeedback(false);
    const pending = attempt ?? {
      performanceId: showId,
      seatIds: chosen,
      requestKey: crypto.randomUUID(),
    };
    setBusy(true);
    setProblem("");
    setAttempt(pending);
    save(holdKey, pending);
    try {
      const result = await request<Hold>("/holds", {
        method: "POST",
        body: JSON.stringify(pending),
      });
      setHold(result);
      setAttempt(null);
      save(holdKey, null);
      setMessage(
        `Seats ${result.seatIds.join(", ")} held. Confirm your reservation.`,
      );
      focusPrimary.current = true;
      setMapVersion((version) => version + 1);
    } catch (error) {
      const failure = error as ApiError;
      if (failure.code === "unavailable") {
        setAttempt(null);
        save(holdKey, null);
        const remaining = selected.filter(
          (id) => !failure.seatIds.includes(id),
        );
        const previous = seats ?? [];
        const fallback = previous.map((seat) =>
          failure.seatIds.includes(seat.id)
            ? { ...seat, status: "held" as const }
            : seat,
        );
        const updated = await request<Seat[]>(
          `/performances/${showId}/availability`,
        ).catch(() => fallback);
        const target = previous.find((seat) => seat.id === failure.seatIds[0]);
        const alternative = target
          ? suggestion(target, updated, remaining)
          : { alternative: undefined, text: "" };
        setSeats(updated);
        setSelected(remaining);
        setVisibleFeedback(true);
        setMessage(
          `Seat ${failure.seatIds.join(", ")} is unavailable. No seats were held.${alternative.text}`,
        );
        setFocusRequest({
          id:
            alternative.alternative?.id ??
            updated.find((seat) => seat.status === "available")?.id ??
            "",
        });
      } else if (failure.code === "active") {
        setAttempt(null);
        save(holdKey, null);
        setProblem(failure.message);
        setLoadVersion((version) => version + 1);
        setMapVersion((version) => version + 1);
      } else {
        if (failure.code !== "network" && failure.code !== "server") {
          setAttempt(null);
          save(holdKey, null);
        }
        setProblem(failure.message);
        focusPrimary.current = true;
      }
    } finally {
      setBusy(false);
    }
  }

  async function finish(confirm: boolean) {
    if (!hold || busy || offline) return;
    setBusy(true);
    setProblem("");
    if (confirm) save(confirmKey, hold);
    try {
      if (confirm) {
        const result = await request<Receipt>(`/holds/${hold.id}/confirm`, {
          method: "POST",
        });
        setReceipt(result);
        setMessage(
          `Reservation confirmed for seats ${result.seatIds.join(", ")}.`,
        );
      } else {
        await request(`/holds/${hold.id}`, { method: "DELETE" });
        setMessage("Hold released. Choose seats or change performance.");
        heading.current?.focus();
      }
      clearHold();
    } catch (error) {
      const failure = error as ApiError;
      if (failure.code === "expired" || failure.code === "hold") {
        clearHold();
        setMessage(failure.message);
        heading.current?.focus();
      } else {
        if (confirm) setUncertain(true);
        setProblem(failure.message);
        focusPrimary.current = true;
      }
    } finally {
      setBusy(false);
    }
  }

  function clearHold() {
    setHold(null);
    setUncertain(false);
    setSelected([]);
    save(confirmKey, null);
    setMapVersion((version) => version + 1);
  }

  function retryAvailability() {
    setProblem("");
    if (showId) setMapVersion((version) => version + 1);
    else setLoadVersion((version) => version + 1);
  }

  return (
    <div className="shell">
      <header className="masthead">
        <div className="brand">
          <span className="flower" aria-hidden="true">
            ✳
          </span>{" "}
          {venue.festival}
        </div>
        <span>Festival Box Office</span>
      </header>
      <main>
        <div className="intro">
          <div>
            <p className="venue">{venue.name}</p>
            <h1>{show?.title ?? "Festival Box Office"}</h1>
            {show && <p className="schedule">{show.schedule}</p>}
          </div>
          <div className="performance-control">
            <label htmlFor="performance">Change performance</label>
            <select
              id="performance"
              value={showId}
              disabled={!shows.length || busy || Boolean(hold || attempt)}
              onChange={(event) => changePerformance(event.target.value)}
            >
              {!shows.length && <option value="">Select a performance</option>}
              {shows.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </select>
          </div>
        </div>
        <p
          className={visibleFeedback ? "notice" : "sr-only"}
          role="status"
          aria-atomic="true"
          data-testid="booking-status"
        >
          {message}
        </p>
        {offline && (
          <p className="notice" role="alert">
            You are offline. Reconnect to hold or confirm seats.
          </p>
        )}
        {problem && (
          <p className="notice" role="alert">
            {problem}
          </p>
        )}
        <div className="workspace">
          <section className="plan" aria-labelledby="seating-heading">
            <div className="plan-heading">
              <h2 id="seating-heading" ref={heading} tabIndex={-1}>
                Choose seats
              </h2>
              <div
                className="view-switch"
                role="group"
                aria-label="Seating view"
              >
                <button
                  type="button"
                  aria-pressed={view === "map"}
                  onClick={() => setView("map")}
                >
                  Map
                </button>
                <button
                  type="button"
                  aria-pressed={view === "list"}
                  onClick={() => setView("list")}
                >
                  List
                </button>
              </div>
            </div>
            {seats ? (
              <>
                <p id="grid-instructions" className="instructions">
                  {view === "map"
                    ? "Tab into the map. Use arrow keys to move, then Enter or Space to select."
                    : "Search by seat, section or status. Tab to results and press Enter or Space to select."}
                </p>
                <ul className="legend" aria-label="Seat legend">
                  <li>
                    <span aria-hidden="true">□</span> Available
                  </li>
                  <li>
                    <span aria-hidden="true">✓</span> Selected
                  </li>
                  <li>
                    <span aria-hidden="true">◷</span> Held
                  </li>
                  <li>
                    <span aria-hidden="true">×</span> Booked
                  </li>
                  <li>
                    <span aria-hidden="true">♿</span> Wheelchair
                  </li>
                  <li>
                    <span aria-hidden="true">+</span> Companion
                  </li>
                </ul>
                <Seats
                  key={showId}
                  seats={seats}
                  selected={selected}
                  locked={Boolean(hold || busy || attempt || receipt)}
                  view={view}
                  activate={activate}
                  focusRequest={focusRequest}
                  fallbackFocus={() => heading.current?.focus()}
                />
              </>
            ) : problem ? (
              <button
                type="button"
                className="secondary"
                onClick={retryAvailability}
              >
                Retry loading seats
              </button>
            ) : (
              <p role="status">
                {initialized && !show
                  ? "No performances are available."
                  : "Loading seating…"}
              </p>
            )}
          </section>
          <section className="receipt" aria-labelledby="receipt-title">
            <p className="ticket-label">Local reservation</p>
            {receipt ? (
              <>
                <h2 id="receipt-title" tabIndex={-1} ref={receiptHeading}>
                  Reservation confirmed
                </h2>
                <p>
                  {show?.title} · {receipt.seatIds.join(", ")}
                </p>
                <p className="reference">
                  Booking reference <code>{receipt.id}</code>
                </p>
                <div className="total">
                  <span>Total</span>
                  <strong>{money(receipt.totalPaise)}</strong>
                </div>
                <button
                  className="secondary"
                  type="button"
                  onClick={() => {
                    setReceipt(null);
                    heading.current?.focus();
                  }}
                >
                  Back to seats
                </button>
              </>
            ) : (
              <>
                <h2 id="receipt-title">Your seats</h2>
                {chosen.length ? (
                  <ul className="chosen">
                    {chosen.map((id) => {
                      const seat = selectedSeats.find((item) => item.id === id);
                      return (
                        <li key={id}>
                          <strong>{id}</strong>
                          <span>{seat?.section}</span>
                          <span>{seat ? money(seat.pricePaise) : ""}</span>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="empty">
                    Select up to eight seats to see them here.
                  </p>
                )}
                <div className="total">
                  <span>Total</span>
                  <strong>
                    {chosen.length && !seats ? "Loading…" : money(total)}
                  </strong>
                </div>
                {hold && <HoldTimer hold={hold} uncertain={uncertain} />}
                <button
                  type="button"
                  className="primary"
                  ref={primary}
                  disabled={offline || busy || (!hold && !chosen.length)}
                  onClick={() => void (hold ? finish(true) : startHold())}
                >
                  {busy
                    ? "Contacting box office…"
                    : hold
                      ? uncertain
                        ? "Retry confirmation"
                        : "Confirm reservation"
                      : attempt
                        ? "Retry hold"
                        : "Hold seats"}
                </button>
                {hold && !uncertain && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || offline}
                    onClick={() => void finish(false)}
                  >
                    Release hold
                  </button>
                )}
                {hold && (
                  <p className="simulation">
                    Simulated reservation. No payment is collected.
                  </p>
                )}
              </>
            )}
          </section>
        </div>
      </main>
      <footer>
        {venue.festival}
        <span>{venue.name}</span>
      </footer>
    </div>
  );
}
