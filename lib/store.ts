// lib/store.ts
//
// All business logic, now backed by a REAL database (SQLite).
//
// THE CONCURRENCY STORY CHANGED with the move from in-memory to a database.
// In-memory, safety came from "no await between check and write". With a DB,
// the equivalent — SELECT status, then UPDATE — would reopen the race window.
// So claims are now single ATOMIC CONDITIONAL UPDATES:
//
//     UPDATE events SET status='claimed', attendant_id=?
//     WHERE id=? AND status='pending'
//
// The WHERE clause is the guard and the SET is the write, executed as one
// indivisible statement by the database. If two attendants race, the DB
// serializes them: the first UPDATE matches 1 row; the second matches 0
// rows (status is no longer 'pending'), and 0 changes = you lost = 409.
// This is the same pattern you'd use in production Postgres/MySQL.

import { sqlite } from "./db";
import { Car, Employee, GeoPoint, Status, ValetEvent } from "./types";

export class StoreError extends Error {
  constructor(
    public httpStatus: number,
    public code: string,
    message: string,
    public event?: ValetEvent,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Row mapping
// ---------------------------------------------------------------------------

interface EventRow {
  id: string;
  car_id: string;
  employee_id: string;
  status: Status;
  attendant_id: string | null;
  return_attendant_id: string | null;
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  created_at: string;
  updated_at: string;
}

function toEvent(row: EventRow): ValetEvent {
  const history = sqlite
    .prepare("SELECT status, at, by FROM event_history WHERE event_id = ? ORDER BY id")
    .all(row.id) as { status: Status; at: string; by: string | null }[];
  return {
    id: row.id,
    carId: row.car_id,
    employeeId: row.employee_id,
    status: row.status,
    attendantId: row.attendant_id,
    returnAttendantId: row.return_attendant_id,
    location:
      row.lat !== null && row.lng !== null
        ? { lat: row.lat, lng: row.lng, accuracy: row.accuracy ?? undefined }
        : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    history,
  };
}

interface CarRow {
  id: string;
  employee_id: string;
  plate: string;
  model: string;
  color: string;
}

function toCar(row: CarRow): Car {
  return {
    id: row.id,
    employeeId: row.employee_id,
    plate: row.plate,
    model: row.model,
    color: row.color,
  };
}

function recordHistory(eventId: string, status: Status, by: string | null, at: string): void {
  sqlite
    .prepare("INSERT INTO event_history (event_id, status, at, by) VALUES (?, ?, ?, ?)")
    .run(eventId, status, at, by);
}

// ---------------------------------------------------------------------------
// Test helper
// ---------------------------------------------------------------------------

export function resetStore(): void {
  sqlite.exec("DELETE FROM event_history; DELETE FROM events;");
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export function getCar(carId: string): Car {
  const row = sqlite.prepare("SELECT * FROM cars WHERE id = ?").get(carId) as CarRow | undefined;
  if (!row) throw new StoreError(404, "car_not_found", `No car with id '${carId}'.`);
  return toCar(row);
}

export function getEmployee(employeeId: string): Employee {
  const row = sqlite.prepare("SELECT * FROM employees WHERE id = ?").get(employeeId) as
    | Employee
    | undefined;
  if (!row) throw new StoreError(404, "employee_not_found", `No employee with id '${employeeId}'.`);
  return row;
}

export function getEvent(eventId: string): ValetEvent {
  const row = sqlite.prepare("SELECT * FROM events WHERE id = ?").get(eventId) as
    | EventRow
    | undefined;
  if (!row) throw new StoreError(404, "event_not_found", `No event with id '${eventId}'.`);
  return toEvent(row);
}

export function listCarsForEmployee(employeeId: string): Car[] {
  const rows = sqlite
    .prepare("SELECT * FROM cars WHERE employee_id = ?")
    .all(employeeId) as CarRow[];
  return rows.map(toCar);
}

export function listEventsForEmployee(employeeId: string): ValetEvent[] {
  const rows = sqlite
    .prepare("SELECT * FROM events WHERE employee_id = ? ORDER BY created_at DESC")
    .all(employeeId) as EventRow[];
  return rows.map(toEvent);
}

export function activeEventForCar(carId: string): ValetEvent | undefined {
  const row = sqlite
    .prepare(
      "SELECT * FROM events WHERE car_id = ? AND status NOT IN ('completed','cancelled')",
    )
    .get(carId) as EventRow | undefined;
  return row ? toEvent(row) : undefined;
}

export function findCarByPlateAndEmployee(plate: string, employeeId: string): Car {
  const row = sqlite
    .prepare("SELECT * FROM cars WHERE LOWER(plate) = LOWER(?) AND employee_id = ?")
    .get(plate.trim(), employeeId.trim()) as CarRow | undefined;
  if (!row) {
    throw new StoreError(
      404,
      "car_not_found",
      "No car matches that plate + employee ID combination.",
    );
  }
  return toCar(row);
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

/**
 * Car QR scanned → start outbound. START RACE handled TWICE:
 *   1. Application check (nice error with the existing event attached)
 *   2. The partial unique index one_active_event_per_car — the database
 *      itself refuses a second live event for the same car, so even a
 *      pathological interleaving cannot create duplicates.
 * Both the check and the insert run inside one transaction.
 */
export function startEvent(carId: string): ValetEvent {
  const car = getCar(carId);

  const tx = sqlite.transaction((): ValetEvent => {
    const existing = activeEventForCar(carId);
    if (existing) {
      throw new StoreError(
        409,
        "event_already_active",
        `This car already has an active valet event (${existing.id}, status '${existing.status}').`,
        existing,
      );
    }

    const now = new Date().toISOString();
    const id =
      "evt_" +
      Math.random().toString(36).slice(2, 8).toUpperCase();

    try {
      sqlite
        .prepare(
          `INSERT INTO events (id, car_id, employee_id, status, created_at, updated_at)
           VALUES (?, ?, ?, 'pending', ?, ?)`,
        )
        .run(id, carId, car.employeeId, now, now);
    } catch (e: unknown) {
      // unique-index safety net (e.g. duplicate live event slipped past)
      const existingNow = activeEventForCar(carId);
      throw new StoreError(
        409,
        "event_already_active",
        "This car already has an active valet event.",
        existingNow,
      );
    }
    recordHistory(id, "pending", null, now);
    return getEvent(id);
  });

  return tx();
}

/**
 * OUTBOUND CLAIM — the atomic conditional update.
 * `WHERE status='pending'` is the guard; result.changes tells us who won.
 */
export function claimEvent(eventId: string, attendantId: string): ValetEvent {
  const before = getEvent(eventId); // 404 if unknown
  const now = new Date().toISOString();

  const result = sqlite
    .prepare(
      `UPDATE events
       SET status = 'claimed', attendant_id = ?, updated_at = ?
       WHERE id = ? AND status = 'pending'`,
    )
    .run(attendantId, now, eventId);

  if (result.changes === 0) {
    // We lost the race (or the event was never claimable). Fetch truth.
    const current = getEvent(eventId);
    throw new StoreError(
      409,
      "already_claimed",
      current.attendantId
        ? `Already claimed by ${current.attendantId}.`
        : `Event is '${current.status}', not claimable.`,
      current,
    );
  }

  recordHistory(eventId, "claimed", attendantId, now);
  return getEvent(eventId);
}

/** Park: guard on status AND ownership, in the WHERE clause. */
export function parkEvent(eventId: string, attendantId: string, location: GeoPoint): ValetEvent {
  const before = getEvent(eventId);

  if (before.status === "claimed" && before.attendantId !== attendantId) {
    throw new StoreError(
      403,
      "not_your_claim",
      `Outbound leg is claimed by ${before.attendantId}, not you.`,
      before,
    );
  }

  const now = new Date().toISOString();
  const result = sqlite
    .prepare(
      `UPDATE events
       SET status = 'parked', lat = ?, lng = ?, accuracy = ?, updated_at = ?
       WHERE id = ? AND status = 'claimed' AND attendant_id = ?`,
    )
    .run(location.lat, location.lng, location.accuracy ?? null, now, eventId, attendantId);

  if (result.changes === 0) {
    const current = getEvent(eventId);
    throw new StoreError(409, "not_claimed", `Event is '${current.status}', cannot park.`, current);
  }

  recordHistory(eventId, "parked", attendantId, now);
  return getEvent(eventId);
}

/**
 * Event QR scanned on a parked event → open the return leg.
 * DESIGN DECISION (documented, as the spec requires): the scan transitions
 * parked → return_requested. A second scan is a NO-OP, not an error —
 * exclusivity is enforced one step later, at claimReturn().
 */
export function requestReturn(eventId: string): ValetEvent {
  const before = getEvent(eventId);
  if (before.status === "return_requested") return before; // idempotent

  const now = new Date().toISOString();
  const result = sqlite
    .prepare(
      `UPDATE events SET status = 'return_requested', updated_at = ?
       WHERE id = ? AND status = 'parked'`,
    )
    .run(now, eventId);

  if (result.changes === 0) {
    const current = getEvent(eventId);
    if (current.status === "return_requested") return current; // raced scan: fine
    throw new StoreError(
      409,
      "not_parked",
      `Return can only start from 'parked' (event is '${current.status}').`,
      current,
    );
  }

  recordHistory(eventId, "return_requested", null, now);
  return getEvent(eventId);
}

/** RETURN CLAIM — identical atomic pattern to the outbound claim. */
export function claimReturn(eventId: string, attendantId: string): ValetEvent {
  getEvent(eventId); // 404 guard
  const now = new Date().toISOString();

  const result = sqlite
    .prepare(
      `UPDATE events
       SET status = 'return_claimed', return_attendant_id = ?, updated_at = ?
       WHERE id = ? AND status = 'return_requested'`,
    )
    .run(attendantId, now, eventId);

  if (result.changes === 0) {
    const current = getEvent(eventId);
    throw new StoreError(
      409,
      "return_already_claimed",
      current.returnAttendantId
        ? `Return already claimed by ${current.returnAttendantId}.`
        : `Event is '${current.status}', return not claimable.`,
      current,
    );
  }

  recordHistory(eventId, "return_claimed", attendantId, now);
  return getEvent(eventId);
}

/** Deliver: status + ownership guard in the WHERE clause. */
export function deliverEvent(eventId: string, attendantId: string): ValetEvent {
  const before = getEvent(eventId);

  if (before.status === "return_claimed" && before.returnAttendantId !== attendantId) {
    throw new StoreError(
      403,
      "not_your_claim",
      `Return leg is claimed by ${before.returnAttendantId}, not you.`,
      before,
    );
  }

  const now = new Date().toISOString();
  const result = sqlite
    .prepare(
      `UPDATE events SET status = 'completed', updated_at = ?
       WHERE id = ? AND status = 'return_claimed' AND return_attendant_id = ?`,
    )
    .run(now, eventId, attendantId);

  if (result.changes === 0) {
    const current = getEvent(eventId);
    throw new StoreError(
      409,
      "not_return_claimed",
      `Event is '${current.status}', cannot deliver.`,
      current,
    );
  }

  recordHistory(eventId, "completed", attendantId, now);
  return getEvent(eventId);
}

/** Cancel: optional path, from pending/claimed only (per spec). */
export function cancelEvent(eventId: string, attendantId: string): ValetEvent {
  getEvent(eventId); // 404 guard
  const now = new Date().toISOString();

  const result = sqlite
    .prepare(
      `UPDATE events SET status = 'cancelled', updated_at = ?
       WHERE id = ? AND status IN ('pending','claimed')`,
    )
    .run(now, eventId);

  if (result.changes === 0) {
    const current = getEvent(eventId);
    throw new StoreError(
      409,
      "not_cancellable",
      `Only pending/claimed events can be cancelled (event is '${current.status}').`,
      current,
    );
  }

  recordHistory(eventId, "cancelled", attendantId, now);
  return getEvent(eventId);
}
