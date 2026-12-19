import clsx from "clsx";
import { formatDistanceToNowStrict } from "date-fns";
import type { HiringSignal, ProspectStatus, Channel } from "@/db/schema";
import { prospectStatusLabel } from "@/lib/constants";

export function SignalBadge({ signal }: { signal: HiringSignal | null | undefined }) {
  if (!signal) return null;
  const posted = signal.postedAt ? formatDistanceToNowStrict(new Date(signal.postedAt), { addSuffix: true }) : null;
  return (
    <span className="inline-block rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800">
      Hiring {signal.role}
      {signal.openJobs ? ` · ${signal.openJobs} open roles` : ""}
      {posted ? ` · posted ${posted}` : ""}
    </span>
  );
}

const STATUS_STYLE: Record<ProspectStatus, string> = {
  ACTIVE: "bg-blue-50 text-blue-800",
  REPLIED: "bg-amber-100 text-amber-900",
  CONVERTED: "bg-emerald-50 text-emerald-800",
  SNOOZED: "bg-amber-50 text-amber-800",
  NOT_INTERESTED: "bg-red-50 text-red-700",
  FINISHED: "bg-slate-100 text-slate-600",
  MARKETING: "bg-violet-50 text-violet-800",
  BOUNCED: "bg-red-50 text-red-700",
  UNSUBSCRIBED: "bg-slate-100 text-slate-600",
};
export const ProspectStatusBadge = ({ status }: { status: ProspectStatus }) => (
  <span className={clsx("badge", STATUS_STYLE[status])}>{prospectStatusLabel(status)}</span>
);

export function StepDots({ total, current, active = true }: { total: number; current: number; active?: boolean }) {
  return (
    <div className="flex gap-0.5" aria-label={`Step ${Math.min(current + 1, total)} of ${total}`}>
      {Array.from({ length: total }, (_, i) => (
        <i key={i} className={clsx("h-1.5 w-4 rounded", i < current ? "bg-emerald-500" : i === current && active ? "bg-brand-500" : "bg-slate-200")} />
      ))}
    </div>
  );
}

export function ChannelIcon({ channel }: { channel: Channel }) {
  const map = { EMAIL: ["@", "bg-brand-500"], LINKEDIN: ["in", "bg-[#0a66c2]"], CALL: ["☎", "bg-emerald-600"] } as const;
  const [t, c] = map[channel];
  return <span className={clsx("inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[11px] font-bold text-white", c)}>{t}</span>;
}
