// lib/types.ts
// The whole domain model in one place.

export type Status =
  | "pending"          // event created via car QR scan, waiting for an attendant to claim
  | "claimed"          // an attendant owns the outbound leg
  | "parked"           // car is in the remote lot, GPS location recorded
  | "return_requested" // event QR scanned at pickup time; return leg is open for claiming
  | "return_claimed"   // an attendant owns the return leg
  | "completed"        // car delivered back to the entrance (terminal)
  | "cancelled";       // aborted before parking (terminal)

export const TERMINAL_STATUSES: Status[] = ["completed", "cancelled"];

export const OUTBOUND_STATUSES: Status[] = ["pending", "claimed", "parked"];
export const RETURN_STATUSES: Status[] = ["return_requested", "return_claimed"];

export interface Employee {
  id: string; // emp_001
  name: string;
}

export interface Car {
  id: string; // car_001 — this exact string is what the windshield QR encodes
  employeeId: string;
  plate: string;
  model: string;
  color: string;
}

export interface GeoPoint {
  lat: number;
  lng: number;
  accuracy?: number;
}

export interface ValetEvent {
  id: string; // evt_XXXXXX — this exact string is what the event QR encodes
  carId: string;
  employeeId: string;
  status: Status;
  /** attendant who owns the OUTBOUND leg (claimed it) */
  attendantId: string | null;
  /** attendant who owns the RETURN leg (claimed the return) */
  returnAttendantId: string | null;
  /** set when parked */
  location: GeoPoint | null;
  createdAt: string;
  updatedAt: string;
  /** append-only audit trail: every transition with who and when */
  history: { status: Status; at: string; by: string | null }[];
}

/** Standard error payload every API route returns on failure. */
export interface ApiError {
  error: string;   // machine-readable code, e.g. "already_claimed"
  message: string; // human-readable explanation for the UI
  event?: ValetEvent; // current server truth, so the UI can resync after a 409
}
