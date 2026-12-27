# Festival Box Office

A local reservation demo for the fictional Marigold Arts Festival. Pick a performance, choose seats in the map or list, hold them for two minutes, and confirm a simulated reservation.

![Paper Monsoon seat map in Chromium](docs/media/seat-map-desktop.png)

## Run locally

Install Node.js 22.12 or later and Docker with Compose. Extract the ZIP, then open a terminal in `festival-box-office`. For a path containing spaces in PowerShell, use `Set-Location -LiteralPath 'C:\path with spaces\festival-box-office'`.

```powershell
npm ci
docker compose up -d --wait db
npm run demo
```

Open [the local demo](http://127.0.0.1:5173). After setup, `npm run demo` applies migrations, seeds the performances, and serves the Vite UI and API together. The Compose database listens on loopback port 55432. With an existing local PostgreSQL 17 instance, create a database and set `DATABASE_URL` before starting the demo. See [.env.example](.env.example) for the defaults.

## Try it with a keyboard

1. Open a fresh tab. **Paper Monsoon** starts at the Banyan Auditorium seat map. Press **Tab** until **A1** is focused, then **Right** twice for **A3**. Press **Space** to select it. Move right to **A4** and press **Enter**. The receipt should show ₹900.
2. Tab around to **List**, activate it, and search for `A4`. The result stays selected and the receipt still shows ₹900. Tab to **Hold seats** and press **Enter**.
3. Refresh to see the active hold restored. Tab to **Confirm reservation** and press **Enter**. Focus moves to the confirmed receipt and the box office displays a booking reference. While a hold is active, use **Release hold** before changing performance.
4. To reproduce conflict focus recovery and the 360px keyboard booking, run the first Playwright scenario in [the evidence guide](docs/evidence.md).

## How the reservation works

```mermaid
flowchart LR
    UI["React map, list and receipt"] -->|"same-origin JSON and visitor cookie"| API["Express API"]
    API -->|"ordered seat locks and expiry check"| PG["PostgreSQL holds, seats and bookings"]
    PG -->|"expiry or committed receipt"| API
    API -->|"server time, conflicts or receipt"| UI
```

- [shared/domain.ts](shared/domain.ts) defines the venue, stage-facing rows, center aisle, accessibility locations and integer-paise prices for Orchestra, Mezzanine and Gallery.
- [server/booking.ts](server/booking.ts) takes seat locks in ID order. It checks the entire group under those locks before assigning a hold. Confirmation verifies the visitor and checks database time after obtaining the locks.
- The browser retains the hold request key while an outcome is uncertain. The session cookie restores an active hold after a refresh. A repeat confirmation of the same hold returns the existing receipt, even after the original expiry.

To personalize the demo, change the festival or venue name and the section labels in [shared/domain.ts](shared/domain.ts). Restart `npm run demo` to reseed the labels. The keyboard test expects the original exact section names and prices, so update its accessible-name assertions in [tests/box-office.spec.ts](tests/box-office.spec.ts) to match. If changing row IDs or seat counts, use a fresh database to avoid mixing the new layout with existing booking history. Run the checks below and repeat the keyboard walkthrough.

## Checks

```powershell
npm run format:check
npm run build
npm test
npx playwright install chromium
npm run test:e2e
```

The tests use the same PostgreSQL server in dedicated `festival_integration` and `festival_e2e` schemas and reset reservations inside those schemas. The GitHub Actions workflow installs dependencies, starts Compose, and runs the same checks. `npm run db:setup` applies migrations and seed data independently.

This demo uses a passwordless loopback Compose database, an opaque visitor cookie, simulated reservations, and no payment or identity service. The client displays an availability snapshot and the API arbitrates races. Expired hold records remain in PostgreSQL, while expired seats can be held again immediately. Availability can be refreshed by reloading the page. See [evidence and interview walkthroughs](docs/evidence.md) for screenshots, actual outcomes, and verification limits.
