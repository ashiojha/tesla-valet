"use client";

// ATTENDANT VIEW — /attendant?as=att_1
// The attendant identity comes from the ?as= query param, so two browser tabs
// with different values simulate two concurrent attendants (the race tests).
//
// One scan input handles both QR types:
//   car_xxx  → start outbound (create event, or surface the existing one)
//   evt_xxx  → load the event; actions depend on its status (outbound vs return)
//
// Every 409 from the server is shown as a red banner explaining what happened,
// and the card resyncs to the server's current truth so the attendant can
// recover instead of staring at a stale button.

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { LegBanner, StatusBadge, Timeline, timeAgo, STATUS_LABEL } from "@/components/status";
import { ApiError, Car, Employee, ValetEvent } from "@/lib/types";

const POLL_MS = 2500;

interface Loaded {
  event: ValetEvent | null; // null when a car was resolved but has no event yet
  car: Car;
  employee: Employee;
}

export default function AttendantPage() {
  return (
    <Suspense>
      <Attendant />
    </Suspense>
  );
}

function Attendant() {
  const params = useSearchParams();
  const attendantId = params.get("as") ?? "att_1";

  const [scanValue, setScanValue] = useState("");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showLookup, setShowLookup] = useState(false);
  const loadedEventId = useRef<string | null>(null);
  loadedEventId.current = loaded?.event?.id ?? null;

  // ---- shared helpers -----------------------------------------------------

  /** Re-fetch the loaded event so the card always shows server truth. */
  const resync = useCallback(async () => {
    const id = loadedEventId.current;
    if (!id) return;
    const res = await fetch(`/api/events/${id}`, { cache: "no-store" });
    if (res.ok) setLoaded(await res.json());
  }, []);

  // Poll the loaded event so this tab sees what other attendants do to it.
  useEffect(() => {
    const t = setInterval(resync, POLL_MS);
    return () => clearInterval(t);
  }, [resync]);

  /**
   * All mutations go through this. On 409 it shows the server's explanation
   * AND swaps in the server's current event (sent back in the error payload),
   * so the UI immediately reflects reality — that's the "let the user
   * recover" requirement.
   */
  async function mutate(url: string, body?: object) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
      });
      const data = await res.json();
      if (!res.ok) {
        const err = data as ApiError;
        setError(err.message ?? "Something went wrong.");
        if (err.event) {
          // conflict — adopt server truth so buttons update instantly
          setLoaded((prev) => (prev ? { ...prev, event: err.event! } : prev));
        } else {
          await resync();
        }
        return null;
      }
      if (data.event) {
        setLoaded((prev) => (prev ? { ...prev, event: data.event } : prev));
      }
      return data;
    } catch {
      setError("Network error — try again.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  // ---- scan handling ------------------------------------------------------

  async function handleScan() {
    const value = scanValue.trim();
    if (!value) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      if (value.startsWith("car_")) {
        await scanCar(value);
      } else if (value.startsWith("evt_")) {
        await scanEvent(value);
      } else {
        setError(`Unrecognized code "${value}" — expected car_… or evt_…`);
      }
    } finally {
      setBusy(false);
    }
  }

  /** Car QR → start outbound; if a race lost, load the existing event. */
  async function scanCar(carId: string) {
    const res = await fetch("/api/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ carId }),
    });
    const data = await res.json();

    if (res.status === 409 && data.event) {
      // START RACE lost (or car already mid-valet): exactly one event exists —
      // show it, explain, let the attendant work with it.
      setError(data.message);
      await loadEvent(data.event.id);
      return;
    }
    if (!res.ok) {
      setError(data.message ?? "Could not start event.");
      return;
    }
    setNotice("Outbound event created.");
    await loadEvent(data.event.id);
  }

  /**
   * Event QR → load it. If it's parked, the scan itself opens the return leg
   * (parked → return_requested); idempotent if another attendant scanned first.
   */
  async function scanEvent(eventId: string) {
    const res = await fetch(`/api/events/${eventId}`, { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) {
      setError(data.message ?? "Event not found.");
      return;
    }
    if (data.event.status === "parked") {
      const r = await fetch(`/api/events/${eventId}/return-request`, { method: "POST" });
      const d = await r.json();
      if (r.ok) {
        setNotice("Return opened — claim it below.");
        setLoaded({ ...data, event: d.event });
        return;
      }
    }
    setLoaded(data);
  }

  async function loadEvent(eventId: string) {
    const res = await fetch(`/api/events/${eventId}`, { cache: "no-store" });
    if (res.ok) setLoaded(await res.json());
  }

  /** Manual fallback: plate + employee ID when the QR is unreadable. */
  async function handleLookup(plate: string, employeeId: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plate, employeeId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message);
        return;
      }
      if (data.activeEvent) {
        await loadEvent(data.activeEvent.id);
      } else {
        setLoaded({ car: data.car, employee: data.employee, event: null });
        setNotice("Car found — no active event. Start one below.");
      }
      setShowLookup(false);
    } finally {
      setBusy(false);
    }
  }

  // ---- park (geolocation) -------------------------------------------------

  function handlePark(eventId: string) {
    setBusy(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        mutate(`/api/events/${eventId}/park`, {
          attendantId,
          location: {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
          },
        });
      },
      () => {
        // Permission denied / unavailable: fall back to a fixed lot location
        // so the demo flow never blocks. Explained to the user.
        setNotice("Geolocation unavailable — used the default lot location.");
        mutate(`/api/events/${eventId}/park`, {
          attendantId,
          location: { lat: 37.39449, lng: -122.15005 },
        });
      },
      { timeout: 5000 },
    );
  }

  // ---- render ---------------------------------------------------------------

  const event = loaded?.event ?? null;

  return (
    <main className="flex flex-col gap-4 p-4 pb-12">
      <header className="flex items-baseline justify-between pt-2">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.25em] text-signal">
            Tesla Valet · Attendant
          </p>
          <h1 className="text-xl font-semibold">
            You are <span className="font-mono text-signal">{attendantId}</span>
          </h1>
        </div>
      </header>

      {/* SCAN — primary input, both QR types */}
      <section className="rounded-xl border border-edge bg-panel p-4">
        <label htmlFor="scan" className="mb-1.5 block text-xs font-semibold uppercase tracking-widest text-gray-500">
          Scan a QR code
        </label>
        <div className="flex gap-2">
          <input
            id="scan"
            value={scanValue}
            onChange={(e) => setScanValue(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleScan()}
            placeholder="Paste car_001 or evt_…"
            className="min-w-0 flex-1 rounded-lg border border-edge bg-ink px-3 py-2.5 font-mono text-sm placeholder:text-gray-600 focus:border-signal focus:outline-none"
            autoComplete="off"
          />
          <button
            onClick={handleScan}
            disabled={busy}
            className="rounded-lg bg-signal px-4 py-2.5 text-sm font-semibold disabled:opacity-50"
          >
            Scan
          </button>
        </div>
        <p className="mt-2 text-[11px] text-gray-500">
          Car tag starts outbound · event code loads an existing event
        </p>
        <button
          onClick={() => setShowLookup((v) => !v)}
          className="mt-2 text-xs text-sky-300 underline"
        >
          QR unreadable? Manual lookup
        </button>
        {showLookup && <ManualLookup onSubmit={handleLookup} busy={busy} />}
      </section>

      {/* Error / notice banners */}
      {error && (
        <div role="alert" className="rounded-lg border border-signal/50 bg-signal/10 px-3 py-2.5 text-sm text-red-300">
          <span className="font-semibold">Conflict — </span>
          {error}
        </div>
      )}
      {notice && !error && (
        <div className="rounded-lg border border-go/40 bg-go/10 px-3 py-2.5 text-sm text-go">
          {notice}
        </div>
      )}

      {/* Loaded car with no event yet (manual lookup path) */}
      {loaded && !event && (
        <section className="rounded-xl border border-edge bg-panel p-4">
          <CarDetails car={loaded.car} employee={loaded.employee} />
          <button
            onClick={() => scanCar(loaded.car.id)}
            disabled={busy}
            className="mt-3 w-full rounded-lg bg-signal py-3 text-sm font-semibold disabled:opacity-50"
          >
            Start outbound event
          </button>
        </section>
      )}

      {/* The event card */}
      {loaded && event && (
        <section className="rounded-xl border border-edge bg-panel">
          <LegBanner status={event.status} />
          <div className="flex flex-col gap-4 p-4">
            <div className="flex items-start justify-between">
              <CarDetails car={loaded.car} employee={loaded.employee} />
              <StatusBadge status={event.status} />
            </div>
            <p className="font-mono text-xs text-gray-500">{event.id}</p>
            <Timeline status={event.status} />
            <Actions
              event={event}
              attendantId={attendantId}
              busy={busy}
              onClaim={() => mutate(`/api/events/${event.id}/claim`, { attendantId })}
              onPark={() => handlePark(event.id)}
              onClaimReturn={() => mutate(`/api/events/${event.id}/return-claim`, { attendantId })}
              onDeliver={() => mutate(`/api/events/${event.id}/deliver`, { attendantId })}
              onCancel={() => mutate(`/api/events/${event.id}/cancel`, { attendantId })}
            />
            <p className="text-right text-[11px] text-gray-600">
              updated {timeAgo(event.updatedAt)}
            </p>
          </div>
        </section>
      )}
    </main>
  );
}

