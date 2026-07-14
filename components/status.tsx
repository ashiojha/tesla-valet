// components/status.tsx
// Small shared pieces both views use: a status pill, the lifecycle timeline,
// and the outbound/return leg banner the spec requires to be "obvious".

import { OUTBOUND_STATUSES, Status } from "@/lib/types";

export const STATUS_LABEL: Record<Status, string> = {
  pending: "Pending",
  claimed: "Claimed",
  parked: "Parked",
  return_requested: "Return requested",
  return_claimed: "Return claimed",
  completed: "Completed",
  cancelled: "Cancelled",
};

const STATUS_STYLE: Record<Status, string> = {
  pending: "bg-wait/15 text-wait border-wait/40",
  claimed: "bg-sky-400/15 text-sky-300 border-sky-400/40",
  parked: "bg-go/15 text-go border-go/40",
  return_requested: "bg-orange-400/15 text-orange-300 border-orange-400/40",
  return_claimed: "bg-orange-400/15 text-orange-300 border-orange-400/40",
  completed: "bg-gray-500/15 text-gray-300 border-gray-500/40",
  cancelled: "bg-gray-500/15 text-gray-500 border-gray-600/40",
};

export function StatusBadge({ status }: { status: Status }) {
  return (
    <span
      className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-semibold tracking-wide ${STATUS_STYLE[status]}`}
    >
      {STATUS_LABEL[status]}
    </span>
  );
}

const FLOW: Status[] = [
  "pending",
  "claimed",
  "parked",
  "return_requested",
  "return_claimed",
  "completed",
];

/** Horizontal dots showing where in the lifecycle an event is. */
export function Timeline({ status }: { status: Status }) {
  if (status === "cancelled") {
    return <p className="text-xs text-gray-500">Event was cancelled.</p>;
  }
  const idx = FLOW.indexOf(status);
  return (
    <div className="flex items-center gap-1" aria-label={`Progress: ${STATUS_LABEL[status]}`}>
      {FLOW.map((s, i) => (
        <div key={s} className="flex items-center gap-1">
          <div
            title={STATUS_LABEL[s]}
            className={`h-2.5 w-2.5 rounded-full ${
              i < idx ? "bg-gray-500" : i === idx ? "bg-signal" : "bg-edge"
            }`}
          />
          {i < FLOW.length - 1 && <div className="h-px w-3 bg-edge" />}
        </div>
      ))}
    </div>
  );
}

/**
 * Spec: "The UI must make it obvious whether the attendant is on the
 * outbound or return leg." This banner is that.
 */
export function LegBanner({ status }: { status: Status }) {
  if (status === "completed" || status === "cancelled") {
    return (
      <div className="rounded-t-xl bg-edge px-4 py-1.5 text-center text-xs font-bold uppercase tracking-widest text-gray-400">
        Finished
      </div>
    );
  }
  const outbound = OUTBOUND_STATUSES.includes(status);
  return (
    <div
      className={`rounded-t-xl px-4 py-1.5 text-center text-xs font-bold uppercase tracking-widest ${
        outbound ? "bg-sky-500/20 text-sky-300" : "bg-orange-500/20 text-orange-300"
      }`}
    >
      {outbound ? "▸ Outbound — park this car" : "◂ Return — bring car to entrance"}
    </div>
  );
}

export function timeAgo(iso: string): string {
  const s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.floor(m / 60)}h ago`;
}
