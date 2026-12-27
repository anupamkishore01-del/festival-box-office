export const venue = {
  festival: "Marigold Arts Festival",
  name: "The Banyan Auditorium",
  aisleAfter: 4,
  sections: [
    { name: "Orchestra", rows: ["A", "B", "C"], pricePaise: 45000 },
    { name: "Mezzanine", rows: ["D", "E"], pricePaise: 30000 },
    { name: "Gallery", rows: ["F", "G"], pricePaise: 18000 },
  ],
  seatsPerRow: 8,
  accessiblePairs: [
    { row: "A", wheelchair: 1, companion: 2 },
    { row: "D", wheelchair: 7, companion: 8 },
  ],
};

export const performances = [
  {
    id: "paper-monsoon",
    title: "Paper Monsoon",
    schedule: "Friday, 18 September 2026 · 6:30 pm",
  },
  {
    id: "after-the-bell",
    title: "After the Bell",
    schedule: "Saturday, 19 September 2026 · 4:00 pm",
  },
];

export type Performance = (typeof performances)[number];

export type Seat = {
  id: string;
  section: string;
  row: string;
  position: number;
  kind: "standard" | "wheelchair" | "companion";
  pricePaise: number;
  status: "available" | "held" | "booked" | "yours";
};

export type Hold = {
  id: string;
  performanceId: string;
  seatIds: string[];
  expiresAt: string;
  serverNow: string;
};

export type Receipt = {
  id: string;
  performanceId: string;
  seatIds: string[];
  totalPaise: number;
};

const rupees = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
});
export const money = (paise: number) => rupees.format(paise / 100);

export function nearbyAlternative(
  seats: Seat[],
  target: Seat,
  excluded: string[],
) {
  const distance = (seat: Seat) =>
    Math.abs(seat.row.charCodeAt(0) - target.row.charCodeAt(0)) * 3 +
    Math.abs(seat.position - target.position);
  return seats
    .filter(
      (seat) =>
        seat.status === "available" &&
        seat.pricePaise === target.pricePaise &&
        seat.kind === target.kind &&
        !excluded.includes(seat.id),
    )
    .sort(
      (left, right) =>
        distance(left) - distance(right) || left.id.localeCompare(right.id),
    )[0];
}