function CarDetails({ car, employee }: { car: Car; employee: Employee }) {
  return (
    <div>
      <h2 className="font-semibold">
        {car.model} <span className="text-gray-500">· {car.plate}</span>
      </h2>
      <p className="text-xs text-gray-500">
        {car.color} · owner {employee.name} (<span className="font-mono">{employee.id}</span>)
      </p>
    </div>
  );
}

function Actions(props: {
  event: ValetEvent;
  attendantId: string;
  busy: boolean;
  onClaim: () => void;
  onPark: () => void;
  onClaimReturn: () => void;
  onDeliver: () => void;
  onCancel: () => void;
}) {
  const { event, attendantId, busy } = props;
  const mineOutbound = event.attendantId === attendantId;
  const mineReturn = event.returnAttendantId === attendantId;

  const primary =
    "w-full rounded-lg py-3 text-sm font-semibold disabled:opacity-50";

  switch (event.status) {
    case "pending":
      return (
        <div className="flex flex-col gap-2">
          <button onClick={props.onClaim} disabled={busy} className={`${primary} bg-sky-500 text-ink`}>
            Claim event
          </button>
          <button onClick={props.onCancel} disabled={busy} className="text-xs text-gray-500 underline">
            Cancel event
          </button>
        </div>
      );
    case "claimed":
      return mineOutbound ? (
        <button onClick={props.onPark} disabled={busy} className={`${primary} bg-go text-ink`}>
          Park here (uses your GPS)
        </button>
      ) : (
        <Waiting text={`${event.attendantId} is parking this car.`} />
      );
    case "parked":
      return (
        <Waiting text="Parked. Scan the event QR at pickup to open the return." />
      );
    case "return_requested":
      return (
        <button onClick={props.onClaimReturn} disabled={busy} className={`${primary} bg-orange-400 text-ink`}>
          Claim return
        </button>
      );
    case "return_claimed":
      return mineReturn ? (
        <button onClick={props.onDeliver} disabled={busy} className={`${primary} bg-signal`}>
          Mark delivered at entrance
        </button>
      ) : (
        <Waiting text={`${event.returnAttendantId} is returning this car.`} />
      );
    default:
      return <Waiting text={`Event is ${STATUS_LABEL[event.status].toLowerCase()}.`} />;
  }
}

