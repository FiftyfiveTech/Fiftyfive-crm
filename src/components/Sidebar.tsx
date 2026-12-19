"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTransition } from "react";
import { signOut } from "next-auth/react";
import clsx from "clsx";
import { LayoutDashboard, Users, Columns3, BellRing, Download, Settings, LogOut, Inbox, Target, Contact, CircleHelp, Megaphone, UserPlus, Code2, Gamepad2 } from "lucide-react";
import { setWorkspace } from "@/lib/inside-actions";
import type { Workspace } from "@/db/schema";

const NAV = [
  { href: "/how-it-works", label: "How it works", icon: CircleHelp },
  { section: "Inside sales" },
  { href: "/today", label: "Today's activities", icon: Inbox, badge: "today" },
  { href: "/icp", label: "ICP lists", icon: Target },
  { href: "/prospects", label: "Prospects", icon: Contact },
  { href: "/marketing", label: "Marketing list", icon: Megaphone, badge: "marketing" },
  { section: "Sales" },
  { href: "/leads", label: "Leads", icon: Users },
  { href: "/pipeline", label: "Pipeline", icon: Columns3 },
  { href: "/follow-ups", label: "Lead follow-ups", icon: BellRing, badge: "overdue" },
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { section: "Setup" },
  { href: "/import", label: "Import leads (CSV)", icon: Download },
  { href: "/team", label: "Team & access", icon: UserPlus, admin: true },
  { href: "/settings", label: "Settings", icon: Settings },
] as const;

const WS: { key: Workspace; name: string; color: string; icon: typeof Code2 }[] = [
  { key: "SOFTWARE", name: "Software Engineering", color: "#3B5BFD", icon: Code2 },
  { key: "GAMING", name: "Gaming", color: "#7C3AED", icon: Gamepad2 },
];

type Props = {
  user: { name: string; role: string; workspace: Workspace; workspaces: Workspace[] };
  overdue: number;
  today: number;
  marketing: number;
};

export function Sidebar({ user, overdue, today, marketing }: Props) {
  const path = usePathname();
  const router = useRouter();
  const [pending, start] = useTransition();
  const mine = WS.filter((w) => user.workspaces.includes(w.key));
  const switchTo = (k: Workspace) => {
    if (k === user.workspace) return;
    start(async () => {
      const r = await setWorkspace(k);
      if (r.ok) router.refresh();
    });
  };
  return (
    <aside className="sticky top-0 flex h-screen w-[248px] shrink-0 flex-col border-r border-[#E7E9F0] bg-white px-3.5 py-5">
      <div className="px-2.5 pb-4">
        <span className="font-display text-xl font-bold tracking-tight">
          fiftyfive<span className="text-brand-500">.</span>
        </span>{" "}
        <span className="text-sm font-medium text-[#5B6472]">CRM</span>
      </div>

      {mine.length > 0 && (
        <div className="mb-2 border-b border-[#E7E9F0] px-1 pb-3.5">
          <div className="px-1.5 pb-1.5 text-[11px] font-semibold uppercase tracking-[.06em] text-[#5B6472]">Workspace</div>
          <div className={clsx("grid gap-0.5 rounded-[14px] bg-[#F4F5F9] p-1", pending && "opacity-70")} role="tablist" aria-label="Workspace">
            {mine.map((w) => {
              const on = w.key === user.workspace;
              const Icon = w.icon;
              return (
                <button
                  key={w.key}
                  role="tab"
                  aria-selected={on}
                  disabled={mine.length === 1}
                  onClick={() => switchTo(w.key)}
                  className={clsx(
                    "flex min-h-[42px] w-full items-center gap-2.5 rounded-[10px] px-2 py-1.5 text-left text-sm",
                    on ? "bg-white font-semibold text-ink shadow-[0_1px_2px_rgba(16,24,40,.08),0_0_0_1px_#E7E9F0]" : "font-medium text-[#5B6472] hover:bg-[#EBEDF3] hover:text-ink"
                  )}
                >
                  <span className={clsx("inline-flex h-7 w-7 items-center justify-center rounded-lg", on ? "text-white" : "bg-[#E6E8EF] text-[#5B6472]")} style={on ? { background: w.color } : undefined}>
                    <Icon size={15} />
                  </span>
                  <span className="flex-1">{w.name}</span>
                  {on && mine.length > 1 && <span className="h-[7px] w-[7px] rounded-full" style={{ background: w.color }} />}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <nav className="flex-1 space-y-0.5 overflow-y-auto">
        {NAV.map((item, i) => {
          if (!("href" in item)) return item.section ? <div key={i} className="px-3 pb-1.5 pt-4 text-[11px] font-semibold uppercase tracking-[.06em] text-[#5B6472]">{item.section}</div> : <div key={i} className="my-3 border-t border-[#E7E9F0]" />;
          if ("admin" in item && item.admin && user.role !== "ADMIN") return null;
          const { href, label, icon: Icon } = item;
          const badge = "badge" in item ? item.badge : undefined;
          const active = path === href || path.startsWith(href + "/");
          return (
            <Link
              key={href}
              href={href}
              className={clsx(
                "flex items-center gap-2.5 rounded-[11px] px-3 py-2.5 text-sm font-medium",
                active ? "bg-ink font-semibold text-white" : "text-[#5B6472] hover:bg-[#F1F3F8] hover:text-ink"
              )}
            >
              <Icon size={16} />
              <span className="flex-1 truncate">{label}</span>
              {badge === "overdue" && overdue > 0 && (
                <span className="badge bg-red-100 text-red-700" title="Overdue follow-ups">{overdue}</span>
              )}
              {badge === "today" && today > 0 && (
                <span className={clsx("badge", active ? "bg-white text-ink" : "bg-brand-500 text-white")} title="Due today">{today}</span>
              )}
              {badge === "marketing" && marketing > 0 && (
                <span className={clsx("badge", active ? "bg-white text-ink" : "bg-[#F1F3F8] text-[#5B6472]")} title="In the Marketing list">{marketing}</span>
              )}
            </Link>
          );
        })}
      </nav>
      <div className="border-t border-[#E7E9F0] pt-3">
        <div className="px-2 pb-2 text-sm">
          <div className="font-medium">{user.name}</div>
          <div className="text-xs text-slate-500">{user.role === "ADMIN" ? "Admin" : "Team member"}</div>
        </div>
        <button onClick={() => signOut({ callbackUrl: "/login" })} className="btn-ghost w-full justify-start">
          <LogOut size={16} /> Sign out
        </button>
      </div>
    </aside>
  );
}
