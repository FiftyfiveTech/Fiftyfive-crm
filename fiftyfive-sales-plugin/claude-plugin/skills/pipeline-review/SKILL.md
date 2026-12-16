---
name: pipeline-review
description: Weekly sales review for FiftyFive. Covers outreach performance by ICP list, the pipeline, stuck deals and next steps. Use for "pipeline review", "how are we doing", "weekly report", or a Monday scheduled task.
---

# Weekly pipeline review

1. Call `outreach_stats` and `pipeline_summary`, for the whole team unless the user asks for one rep.
2. **Inside sales:** touches in the last 7 days, the reply rate and prospects converted to leads.
   - Rank the ICP lists by reply rate.
   - Flag any list below 3% reply rate after 40 or more contacts as underperforming. Suggest a change: tighter hiring signal, other titles or a different region.
3. **Pipeline:** open and weighted value, deals by stage, and the deals with no next step (link each one).
   - For deals with no next step, propose a specific follow-up. With the user's OK, create it with `add_follow_up`.
4. **Overdue follow-ups:** list them by owner.
5. Close with the three most important actions for the coming week.

Keep it to one screen. Show numbers as tables and put recommendations in short bullets. Don't invent numbers: use only what the tools return.