function Waiting({ text }: { text: string }) {
  return (
    <p className="rounded-lg border border-edge bg-ink px-3 py-2.5 text-sm text-gray-400">
      {text}
    </p>
  );
}

function ManualLookup({
  onSubmit,
  busy,
}: {
  onSubmit: (plate: string, employeeId: string) => void;
  busy: boolean;
}) {
  const [plate, setPlate] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  return (
    <div className="mt-3 flex flex-col gap-2 rounded-lg border border-edge bg-ink p-3">
      <input
        value={plate}
        onChange={(e) => setPlate(e.target.value)}
        placeholder="License plate, e.g. TSLA-001"
        className="rounded-lg border border-edge bg-panel px-3 py-2 text-sm placeholder:text-gray-600 focus:border-signal focus:outline-none"
      />
      <input
        value={employeeId}
        onChange={(e) => setEmployeeId(e.target.value)}
        placeholder="Employee ID, e.g. emp_001"
        className="rounded-lg border border-edge bg-panel px-3 py-2 text-sm placeholder:text-gray-600 focus:border-signal focus:outline-none"
      />
      <button
        onClick={() => onSubmit(plate, employeeId)}
        disabled={busy || !plate || !employeeId}
        className="rounded-lg bg-edge py-2 text-sm font-semibold disabled:opacity-50"
      >
        Look up car
      </button>
    </div>
  );
}
