import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { myWorkCounts } from "@/lib/queries";
import { AskClaudeButton } from "@/components/AskClaudeButton";

type Who = "Automatic" | "Rep" | "Claude";
const WHO_COLOR: Record<Who, string> = { Automatic: "text-[#0B6B4A]", Rep: "text-brand-500", Claude: "text-claude" };

const STEPS: { title: string; points: [Who, string][] }[] = [
  {
    title: "ICP list + hiring signals",
    points: [
      ["Rep", "Describe the ICP to Claude, or pick the filters yourself"],
      ["Automatic", "Only companies with matching open job posts"],
      ["Automatic", "Only people with a verified email and a LinkedIn profile"],
      ["Automatic", "Refills every weekday morning"],
    ],
  },
  {
    title: "4-step outreach",
    points: [
      ["Automatic", "Step 1 day 0, follow-ups day 4 and 9, closing day 14: each step is email + LinkedIn"],
      ["Rep", "Send now, Send all (spaced 7–10 min apart), or Write with Claude"],
      ["Automatic", "Email part marked done when sent; follow-ups in the same thread"],
      ["Rep", "Open the LinkedIn profile, connect or message, mark done"],
      ["Automatic", "No reply 5 days after closing: Marketing list"],
    ],
  },
  {
    title: "Replies",
    points: [
      ["Automatic", "Replies, bounces and unsubscribes detected every few minutes"],
      ["Automatic", "Sequence stops right away"],
      ["Rep", "Rep picks the outcome: Interested, Meeting, Not now, Not interested"],
    ],
  },
  {
    title: "Leads & pipeline",
    points: [
      ["Automatic", "Interested prospect becomes a lead with full history"],
      ["Automatic", "55talent.com enquiries arrive as leads too"],
      ["Rep", "Drag deals through stages, log calls, follow-ups"],
    ],
  },
  {
    title: "Claude as your agent",
    points: [
      ["Claude", "Runs the morning routine and personalises emails"],
      ["Claude", "Triages replies, converts leads"],
      ["Claude", "Weekly pipeline review"],
      ["Automatic", "Every action recorded"],
    ],
  },
];

const AUTOMATIC = [
  "Daily refill of each ICP list from Apollo (from 7am, weekdays)",
  "Email drafts prepared for every due step",
  "Queued emails (Send all) sent one at a time, 7–10 minutes apart, within the daily cap",
  "Approved emails sent within each rep's sending window and daily cap (Mon–Fri), at least 7 minutes apart",
  "People with no reply 5 days after the closing step moved to the Marketing list",
  'Replies, bounces and "remove me" requests detected in Gmail/Outlook threads',
  "55talent.com notification emails turned into leads, with a 1-hour reply follow-up",
  '"Not now" prospects brought back after 60 days',
];

const link = "font-medium text-brand-500 hover:underline";

export default async function HowItWorksPage() {
  const user = await requireUser();
  const { today } = await myWorkCounts(user.id, user.workspace);

  return (
    <div className="mx-auto max-w-[1320px] space-y-5">
      <section className="rounded-[22px] bg-ink px-8 py-9 text-white">
        <h1 className="font-display text-3xl font-bold tracking-tight">From ICP list to closed deal, in one place</h1>
        <p className="mt-3 max-w-3xl leading-relaxed text-white/85">
          Reps build target lists from Apollo using hiring signals. The CRM drafts and sends personalised outreach from their own Gmail or
          Outlook and spots replies automatically. Interested prospects become leads in the pipeline, and Claude can run any of it for them.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link href="/today" className="btn bg-white font-semibold text-brand-500 hover:bg-brand-50">
            Open today&apos;s activities ({today})
          </Link>
          <AskClaudeButton prompt="Run my day" className="btn border border-white/40 font-semibold text-white hover:border-white hover:bg-white/10">
            See Claude run the day
          </AskClaudeButton>
        </div>
      </section>

      <ol className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {STEPS.map((s, i) => (
          <li key={s.title} className="card p-5">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-500 text-sm font-semibold text-white">{i + 1}</span>
            <h2 className="mt-3 font-display font-semibold">{s.title}</h2>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-relaxed text-[#5B6472]">
              {s.points.map(([who, text]) => (
                <li key={text}>
                  <span className={WHO_COLOR[who]}>{who}:</span> {text}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card p-6">
          <h2 className="font-display font-semibold">Get started</h2>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed">
            <li>
              <Link href="/settings#mailbox" className={link}>Settings</Link>: connect your Gmail or Outlook. Start in review mode, so you approve
              every email before it goes out.
            </li>
            <li>
              <Link href="/icp/new" className={link}>ICP lists</Link> → <b>New ICP list</b>: pick hiring signals, search Apollo and set new
              prospects per day (start with 10–25).
            </li>
            <li>
              <Link href="/today" className={link}>Today&apos;s activities</Link>: edit a draft and click <b>Approve &amp; send</b>. For a LinkedIn
              step, send the message yourself, then click <b>Mark sent</b>.
            </li>
            <li>
              When someone replies, click <b>Handle reply</b> and pick the outcome. <b>Interested</b> or <b>Meeting</b> turns them into a lead.
            </li>
            <li>
              Click <b>Ask Claude</b> at the bottom right: ask it to run your day, handle replies or review the pipeline. It asks before sending
              anything.
            </li>
            <li>
              <Link href="/settings" className={link}>Settings</Link>: your email signature, sending window, daily cap and the sequence wording.
            </li>
          </ol>
        </section>

        <section className="card p-6">
          <h2 className="font-display font-semibold">What runs automatically, every 5 minutes</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed">
            {AUTOMATIC.map((t) => <li key={t}>{t}</li>)}
          </ul>
        </section>
      </div>
    </div>
  );
}
