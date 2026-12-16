import clsx from "clsx";
import type { Stage } from "@/db/schema";
import { stageLabel } from "@/lib/constants";

const STAGE_STYLES: Record<Stage, string> = {
  NEW: "bg-slate-100 text-slate-700",
  ENGAGED: "bg-blue-50 text-blue-800",
  MEETING: "bg-indigo-50 text-indigo-800",
  PROPOSAL: "bg-violet-50 text-violet-800",
  WON: "bg-emerald-50 text-emerald-800",
  LOST: "bg-red-50 text-red-700",
};

export function StageBadge({ stage }: { stage: Stage }) {
  return <span className={clsx("badge", STAGE_STYLES[stage])}>{stageLabel(stage)}</span>;
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="font-display text-[30px] font-bold leading-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-[#5B6472]">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500">{children}</div>;
}
