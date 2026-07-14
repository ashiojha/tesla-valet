// tests/store.test.ts
// Tests the store/state machine directly — this is where all the business
// logic lives, so this is where correctness is proven. The three REQUIRED
// race scenarios from the spec each get an explicit test.

import { beforeEach, describe, expect, it } from "vitest";
import {
  cancelEvent,
  claimEvent,
  claimReturn,
  deliverEvent,
  parkEvent,
  requestReturn,
  resetStore,
  startEvent,
  StoreError,
  activeEventForCar,
  findCarByPlateAndEmployee,
  getEvent,
} from "../lib/store";

const LOT = { lat: 37.39449, lng: -122.15005 };

beforeEach(() => resetStore());

/** Drive an event to `parked` — used by return-leg tests. */
function makeParkedEvent(carId = "car_001", attendant = "att_1") {
  const e = startEvent(carId);
  claimEvent(e.id, attendant);
  parkEvent(e.id, attendant, LOT);
  return e;
}

describe("happy path", () => {
  it("walks the full lifecycle pending → completed", () => {
    // NOTE: with a real database, every store call returns a fresh snapshot —
    // earlier snapshots do NOT mutate. Always assert on the returned row.
    let e = startEvent("car_001");
    expect(e.status).toBe("pending");
    expect(e.employeeId).toBe("emp_001"); // owner resolved from the car

    e = claimEvent(e.id, "att_1");
    expect(e.status).toBe("claimed");
    expect(e.attendantId).toBe("att_1");

    e = parkEvent(e.id, "att_1", LOT);
    expect(e.status).toBe("parked");
    expect(e.location).toEqual(LOT);

    e = requestReturn(e.id);
    expect(e.status).toBe("return_requested");

    e = claimReturn(e.id, "att_2");
    expect(e.status).toBe("return_claimed");
    expect(e.returnAttendantId).toBe("att_2");

    e = deliverEvent(e.id, "att_2");
    expect(e.status).toBe("completed");

    // full audit trail recorded
    expect(e.history.map((h) => h.status)).toEqual([
      "pending", "claimed", "parked", "return_requested", "return_claimed", "completed",
    ]);
  });
});

describe("REQUIRED RACE 1 — start race", () => {
  it("two scans of the same car QR create exactly one event", () => {
    const first = startEvent("car_001");

    let caught: StoreError | null = null;
    try {
      startEvent("car_001"); // second tab
    } catch (err) {
      caught = err as StoreError;
    }

    expect(caught).not.toBeNull();
    expect(caught!.httpStatus).toBe(409);
    expect(caught!.code).toBe("event_already_active");
    // loser gets the existing event so its UI can load it and recover
    expect(caught!.event?.id).toBe(first.id);
    // and exactly one non-terminal event exists for the car
    expect(activeEventForCar("car_001")!.id).toBe(first.id);
  });

  it("a new event CAN start after the previous one completes", () => {
    const e = makeParkedEvent();
    requestReturn(e.id);
    claimReturn(e.id, "att_1");
    deliverEvent(e.id, "att_1");
    expect(() => startEvent("car_001")).not.toThrow();
  });
});

describe("REQUIRED RACE 2 — outbound claim race", () => {
  it("only the first of two claims succeeds; second gets 409 naming the winner", () => {
    const e = startEvent("car_001");
    claimEvent(e.id, "att_1");

    let caught: StoreError | null = null;
    try {
      claimEvent(e.id, "att_2");
    } catch (err) {
      caught = err as StoreError;
    }

    expect(caught!.httpStatus).toBe(409);
    expect(caught!.code).toBe("already_claimed");
    expect(caught!.message).toContain("att_1"); // UI can explain who won
    expect(getEvent(e.id).attendantId).toBe("att_1"); // winner unchanged in DB
  });
});

describe("REQUIRED RACE 3 — return claim race", () => {
  it("both attendants can scan the event QR (idempotent), only one claims", () => {
    const e = makeParkedEvent();

    // both tabs scan the event QR while parked — no error either time
    requestReturn(e.id);
    const afterSecondScan = requestReturn(e.id); // second scan: no-op, not a conflict
    expect(afterSecondScan.status).toBe("return_requested");

    claimReturn(e.id, "att_1");
    let caught: StoreError | null = null;
    try {
      claimReturn(e.id, "att_2");
    } catch (err) {
      caught = err as StoreError;
    }

    expect(caught!.httpStatus).toBe(409);
    expect(caught!.code).toBe("return_already_claimed");
    expect(getEvent(e.id).returnAttendantId).toBe("att_1");
  });
});

describe("state machine guards", () => {
  it("rejects illegal jumps (pending → parked)", () => {
    const e = startEvent("car_001");
    expect(() => parkEvent(e.id, "att_1", LOT)).toThrowError(/cannot park/i);
  });

  it("only the claiming attendant can park", () => {
    const e = startEvent("car_001");
    claimEvent(e.id, "att_1");
    let caught: StoreError | null = null;
    try {
      parkEvent(e.id, "att_2", LOT);
    } catch (err) {
      caught = err as StoreError;
    }
    expect(caught!.httpStatus).toBe(403);
    expect(getEvent(e.id).status).toBe("claimed"); // unchanged in DB
  });

  it("only the return-claiming attendant can deliver", () => {
    const e = makeParkedEvent();
    requestReturn(e.id);
    claimReturn(e.id, "att_1");
    expect(() => deliverEvent(e.id, "att_2")).toThrow();
    expect(getEvent(e.id).status).toBe("return_claimed");
  });

  it("return cannot open before the car is parked", () => {
    const e = startEvent("car_001");
    expect(() => requestReturn(e.id)).toThrowError(/only start from 'parked'/i);
  });

  it("cancel is allowed from pending and claimed only", () => {
    const a = startEvent("car_001");
    expect(() => cancelEvent(a.id, "att_1")).not.toThrow(); // from pending

    const b = startEvent("car_002");
    claimEvent(b.id, "att_1");
    expect(() => cancelEvent(b.id, "att_1")).not.toThrow(); // from claimed

    const c = makeParkedEvent("car_003");
    expect(() => cancelEvent(c.id, "att_1")).toThrowError(/only pending\/claimed/i);
  });

  it("terminal events accept no further transitions", () => {
    const e = makeParkedEvent();
    requestReturn(e.id);
    claimReturn(e.id, "att_1");
    deliverEvent(e.id, "att_1");
    expect(() => claimEvent(e.id, "att_2")).toThrow();
    expect(() => deliverEvent(e.id, "att_1")).toThrow();
  });

  it("unknown car / event ids produce 404-coded errors", () => {
    let caught: StoreError | null = null;
    try {
      startEvent("car_999");
    } catch (err) {
      caught = err as StoreError;
    }
    expect(caught!.httpStatus).toBe(404);
  });
});

describe("manual lookup fallback", () => {
  it("finds a car by plate + employee id (case/space tolerant)", () => {
    const car = findCarByPlateAndEmployee("  tsla-001 ", "emp_001");
    expect(car.id).toBe("car_001");
  });

  it("rejects a plate that belongs to a different employee", () => {
    expect(() => findCarByPlateAndEmployee("TSLA-001", "emp_002")).toThrow();
  });
});
