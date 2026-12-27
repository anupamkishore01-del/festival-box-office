CREATE TABLE performances (
  id text PRIMARY KEY,
  title text NOT NULL,
  schedule text NOT NULL
);

CREATE TABLE holds (
  id uuid PRIMARY KEY,
  visitor uuid NOT NULL,
  performance_id text NOT NULL REFERENCES performances(id),
  request_key uuid NOT NULL,
  seat_ids text[] NOT NULL CHECK (cardinality(seat_ids) > 0),
  expires_at timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('held', 'released', 'booked')),
  UNIQUE (visitor, request_key)
);

CREATE UNIQUE INDEX one_open_hold_per_visitor ON holds(visitor) WHERE state = 'held';

CREATE TABLE seats (
  performance_id text NOT NULL REFERENCES performances(id),
  id text NOT NULL,
  section text NOT NULL,
  row_label text NOT NULL,
  position integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('standard', 'wheelchair', 'companion')),
  price_paise integer NOT NULL CHECK (price_paise >= 0),
  hold_id uuid REFERENCES holds(id),
  PRIMARY KEY (performance_id, id),
  UNIQUE (performance_id, row_label, position)
);

CREATE TABLE bookings (
  id uuid PRIMARY KEY,
  hold_id uuid NOT NULL UNIQUE REFERENCES holds(id),
  performance_id text NOT NULL REFERENCES performances(id),
  created_at timestamptz NOT NULL,
  total_paise integer NOT NULL CHECK (total_paise >= 0)
);

CREATE TABLE booking_seats (
  booking_id uuid NOT NULL REFERENCES bookings(id),
  performance_id text NOT NULL,
  seat_id text NOT NULL,
  price_paise integer NOT NULL,
  PRIMARY KEY (performance_id, seat_id),
  FOREIGN KEY (performance_id, seat_id) REFERENCES seats(performance_id, id)
);

