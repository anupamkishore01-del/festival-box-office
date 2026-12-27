# Verification and interview walkthroughs

The inputs are fictional festival seats. The observed results are from Chromium, Node.js and PostgreSQL 17.12 running locally on Windows. No real booking or performance data was used. Playwright deliberately simulates a dropped response, an offline browser, a 503 response and a fast browser clock.

## Evidence ledger

| Input                                                                  | Command                                           | Expected behavior                                                                                                                                 | Observed result                                                                                                                                                 | Output                                                                                                                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Checkout with locked npm dependencies                                  | `npm run format:check`, `npm run build`           | Prettier check, TypeScript type check and Vite production build succeed                                                                           | All checks passed                                                                                                                                               | [Local check log](media/checks.txt)                                                                                                      |
| Two seeded performances                                                | `npm run demo`                                    | Local HTML, performances and availability load against PostgreSQL                                                                                 | Port 5173 returned HTTP 200 and listed Paper Monsoon and After the Bell                                                                                         | [Local check log](media/checks.txt), [desktop seat map](media/seat-map-desktop.png)                                                      |
| Groups A3/A4 and A4/A5 from independent visitors                       | `npm test`, `npm run test:e2e`                    | One full hold wins, one returns 409 on A4, and one booking persists after confirmation                                                            | Both suites asserted the winner's seat rows. The browser run also checked a foreign confirmation returned 404 and a dropped successful response was recoverable | [Competing requests and booking rows](media/competing-requests.json)                                                                     |
| Injected database clock at expiry minus 1 ms and at expiry             | `npm test`                                        | Valid immediately before expiry. At expiry, confirmation returns 409 and another visitor can acquire the seat while the old hold row still exists | Both boundary cases passed against PostgreSQL. The expired-confirm test asserted zero booked seat rows                                                          | [Local check log](media/checks.txt)                                                                                                      |
| Stale A3 map, 360px viewport, keyboard only                            | `npm run test:e2e -- -g "keyboard selection"`     | Focus recovers to a nearby same-price seat, the list and map stay in sync, and the refreshed hold can be confirmed                                | Focus moved to A4, A4/A5 remained ₹900 across views, and both booked seat rows were present                                                                     | [Conflict focus](media/conflict-focus-mobile.png), [mobile list](media/seat-list-mobile.png), [mobile receipt](media/receipt-mobile.png) |
| Accessible grid and list in Chromium                                   | `npm run test:e2e -- -g "keyboard selection"`     | Labels carry the kind, price and status, and status updates appear in a live region                                                               | Zero axe violations in the tested desktop map and mobile list. Accessible-name and live-region assertions passed                                                | [Local check log](media/checks.txt)                                                                                                      |
| Initial load, 503, offline, show change and 16 booked Gallery seats    | `npm run test:e2e -- -g "loading, request error"` | Loading and errors are visible, offline cannot confirm, changing shows clears the selection, and Gallery says Sold out                            | The UI assertions passed and PostgreSQL had 16 rows for the sold-out section                                                                                    | [Sold-out Gallery](media/gallery-sold-out.png)                                                                                           |
| Fast-forwarded browser countdown while database time advances normally | `npm run test:e2e -- -g "browser countdown"`      | A 30-second warning, 10-second warning and zero-time warning appear. The server still accepts a valid hold                                        | Countdown reached 0:00 before the server's expiry, and A3 was booked once                                                                                       | [Browser countdown](media/browser-countdown-zero.png)                                                                                    |

Playwright writes fresh screenshots and the trace JSON under `test-results/`. The linked files are captures from the local verification run. Docker was unavailable on the verification host. The same PostgreSQL checks ran with the native Windows PostgreSQL 17.12 binaries. The Compose startup command to verify on a Docker host is `docker compose up -d --wait db`. GitHub Actions has not run because delivery stays local.

## Frontend Developer Intern

