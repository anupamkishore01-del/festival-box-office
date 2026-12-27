import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { money, venue, type Seat } from "../shared/domain";

const kindNames = {
  standard: "",
  wheelchair: "wheelchair location",
  companion: "companion seat",
};

function statusLabel(seat: Seat, selected: boolean) {
  if (seat.status === "yours") return "Held by you";
  if (selected) return "Selected";
  if (seat.status === "held") return "Held by another visitor";
  return seat.status === "booked" ? "Booked" : "Available";
}

function mark(seat: Seat, selected: boolean) {
  if (seat.status === "booked") return "×";
  if (seat.status === "held") return "◷";
  if (selected || seat.status === "yours") return "✓";
  if (seat.kind === "wheelchair") return "♿";
  if (seat.kind === "companion") return "+";
  return "";
}

type Props = {
  seats: Seat[];
  selected: string[];
  locked: boolean;
  view: "map" | "list";
  activate: (seat: Seat) => void;
  focusRequest: { id: string } | null;
  fallbackFocus: () => void;
};

export function Seats({
  seats,
  selected,
  locked,
  view,
  activate,
  focusRequest,
  fallbackFocus,
}: Props) {
  const [cursor, setCursor] = useState("");
  const [query, setQuery] = useState("");
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const handledFocus = useRef<typeof focusRequest>(null);
  const words = query.trim().toLowerCase().split(/\s+/);
  const matches = seats.filter((seat) =>
    words.every((word) =>
      [
        seat.id,
        seat.section,
        kindNames[seat.kind],
        statusLabel(seat, selected.includes(seat.id)),
      ]
        .join(" ")
        .toLowerCase()
        .includes(word),
    ),
  );
  const firstAvailable = seats.find((seat) => seat.status === "available");
  const tabSeat = seats.some((seat) => seat.id === cursor)
    ? cursor
    : (firstAvailable ?? seats[0])?.id;

  useEffect(() => {
    if (!focusRequest || handledFocus.current === focusRequest) return;
    handledFocus.current = focusRequest;
    const button = buttons.current.get(focusRequest.id);
    if (button) button.focus();
    else fallbackFocus();
  }, [focusRequest, fallbackFocus]);

  function move(event: KeyboardEvent<HTMLButtonElement>, seat: Seat) {
    const offsets: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    const offset = offsets[event.key];
    if (!offset) return;
    event.preventDefault();
    const rows = venue.sections.flatMap((section) => section.rows);
    const row = rows[rows.indexOf(seat.row) + offset[0]];
    const target = seats.find(
      (candidate) =>
        candidate.row === row &&
        candidate.position === seat.position + offset[1],
    );
    if (target) buttons.current.get(target.id)?.focus();
  }

  function seatButton(seat: Seat, map: boolean) {
    const isSelected =
      selected.includes(seat.id) &&
      (seat.status === "available" || seat.status === "yours");
    const state = statusLabel(seat, isSelected);
    const description = [
      `Seat ${seat.id}`,
      seat.section,
      kindNames[seat.kind],
      money(seat.pricePaise),
      state,
    ]
      .filter(Boolean)
      .join(", ");
    const disabled = locked || seat.status !== "available";
    return (
      <button
        ref={(node) => {
          if (node) buttons.current.set(seat.id, node);
          else buttons.current.delete(seat.id);
        }}
        className={map ? "seat" : "list-seat"}
        type="button"
        data-state={isSelected ? "selected" : seat.status}
        tabIndex={map && tabSeat !== seat.id ? -1 : 0}
        aria-label={description}
        aria-pressed={isSelected}
        aria-disabled={disabled}
        onFocus={() => setCursor(seat.id)}
        onKeyDown={map ? (event) => move(event, seat) : undefined}
        onClick={() => activate(seat)}
      >
        {map ? (
          <span aria-hidden="true">
            {mark(seat, isSelected)}
            {isSelected || seat.status !== "available" ? "" : seat.position}
          </span>
        ) : (
          <>
            <strong>{seat.id}</strong>
            <span>
              {seat.section}
              {kindNames[seat.kind] && ` · ${kindNames[seat.kind]}`}
            </span>
            <span>{money(seat.pricePaise)}</span>
            <span>
              {mark(seat, isSelected)} {state}
            </span>
          </>
        )}
      </button>
    );
  }

  if (view === "list")
    return (
      <div className="list-view">
        <label htmlFor="seat-search">Search seats</label>
        <input
          id="seat-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Seat, section or status"
        />
        <p role="status">
          {matches.length} {matches.length === 1 ? "seat" : "seats"} found
        </p>
        {matches.length ? (
          <ul className="seat-list">
            {matches.map((seat) => (
              <li key={seat.id}>{seatButton(seat, false)}</li>
            ))}
          </ul>
        ) : (
          <p>No seats match your search.</p>
        )}
      </div>
    );

  return (
    <>
      <div className="stage" aria-label="Front of auditorium">
        Stage
      </div>
      <div
        className="map"
        role="grid"
        aria-label="Auditorium seats"
        aria-describedby="grid-instructions"
      >
        {venue.sections.map((section) => {
          const group = seats.filter((seat) => seat.section === section.name);
          if (!group.length) return null;
          const soldOut = group.every((seat) => seat.status === "booked");
          return (
            <div
              key={section.name}
              role="rowgroup"
              aria-label={section.name}
              className="section"
            >
              <div className="section-label" role="row">
                <div role="gridcell" aria-colspan={venue.seatsPerRow + 1}>
                  <strong>{section.name}</strong>
                  <span>
                    {money(section.pricePaise)}
                    {soldOut ? " · Sold out" : ""}
                  </span>
                </div>
              </div>
              {section.rows.map((row) => (
                <div
                  role="row"
                  className="seat-row"
                  key={row}
                  style={
                    {
                      "--seat-count": venue.seatsPerRow,
                    } as React.CSSProperties
                  }
                >
                  <span role="rowheader" aria-label={`Row ${row}`}>
                    {row}
                  </span>
                  {group
                    .filter((seat) => seat.row === row)
                    .map((seat) => (
                      <div
                        role="gridcell"
                        key={seat.id}
                        className={
                          seat.position === venue.aisleAfter + 1
                            ? "across-aisle"
                            : undefined
                        }
                      >
                        {seatButton(seat, true)}
                      </div>
                    ))}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </>
  );
}
