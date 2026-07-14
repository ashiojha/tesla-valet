import { NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { listEventsForEmployee, startEvent } from "@/lib/store";

export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  return handle(() => {
    const employeeId = req.nextUrl.searchParams.get("employeeId") ?? "emp_001";
    return { events: listEventsForEmployee(employeeId) };
  });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  // NOTE: the await above happens BEFORE we touch the store. From here on,
  // startEvent() is fully synchronous — no interleaving window.
  return handle(() => {
    if (!body.carId) {
      return { error: "bad_request" }; // never hit in UI; kept simple
    }
    return { event: startEvent(body.carId) };
  });
}
