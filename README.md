# Tesla Employee Valet

A pair of mobile-first web surfaces for the Tesla HQ campus valet service:
employees track their car in real time, valet attendants run the outbound and
return legs. Built as a single **Next.js (App Router) + TypeScript +
Tailwind** project, backed by a **real SQLite database** (better-sqlite3).
Data persists across server restarts in `valet.db`, which is created and
seeded automatically the first time the server runs.

> **Note for the live interview:** the original brief says an in-memory store
> is fine and "no database" — under a 50-minute clock, in-memory is the right
> call. This repo uses SQLite because it was rebuilt as a learning exercise
> in doing the concurrency properly at the database level.

---

## 1. How to run it

**Prerequisites:** Node 20 or newer (`node --version` to check).

```bash
# 1. unzip and enter the folder
unzip tesla-valet-sqlite.zip
cd tesla-valet

# 2. install dependencies (also compiles better-sqlite3's native module)
npm install

# 3. start the dev server
npm run dev
```

Then open:

| URL | View |
|---|---|
| http://localhost:3000 | **Employee view** — Alex Rivera (`emp_001`), read-only |
| http://localhost:3000/attendant?as=att_1 | **Attendant view** — as attendant `att_1` |
| http://localhost:3000/attendant?as=att_2 | Same view, second attendant (open in a second tab to test races) |

Other commands:

```bash
npm test          # run all 23 tests (state machine, races, API routes)
npm run build     # production compile check
npm run start     # serve the production build (after npm run build)
```

**Resetting data:** stop the server and delete `valet.db` (plus `valet.db-wal`
/ `valet.db-shm` if present). It reseeds on next start. Tests use a separate
throwaway `test-valet.db` and never touch your dev data.

---

## 2. Try the full workflow (2 minutes)

1. Open the **attendant tab** (`/attendant?as=att_1`). In the scan field,
   paste `car_001` and press **Scan** → an outbound event is created.
2. Press **Claim event**, then **Park here** (allow location, or it falls
   back to a default lot coordinate with a notice).
3. Open the **employee tab** (`/`) → you'll see the live status, the parked
   GPS location with a Maps link, and the **event QR** with its `evt_…` id.
4. Copy that `evt_…` id, go back to the attendant tab, paste it into the scan
   field → the return leg opens (`return_requested`).
5. Press **Claim return**, then **Mark delivered at entrance** → completed.
   The employee tab moves the event into "Past events."

### Reproducing the three required races

Open `/attendant?as=att_1` and `/attendant?as=att_2` in two tabs.

1. **Start race** — paste `car_001` and scan in both tabs. One tab creates
   the event; the other gets a red conflict banner *and* loads the existing
   event so it can keep working.
2. **Outbound claim race** — with the same pending event loaded in both
   tabs, press **Claim event** in both. One succeeds; the other sees
   "Already claimed by att_1" and its card flips to the waiting state.
3. **Return claim race** — after parking, paste the `evt_…` id in both tabs
   (both scans succeed — scanning is idempotent), then press **Claim return**
   in both. One winner, one explained 409.

---

## 3. What the app does

### Employee view (`/`)
Read-only tracking for the logged-in employee (hardcoded as Alex Rivera,
`emp_001`, per the brief — employees never create events):

- Their registered cars, each with any active event (status + timestamps)
- Polls every 2.5s so status updates live as the valet works
- Once parked: the GPS location with an "Open in Maps" link
- For any non-terminal event: the **event QR** (rendered with
  `qrcode.react`, encoding exactly the event id) to show at pickup
- A per-event history trail and a "Past events" list

### Attendant view (`/attendant?as=att_N`)
The attendant's identity comes from the `?as=` query param, so two tabs with
different values simulate two concurrent attendants:

- **One scan input, two QR types** — pastes starting with `car_` start/load
  an outbound event; pastes starting with `evt_` load an existing event and
  route to outbound or return actions based on its status
- **Manual lookup fallback** — license plate + employee ID when a QR is
  unreadable
- **Outbound actions** — see car + owner, claim (exclusive), park with
  `navigator.geolocation.getCurrentPosition`
- **Return actions** — claim return (exclusive), mark delivered
- A color-coded **leg banner** (blue = outbound, orange = return) so it is
  always obvious which leg the attendant is on
- Every 409 shows a red banner explaining what happened, and the card
  resyncs to server truth so the attendant can recover

---

## 4. Event lifecycle

