"use client";

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

const SERIES = "#257de0"; // single categorical slot; every chart here is one series
const GRID = "#e5e7eb";
const AXIS = "#64748b";

const compactUSD = (n: number) =>
  n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `$${Math.round(n / 1000)}k` : `$${n}`;

type Datum = { label: string; value: number; n?: number };

function Tip({ active, payload, money }: { active?: boolean; payload?: { payload: Datum }[]; money: boolean }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="rounded-lg border border-[#E7E9F0] bg-white px-3 py-2 text-xs shadow-md">
      <div className="font-medium text-slate-900">{d.label}</div>
      <div className="tabular-nums text-slate-600">
        {money ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(d.value) : d.value}
        {d.n != null ? ` · ${d.n} lead${d.n === 1 ? "" : "s"}` : ""}
      </div>
    </div>
  );
}

export function HBarChart({ data, money = true }: { data: Datum[]; money?: boolean }) {
  const h = Math.max(160, data.length * 36 + 30);
  return (
    <ResponsiveContainer width="100%" height={h}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, bottom: 4, left: 8 }} barCategoryGap={8}>
        <CartesianGrid horizontal={false} stroke={GRID} />
        <XAxis type="number" tickFormatter={money ? compactUSD : undefined} tick={{ fill: AXIS, fontSize: 11 }} axisLine={false} tickLine={false} allowDecimals={false} />
        <YAxis type="category" dataKey="label" width={130} tick={{ fill: "#334155", fontSize: 12 }} axisLine={false} tickLine={false} />
        <Tooltip cursor={{ fill: "rgba(37,125,224,0.06)" }} content={<Tip money={money} />} />
        <Bar dataKey="value" fill={SERIES} radius={[0, 4, 4, 0]} maxBarSize={22} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function ColumnChart({ data, money = false }: { data: Datum[]; money?: boolean }) {
  return (
    <ResponsiveContainer width="100%" height={200}>
      <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -12 }} barCategoryGap="20%">
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis dataKey="label" tick={{ fill: AXIS, fontSize: 11 }} axisLine={{ stroke: GRID }} tickLine={false} />
        <YAxis tickFormatter={money ? compactUSD : undefined} tick={{ fill: AXIS, fontSize: 11 }} axisLine={false} tickLine={false} allowDecimals={false} />
        <Tooltip cursor={{ fill: "rgba(37,125,224,0.06)" }} content={<Tip money={money} />} />
        <Bar dataKey="value" fill={SERIES} radius={[4, 4, 0, 0]} maxBarSize={32} />
      </BarChart>
    </ResponsiveContainer>
  );
}
