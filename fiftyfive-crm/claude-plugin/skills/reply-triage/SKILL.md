---
name: reply-triage
description: Classify prospect replies in FiftyFive CRM and act on them, converting interested prospects into leads and drafting the response. Use when there are replies to handle, or when the user pastes or describes a prospect's reply.
---

# Reply triage

1. Get the replies: `get_my_day` → `replies_to_triage`, or the prospect the user names (find them with `list_prospects` using `query`).
2. For each one, read the full context with `get_prospect` (its touches include the reply text).
3. Classify the reply:
   - **INTERESTED:** asks for profiles, rates or more info, or says "tell me more".
   - **MEETING:** agrees to a call or proposes a time.
   - **NOT_NOW:** timing or budget later ("Q2", "next year", "after we close our round").
   - **NOT_INTERESTED:** a clear no, or hiring in-house.
   - **WRONG_PERSON:** points to someone else. Put the name they gave in the note.
   - **UNSUBSCRIBE:** asks to be removed.
   - **Out-of-office or auto-reply:** not a real reply. Don't record an outcome. Tell the user, and suggest `complete_step` or waiting.
4. Show the user your classification for each reply, with a one-line reason, before recording it. When they agree (or have asked you to just handle replies), call `record_reply` with a one-line `note` quoting the key ask, and `deal_value_usd` if one was mentioned.
5. For INTERESTED and MEETING:
   - Write the response email (follow `outreach-writing`) and give it to the user to send from their inbox.
   - Use `add_follow_up` on the new lead if they proposed a time.
   - Share the `lead_url`.
6. For WRONG_PERSON, offer to find the right contact with `search_apollo` and add them to the same ICP list.
