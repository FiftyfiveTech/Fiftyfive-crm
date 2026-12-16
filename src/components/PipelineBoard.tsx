"use client";

import { DndContext, DragOverlay, PointerSensor, KeyboardSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { isPast } from "date-fns";
import clsx from "clsx";
import { moveStage } from "@/lib/actions";
import { STAGES, formatUSD, fullName, serviceLabel } from "@/lib/constants";
import type { Stage, Region, ServiceLine } from "@/db/schema";

export type BoardLead = {
  id: string; firstName: string; lastName: string | null; title: string | null; stage: Stage; region: Region;
  serviceLine: ServiceLine; dealValue: number | null; companyName: string | null; ownerName: string | null;
  nextTask: Date | string | null; stageChangedAt: Date | string;
};

const REGION_SHORT: Record<Region, string> = { MIDDLE_EAST: "ME", USA: "US", NORDICS: "Nordics", EUROPE: "EU", INDIA: "IN", OTHER: "Other" };

export function PipelineBoard({ leads: initial }: { leads: BoardLead[] }) {
  const [leads, setLeads] = useState(initial);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [, start] = useTransition();
  useEffect(() => setLeads(initial), [initial]);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));

  function onDragEnd(e: DragEndEvent) {
    setActiveId(null);
    const id = String(e.active.id);
    const to = e.over?.id as Stage | undefined;
    const lead = leads.find((l) => l.id === id);
    if (!lead || !to || lead.stage === to) return;
    const reason = to === "LOST" ? window.prompt("Why was this lead lost? (optional)") ?? undefined : undefined;
    setLeads((ls) => ls.map((l) => (l.id === id ? { ...l, stage: to, stageChangedAt: new Date() } : l)));
    start(() => moveStage(id, to, reason));
  }

  const active = leads.find((l) => l.id === activeId);

  return (
    <DndContext sensors={sensors} onDragStart={(e) => setActiveId(String(e.active.id))} onDragEnd={onDragEnd} onDragCancel={() => setActiveId(null)}>
      <div className="flex gap-3 overflow-x-auto pb-4">
        {STAGES.map((s) => {
          const items = leads.filter((l) => l.stage === s.value);
          const total = items.reduce((a, l) => a + (l.dealValue ?? 0), 0);
          return <Column key={s.value} stage={s.value} label={s.label} count={items.length} total={total} items={items} />;
        })}
      </div>
      <DragOverlay>{active ? <Card lead={active} overlay /> : null}</DragOverlay>
    </DndContext>
  );
}

function Column({ stage, label, count, total, items }: { stage: Stage; label: string; count: number; total: number; items: BoardLead[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  return (
    <div ref={setNodeRef} className={clsx("flex w-64 shrink-0 flex-col rounded-xl border bg-slate-100/70 transition", isOver ? "border-brand-500 bg-brand-50" : "border-transparent")}>
      <div className="px-3 pb-2 pt-3">
        <div className="flex items-center justify-between text-sm font-semibold">
          <span>{label}</span><span className="text-xs font-medium text-slate-500">{count}</span>
        </div>
        <div className="text-xs tabular-nums text-slate-500">{formatUSD(total)}</div>
      </div>
      <div className="flex min-h-[120px] flex-1 flex-col gap-2 px-2 pb-2">
        {items.map((l) => <Draggable key={l.id} lead={l} />)}
      </div>
    </div>
  );
}

function Draggable({ lead }: { lead: BoardLead }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: lead.id });
  return (
    <div ref={setNodeRef} {...listeners} {...attributes} className={clsx(isDragging && "opacity-30")}>
      <Card lead={lead} />
    </div>
  );
}

function Card({ lead, overlay }: { lead: BoardLead; overlay?: boolean }) {
  const overdue = lead.nextTask && isPast(new Date(lead.nextTask));
  const noNext = !lead.nextTask && lead.stage !== "WON" && lead.stage !== "LOST";
  return (
    <div className={clsx("cursor-grab rounded-lg border border-[#E7E9F0] bg-white p-3 text-sm shadow-sm active:cursor-grabbing", overlay && "rotate-1 shadow-lg")}>
      <Link href={`/leads/${lead.id}`} className="font-medium hover:text-brand-600" draggable={false}>
        {lead.companyName ?? fullName(lead)}
      </Link>
      <div className="truncate text-xs text-slate-500">{fullName(lead)}{lead.title ? ` · ${lead.title}` : ""}</div>
      <div className="mt-2 flex flex-wrap items-center gap-1">
        <span className="badge bg-slate-100 text-slate-600">{REGION_SHORT[lead.region]}</span>
        <span className="badge bg-slate-100 text-slate-600">{serviceLabel(lead.serviceLine)}</span>
      </div>
      <div className="mt-2 flex items-center justify-between text-xs">
        <span className="font-medium tabular-nums">{lead.dealValue ? formatUSD(lead.dealValue) : ""}</span>
        <span className="text-slate-500">{lead.ownerName?.split(" ")[0] ?? "Unassigned"}</span>
      </div>
      {(overdue || noNext) && (
        <div className={clsx("mt-2 text-xs font-medium", overdue ? "text-red-700" : "text-amber-700")}>
          {overdue ? "Follow-up overdue" : "No next step"}
        </div>
      )}
    </div>
  );
}
