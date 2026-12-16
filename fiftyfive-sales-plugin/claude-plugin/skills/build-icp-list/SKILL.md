---
name: build-icp-list
description: Design and create a FiftyFive ICP list from Apollo criteria plus hiring signals (companies actively hiring Java, DevOps, data, AI and other roles). Use when the user wants a new target segment or prospect list.
---

# Build an ICP list

1. Agree on the segment with the user. Fill reasonable defaults rather than asking more than two questions:
   - **Hiring signal:** roles from active job posts (`hiring_roles`), where the jobs are (`job_locations`), `posted_within_days` (default 30) and `min_open_jobs` (default 2).
   - **Who to contact:** titles (CTO, VP Engineering, Head of Engineering, plus Head of Data or Head of AI for data and AI roles).
   - **Company:** `locations`, `employee_ranges` (default "51,200" and "201,500"; for US outreach use "201,500") and `industries`.
   - **Service line and region:** for example STAFF_AUGMENTATION or AI_DATA, and MIDDLE_EAST or USA.
2. Call `search_apollo` with the criteria. Report the total matches and a sample of 5 companies, plus how many are already in the CRM. If there are under 50 matches, suggest widening the criteria. If there are over 5,000, suggest narrowing them.
3. When the user confirms, call `create_icp_list` with a clear name (segment + signal, for example "UAE SaaS hiring Java & DevOps"), `daily_limit` (default 25) and `import_count`. Importing reveals emails, which uses Apollo credits, so say so, and keep the first import at or below the daily limit unless the user asks for more.
4. Share the list URL. Tell the user the prospects are in today's queue at step 1 and that the list refills every weekday morning.
