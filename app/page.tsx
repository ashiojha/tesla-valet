"use client";

// EMPLOYEE VIEW — /
// Read-only tracking for the logged-in employee (hardcoded: Alex Rivera,
// emp_001, per spec). Employees never mutate state here — the page only
// polls GET endpoints and displays.

import { useCallback, useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { StatusBadge, Timeline, timeAgo, STATUS_LABEL } from "@/components/status";
import { Car, TERMINAL_STATUSES, ValetEvent } from "@/lib/types";

const EMPLOYEE_ID = "emp_001";
const EMPLOYEE_NAME = "Alex Rivera";
const POLL_MS = 2500;

type CarWithEvent = Car & { activeEvent: ValetEvent | null };

export default function EmployeePage() {
  const [cars, setCars] = useState<CarWithEvent[]>([]);
  const [history, setHistory] = useState<ValetEvent[]>([]);
  const [lastSync, setLastSync] = useState<Date | null>(null);
  const [offline, setOffline] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [carsRes, eventsRes] = await Promise.all([
        fetch(`/api/cars?employeeId=${EMPLOYEE_ID}`, { cache: "no-store" }),
        fetch(`/api/events?employeeId=${EMPLOYEE_ID}`, { cache: "no-store" }),
      ]);
      const { cars } = await carsRes.json();
      const { events } = await eventsRes.json();
      setCars(cars);
      setHistory(
        (events as ValetEvent[]).filter((e) => TERMINAL_STATUSES.includes(e.status)),
      );
      setLastSync(new Date());
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, []);

  // Poll so status updates live as the valet works.
  useEffect(() => {
    refresh();
    const id = setInterval(refresh, POLL_MS);
    return () => clearInterval(id);
  }, [refresh]);

  return (
    <main className="flex flex-col gap-4 p-4 pb-12">
      <header className="flex items-baseline justify-between pt-2">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.25em] text-signal">
            Tesla Valet
          </p>
          <h1 className="text-xl font-semibold">{EMPLOYEE_NAME}</h1>
        </div>
        <p className="text-[11px] text-gray-500">
          {offline ? "reconnecting…" : lastSync ? `synced ${timeAgo(lastSync.toISOString())}` : "loading…"}
        </p>
      </header>

      {cars.map((car) => (
        <CarCard key={car.id} car={car} />
      ))}

      {history.length > 0 && (
        <section className="mt-2">
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-widest text-gray-500">
            Past events
          </h2>
          <ul className="flex flex-col gap-1.5">
            {history.map((e) => (
              <li
                key={e.id}
                className="flex items-center justify-between rounded-lg border border-edge bg-panel px-3 py-2 text-sm"
              >
                <span className="font-mono text-xs text-gray-400">{e.id}</span>
                <span className="text-xs text-gray-500">
                  {STATUS_LABEL[e.status]} · {timeAgo(e.updatedAt)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

function CarCard({ car }: { car: CarWithEvent }) {
  const event = car.activeEvent;
  return (
    <section className="rounded-xl border border-edge bg-panel">
      <div className="flex items-center justify-between border-b border-edge px-4 py-3">
        <div>
          <h2 className="font-semibold">{car.model}</h2>
          <p className="text-xs text-gray-500">
            {car.color} · {car.plate} · <span className="font-mono">{car.id}</span>
          </p>
        </div>
        {event ? <StatusBadge status={event.status} /> : (
          <span className="text-xs text-gray-500">with you</span>
        )}
      </div>

      {!event ? (
        <p className="px-4 py-4 text-sm text-gray-500">
          No active valet event. Pull up to the entrance and an attendant will
          scan your windshield tag.
        </p>
      ) : (
        <div className="flex flex-col gap-4 px-4 py-4">
          <Timeline status={event.status} />

          <StatusMessage event={event} />

          {event.location && (
            <div className="rounded-lg border border-go/30 bg-go/5 px-3 py-2 text-sm">
              <p className="font-semibold text-go">Parked location</p>
              <p className="font-mono text-xs text-gray-300">
                {event.location.lat.toFixed(5)}, {event.location.lng.toFixed(5)}
              </p>
              <a
                className="text-xs text-sky-300 underline"
                href={`https://maps.google.com/?q=${event.location.lat},${event.location.lng}`}
                target="_blank"
                rel="noreferrer"
              >
                Open in Maps
              </a>
            </div>
          )}

          {/* Event QR — shown for every non-terminal event so the employee
              can present it at pickup. Encodes exactly the event id. */}
          <div className="flex flex-col items-center gap-2 rounded-lg bg-white p-4">
            <QRCodeSVG value={event.id} size={180} />
            <p className="font-mono text-xs text-gray-700">{event.id}</p>
            <p className="text-center text-[11px] text-gray-500">
              Show this to an attendant when you're ready to leave
            </p>
          </div>

          <ul className="flex flex-col gap-1 border-t border-edge pt-3">
            {event.history.map((h, i) => (
              <li key={i} className="flex justify-between text-[11px] text-gray-500">
                <span>{STATUS_LABEL[h.status]}{h.by ? ` — ${h.by}` : ""}</span>
                <span>{new Date(h.at).toLocaleTimeString()}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function StatusMessage({ event }: { event: ValetEvent }) {
  const msg: Record<string, string> = {
    pending: "Waiting for an attendant to take your car.",
    claimed: `${event.attendantId} is parking your car.`,
    parked: "Your car is parked in the remote lot.",
    return_requested: "Pickup requested — waiting for an attendant.",
    return_claimed: `${event.returnAttendantId} is bringing your car to the entrance.`,
  };
  return <p className="text-sm text-gray-300">{msg[event.status] ?? ""}</p>;
}
