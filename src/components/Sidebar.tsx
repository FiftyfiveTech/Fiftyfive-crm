"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import clsx from "clsx";
import { LayoutDashboard, Users, Columns3, BellRing, Download, Settings, LogOut, Inbox, Target, Contact, CircleHelp } from "lucide-react";

const NAV = [
  { href: "/how-it-works", label: "How it works", icon: CircleHelp },
  { section: "Inside sales" },
  { href: "/today", label: "Today's activities", icon: Inbox, badge: "today" },
  { href: "/icp", label: "ICP lists", icon: Target },
  { href: "/prospects", label: "Prospects", icon: Contact },
  { section: "Sales" },
  { href: "/leads", label: "Leads", icon: Users },
  { href: "/pipeline", label: "Pipeline", icon: Columns3 },
  { href: "/follow-ups", label: "Lead follow-ups", icon: BellRing, badge: "overdue" },
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { section: "" },
  { href: "/import", label: "Import CSV", icon: Download },
  { href: "/settings", label: "Settings", icon: Settings },
] as const;

export function Sidebar({ user, overdue, today }: { user: { name: string; role: string }; overdue: number; today: number }) {
  const path = usePathname();
  return (
    <aside className="sticky top-0 flex h-screen w-[248px] shrink-0 flex-col border-r border-[#E7E9F0] bg-white px-3.5 py-5">
      <div className="px-2.5 pb-4">
        <span className="font-display text-xl font-bold tracking-tight">
          fiftyfive<span className="text-brand-500">.</span>
        </span>{" "}
        <span className="text-sm font-medium text-[#5B6472]">CRM</span>
      </div>
      <nav className="flex-1 space-y-0.5 overflow-y-auto">
        {NAV.map((item, i) => {
          if (!("href" in item)) return item.section ? <div key={i} className="px-3 pb-1.5 pt-4 text-[11px] font-semibold uppercase tracking-[.06em] text-[#5B6472]">{item.section}</div> : <div key={i} className="my-3 border-t border-[#E7E9F0]" />;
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
            </Link>
          );
        })}
      </nav>
      <div className="border-t border-[#E7E9F0] pt-3">
        <div className="px-2 pb-2 text-sm">
          <div className="font-medium">{user.name}</div>
          <div className="text-xs text-slate-500">{user.role === "ADMIN" ? "Admin" : "Sales rep"}</div>
        </div>
        <button onClick={() => signOut({ callbackUrl: "/login" })} className="btn-ghost w-full justify-start">
          <LogOut size={16} /> Sign out
        </button>
      </div>
    </aside>
  );
}
