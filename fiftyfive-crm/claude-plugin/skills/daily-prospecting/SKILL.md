---
name: daily-prospecting
description: Run a rep's daily inside-sales routine in FiftyFive CRM: review and personalise today's outreach emails, prepare LinkedIn messages, and surface replies. Use for "run my day", "today's outreach", "prepare my emails", or the weekday morning scheduled task.
---

# Daily prospecting routine

Uses the **fiftyfive-crm** connector. Follow the `outreach-writing` skill for every message.

1. Call `get_my_day`. Note the touches due today, the drafts waiting for approval, the replies to triage and any overdue lead follow-ups.
2. **Replies come first.** If `replies_to_triage` isn't empty, run the `reply-triage` skill on those before anything else. A reply is the most valuable item of the day.
3. **Email drafts:** call `list_email_drafts` with status DRAFT. For each draft:
   - Check it against the prospect (`get_prospect` when you need context): correct name and company, and the hiring signal is mentioned.
   - Improve weak or generic drafts with `update_email_draft`, following the `outreach-writing` rules (for example no links for UAE/Qatar, include 55talent.com for the US).
   - Don't approve anything yet.
4. Show the user a compact table of the drafts (prospect, company, hiring signal, subject) and ask: **"Approve and send these N emails?"** Call `approve_email_drafts` only for the drafts they confirm. If the user's request already says to send (for example a scheduled task set up with "send automatically"), approve them without asking.
5. **LinkedIn steps:** for each LinkedIn item due, write the message (under 300 characters) and list them with the prospect's name and company so the rep can send them. When the rep confirms one was sent, call `complete_step`. Never claim a LinkedIn message was sent.
6. **Emails with no address:** suggest `skip_step`, or ask the rep to find the email.
7. Finish with a short summary: emails approved, LinkedIn messages ready, replies handled, and overdue lead follow-ups with their links.

## Scheduled run (weekdays, 08:00)
In a scheduled run, follow steps 1–3 and 5, leave drafts unapproved (unless the task says to send), and end with the summary so the rep can approve everything in one go.