Run `npm run test:e2e -- -g "keyboard selection"`. The first context opens at 360px and tabs into the map. Use Right twice from wheelchair location A1 to A3, then Space. The rival holds A3 after the first context has loaded availability. Tab to **Hold seats** and press Enter. The server declines the stale choice, the status region reports the conflict, and focus moves to nearby A4 at ₹450. From A4, select it, move right to A5 and select that too. Switch to List, search for A4, and inspect the selected label and ₹900 receipt. Hold the seats, refresh, and confirm with the keyboard.

### Manual screen-reader checklist

Axe and Playwright checked the Chromium accessibility tree and DOM. No screen reader was available for this run. To verify the spoken experience, use NVDA with Chrome or VoiceOver with Safari and repeat the workflow using the keyboard.

- Tab to the grid and listen for its name and operating instructions. If needed, enter focus or interaction mode. Confirm that A1 includes wheelchair location, A2 includes companion seat, and moving to A3 gives the seat, section, price and status.
- Select and deselect with Space and Enter. Listen for the updated count and total. Tab exits the grid from its single tab stop.
- Trigger the conflict. Confirm that focus and speech land on a useful available seat, then listen for the conflict and replacement suggestion.
- Let the hold enter each warning threshold and check that the warnings are spoken once each. Listen for no per-second announcements while the countdown changes.
- Switch to the list and search. Check the announced result count and selected state. Confirm a reservation and check the new heading and confirmation message. Repeat with the viewport at 360 CSS pixels.

### Possible resume bullets

- Built a React seating grid with roving keyboard focus, accessible seat names and a searchable list that shares the same selection and paise total.
- Verified keyboard-only booking and conflict focus recovery at 360px in Playwright, with zero axe violations on the checked desktop map and mobile list.

## Full Stack Developer Intern

Run `npm test` and `npm run test:e2e -- -g "competing browser"`. Open [the captured trace](media/competing-requests.json) and [the booking service](../server/booking.ts).

1. Two separate Chromium sessions submit overlapping groups. The UI establishes its opaque visitor cookie on the initial performances response. The API passes the cookie identity, performance ID, seat IDs and request key to the booking service.
2. Each transaction locks the requested seat rows by ID. The contender waits on the shared seat. After the first transaction commits, the contender reads current blockers in a new SQL statement and returns HTTP 409. Its non-overlapping seat remains available.
3. The losing visitor tries the winning hold's confirmation URL. The service looks up the hold by both visitor and ID and returns 404. The winner confirms, and PostgreSQL commits one booking and its two seat rows. Playwright drops the successful response. The UI keeps the request recoverable after refresh, and retry returns the same booking reference.
4. In Vitest, move the injected server clock to one millisecond before expiry and try a competing hold. It fails while the hold is valid. At the exact expiry, confirmation returns 409. Availability reports the seat free before cleanup, and the second visitor can acquire it.

### Possible resume bullets

- Implemented all-or-nothing group holds in PostgreSQL using ordered row locks, ownership checks and transaction-time expiry validation.
- Verified concurrent hold conflicts, exact expiry and idempotent confirmation over HTTP with Vitest and Playwright, including assertions on the resulting booking rows.

## Interview question

**What is authoritative when the timer in one browser disagrees with the server?**

PostgreSQL time at the confirmation check is authoritative. In [server/booking.ts](../server/booking.ts), confirmation finds the hold for the session visitor and locks its seats. It reads `clock_timestamp()` after any lock wait and requires `expires_at > now` and continued ownership of all seats for a new booking. At equality the hold has expired. If a previous confirmation already committed, the same visitor gets that existing receipt.

The browser in [src/App.tsx](../src/App.tsx) estimates the countdown from the server's `expiresAt` and `serverNow`, then advances it with its monotonic clock. Latency and tab scheduling can make that display differ from server time. At zero, the UI still allows the visitor to check by confirming. In Playwright, advancing only Chromium's clock to zero still produced a booking while the server hold was valid. The inverse boundary is covered by the injected server-clock test, which returns 409 exactly at expiry.