```
[car QR scan] → pending → claimed → parked → return_requested → return_claimed → completed
                   └────────┴─→ cancelled (optional, from pending/claimed only)
```

Terminal statuses: `completed`, `cancelled`. A car may never have two
non-terminal events at once.

**Documented design decision** (the brief leaves this open): scanning the
event QR while the event is `parked` **is** the "employee is ready to leave"
signal — it transitions `parked → return_requested`. A second scan of the
same QR is **idempotent** (no error): both attendants land on the claim
screen and race on **Claim return** instead. This keeps exactly one conflict
point per leg, mirroring the outbound flow.

---

## 5. How concurrency is handled

All business logic lives in `lib/store.ts`; route handlers are thin
wrappers. Exclusive claims are enforced with **atomic conditional UPDATEs**
— the guard and the write are one indivisible SQL statement:

```sql
UPDATE events SET status = 'claimed', attendant_id = ?
WHERE id = ? AND status = 'pending'
```

The database serializes writes: the first attendant's UPDATE matches 1 row;
the second attendant's UPDATE matches 0 rows (status is no longer
`pending`). `changes === 0` means you lost → **HTTP 409** with a payload of
`{ error, message, event }`. The `event` field carries the server's current
truth, so the losing tab resyncs immediately and shows recovery UI instead
of a stale button. This is the same pattern used against production
Postgres/MySQL.

Two extra database-level safety nets:

- A **partial unique index** (`one_active_event_per_car`) makes it
  physically impossible to insert two live events for the same car — the
  start race is enforced by the schema itself, even if application code had
  a bug.
- `startEvent` runs its check + insert inside a **transaction**.

---

## 6. API reference

| Method & path | Purpose |
|---|---|
| `GET  /api/cars?employeeId=` | Employee's cars, each with `activeEvent` attached |
| `GET  /api/cars/:id` | Resolve a car QR → car + owner + active event |
| `GET  /api/events?employeeId=` | All events for an employee (history included) |
| `GET  /api/events/:id` | Resolve an event QR → event + car + owner |
| `POST /api/events` `{carId}` | Start outbound (409 + existing event if one is active) |
| `POST /api/events/:id/claim` `{attendantId}` | Exclusive outbound claim (409 on loss) |
| `POST /api/events/:id/park` `{attendantId, location}` | Record GPS, `claimed → parked` (403 if not your claim) |
| `POST /api/events/:id/return-request` | Event-QR scan on a parked event (idempotent) |
| `POST /api/events/:id/return-claim` `{attendantId}` | Exclusive return claim (409 on loss) |
| `POST /api/events/:id/deliver` `{attendantId}` | `return_claimed → completed` (403 if not your claim) |
| `POST /api/events/:id/cancel` `{attendantId}` | Optional, from pending/claimed only |
| `POST /api/lookup` `{plate, employeeId}` | Manual fallback when a QR is unreadable |

Every error response has the same shape: `{ error, message, event? }`.

---

## 7. Project structure

```
lib/
  types.ts             # domain model: Status, Car, Employee, ValetEvent, ApiError
  db.ts                # SQLite connection, schema (incl. unique-index invariant), seed
  store.ts             # the state machine in SQL — the ONLY code that mutates data
  api.ts               # StoreError → JSON response helper
app/
  page.tsx             # Employee view (/)
  attendant/page.tsx   # Attendant view (/attendant?as=att_N)
  api/…                # thin route handlers (one file per action)
components/
  status.tsx           # StatusBadge, Timeline, LegBanner, timeAgo
tests/
  setup.ts             # points tests at a throwaway test-valet.db
  store.test.ts        # state machine + the 3 required races (14 tests)
  api.test.ts          # same races over real Request/Response objects (9 tests)
```

## 8. Seed data

- **Employees:** `emp_001` Alex Rivera, `emp_002` Priya Shah
- **Cars:** `car_001` (Model 3, plate TSLA-001, Alex), `car_002` (Model Y,
  TSLA-002, Alex), `car_003` (Model S, TSLA-003, Priya)

## 9. Known trade-offs

- Geolocation falls back to a fixed lot coordinate if the browser denies
  permission, with a visible notice — the demo never blocks.
- Attendant identity via `?as=` is trust-based; real auth is out of scope.
- The employee view polls; WebSockets/SSE would be the production upgrade.
- Data persists in `valet.db`; delete the file to reset to seed data.
