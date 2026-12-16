# FiftyFive Sales plugin for Claude

Turns Claude into an inside-sales agent that works in FiftyFive CRM.

| Skill | What it does |
|---|---|
| `daily-prospecting` | Morning routine: personalise and approve outreach emails, prepare LinkedIn messages, surface replies |
| `reply-triage` | Classifies replies; converts interested prospects into leads and drafts the response |
| `pipeline-review` | Weekly review of ICP lists, pipeline, stuck deals and actions |
| `build-icp-list` | Designs ICP lists with Apollo hiring signals and imports them |
| `outreach-writing` | FiftyFive voice, proof points per region and outreach rules |

## Setup
1. Change the URL in `.mcp.json` to your deployed CRM (`https://<your-crm-domain>/api/mcp`).
2. **Team plan:** an Owner adds the connector (Organization settings → Connectors → Add → Custom → Web, same URL) and shares the plugin with the team. Each rep connects and signs in with their CRM account.
3. **Individual Pro/Max plan:** add the connector yourself under Settings → Connectors → Add custom connector, then add the plugin.
4. Optional scheduled task (weekdays, about 08:00): "Run the daily-prospecting routine for me in FiftyFive CRM and send me the summary."
