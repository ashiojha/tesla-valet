// tests/api.test.ts
// Route-handler-level tests: import the actual Next.js route functions and
// call them with real Request objects — verifies HTTP status codes and the
// error payload shape the frontend depends on ({ error, message, event }).

import { beforeEach, describe, expect, it } from "vitest";
import { resetStore } from "../lib/store";
import { GET as getCars } from "../app/api/cars/route";
import { GET as getCar } from "../app/api/cars/[id]/route";
import { POST as postEvents } from "../app/api/events/route";
import { POST as postClaim } from "../app/api/events/[id]/claim/route";
import { POST as postPark } from "../app/api/events/[id]/park/route";
import { POST as postReturnRequest } from "../app/api/events/[id]/return-request/route";
import { POST as postReturnClaim } from "../app/api/events/[id]/return-claim/route";
import { POST as postDeliver } from "../app/api/events/[id]/deliver/route";
import { POST as postLookup } from "../app/api/lookup/route";
import { NextRequest } from "next/server";

beforeEach(() => resetStore());

function req(url: string, body?: object): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}

const p = (id: string) => ({ params: { id } });
const LOT = { lat: 37.39449, lng: -122.15005 };

async function startAndPark(carId = "car_001", attendantId = "att_1") {
  const start = await postEvents(req("/api/events", { carId }));
  const { event } = await start.json();
  await postClaim(req(`/api/events/${event.id}/claim`, { attendantId }), p(event.id));
  await postPark(req(`/api/events/${event.id}/park`, { attendantId, location: LOT }), p(event.id));
  return event.id as string;
}

describe("GET /api/cars", () => {
  it("returns the employee's cars with activeEvent attached", async () => {
    const res = await getCars(req("/api/cars?employeeId=emp_001"));
    const { cars } = await res.json();
    expect(res.status).toBe(200);
    expect(cars).toHaveLength(2);
    expect(cars[0].activeEvent).toBeNull();
  });
});

describe("GET /api/cars/:id (car QR resolution)", () => {
  it("resolves car + owner", async () => {
    const res = await getCar(req("/api/cars/car_001"), p("car_001"));
    const data = await res.json();
    expect(data.car.id).toBe("car_001");
    expect(data.employee.name).toBe("Alex Rivera");
  });

  it("404s an unknown/stale QR", async () => {
    const res = await getCar(req("/api/cars/car_999"), p("car_999"));
    expect(res.status).toBe(404);
    const data = await res.json();
    expect(data.message).toBeTruthy(); // UI shows this
  });
});

describe("POST /api/events (start race over HTTP)", () => {
  it("second start returns 409 WITH the existing event in the payload", async () => {
    const first = await postEvents(req("/api/events", { carId: "car_001" }));
    expect(first.status).toBe(200);
    const { event } = await first.json();

    const second = await postEvents(req("/api/events", { carId: "car_001" }));
    expect(second.status).toBe(409);
    const err = await second.json();
    expect(err.error).toBe("event_already_active");
    expect(err.event.id).toBe(event.id); // loser can load & recover
  });
});

describe("claim over HTTP (outbound claim race)", () => {
  it("first claim 200, second claim 409 naming the winner", async () => {
    const start = await postEvents(req("/api/events", { carId: "car_001" }));
    const { event } = await start.json();

    const a = await postClaim(
      req(`/api/events/${event.id}/claim`, { attendantId: "att_1" }),
      p(event.id),
    );
    expect(a.status).toBe(200);

    const b = await postClaim(
      req(`/api/events/${event.id}/claim`, { attendantId: "att_2" }),
      p(event.id),
    );
    expect(b.status).toBe(409);
    const err = await b.json();
    expect(err.message).toContain("att_1");
    expect(err.event.attendantId).toBe("att_1");
  });
});

describe("return flow over HTTP (return claim race)", () => {
  it("scan is idempotent; second return-claim 409s", async () => {
    const id = await startAndPark();

    // two tabs scan the event QR
    const s1 = await postReturnRequest(req(`/api/events/${id}/return-request`), p(id));
    const s2 = await postReturnRequest(req(`/api/events/${id}/return-request`), p(id));
    expect(s1.status).toBe(200);
    expect(s2.status).toBe(200); // no conflict on the scan itself

    const c1 = await postReturnClaim(
      req(`/api/events/${id}/return-claim`, { attendantId: "att_1" }),
      p(id),
    );
    expect(c1.status).toBe(200);

    const c2 = await postReturnClaim(
      req(`/api/events/${id}/return-claim`, { attendantId: "att_2" }),
      p(id),
    );
    expect(c2.status).toBe(409);
  });

  it("delivers and completes", async () => {
    const id = await startAndPark();
    await postReturnRequest(req(`/api/events/${id}/return-request`), p(id));
    await postReturnClaim(req(`/api/events/${id}/return-claim`, { attendantId: "att_2" }), p(id));
    const res = await postDeliver(
      req(`/api/events/${id}/deliver`, { attendantId: "att_2" }),
      p(id),
    );
    expect(res.status).toBe(200);
    const { event } = await res.json();
    expect(event.status).toBe("completed");
  });
});

describe("POST /api/lookup (manual fallback)", () => {
  it("finds car by plate + employee id", async () => {
    const res = await postLookup(req("/api/lookup", { plate: "TSLA-001", employeeId: "emp_001" }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.car.id).toBe("car_001");
  });

  it("404s a wrong combination", async () => {
    const res = await postLookup(req("/api/lookup", { plate: "TSLA-001", employeeId: "emp_002" }));
    expect(res.status).toBe(404);
  });
});
