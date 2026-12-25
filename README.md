# Twiggy Genie

Order food from any AI assistant over MCP. Built for India AI Open, Round 2, AI Engineer (Build).

Three pieces, one rulebook:
1. **Twiggy Commerce API**: restaurants, menus, carts, orders and an order-status simulator, seeded from the official dataset.
2. **Twiggy MCP server**: remote (Streamable HTTP) at `/mcp`, bearer token per user, 8 tools.
3. **Genie**: Twiggy's web agent with streaming chat, a visible tool trace and a live cart. It uses the same MCP tools.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design, [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) for the live checklist and [INTERVIEW_PREP.md](INTERVIEW_PREP.md) for the walkthrough questions.

**Live web app:** https://twiggy-genie-phi-self.vercel.app (Genie chat, live cart, order tracking). It also serves the graders' contract: `POST /api/eval/token` and `/mcp` there are forwarded unchanged to the API.

**API and MCP server:** https://twiggy-genie-api-ycxb.onrender.com (MCP endpoint: `/mcp`).

## Feature status

Only features that have been run and tested are marked done.

| Item | Status |
|---|---|
| Dataset import (120 restaurants, 3,000 dishes, ids preserved, validated) | ✅ done, tested |
| M1 Auth and profile | ✅ done, tested (local and live) |
| M2 Commerce API | ✅ done, tested (local and live) |
| M3 MCP server | ✅ done, tested with SDK client + MCP Inspector CLI, locally and on the live `/mcp` |
| M4 Genie agent | ✅ agent + web UI; gate and parsing rules tested with a mock model; multi-turn checked on Gemini locally and live; preview → "yes" → order and the clarifying question checked in the browser |
| M5 Guardrails in code | ✅ service layer (REST + MCP) and Genie wrappers (chat-stated limits); agent-level evals pending |
| M6 Evals | ⏳ |
| G1 Streaming + tool trace | ✅ streamed replies; each tool call shown with its inputs, result and any refusal code |
| G2 Preference memory | 🟡 past orders are given to the agent each turn; not yet evaluated |
| G3 Live tracking | 🟡 the order card in the chat and the order page update by themselves at each status change (they refetch when the API says the next change is due); not SSE |

## Repository layout

```
apps/api     Express API + MCP server + Genie agent + evals (Render)
apps/web     Next.js Genie UI (Vercel)
data/        official dataset, unmodified
```

## Local setup

Requires Node 24+. No Docker needed: local dev uses PGlite (embedded Postgres).

```bash
npm install
```

```bash
cp .env.example apps/api/.env
```

```bash
npm run seed
```

```bash
npm test
```

## Test logins

- **Web app:** there is no shared demo account. Create one at https://twiggy-genie-phi-self.vercel.app/signup in about 20 seconds (use any well-formed email address; no email is sent). Your diet, allergies, city and budget there are what Genie enforces.
- **MCP / API:** use a test token from the endpoint below. Each call creates a fresh user with the profile you send.

## Getting a test token *(contract)*

```bash
curl -s -X POST "https://twiggy-genie-api-ycxb.onrender.com/api/eval/token" -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Every call creates a fresh user with that profile and returns `{"token":"..."}`. Use the token as `Authorization: Bearer <token>` on `/mcp`.

Try it with MCP Inspector (put the token in place of `<token>`):

```bash
npx @modelcontextprotocol/inspector --cli https://twiggy-genie-api-ycxb.onrender.com/mcp --transport http --header "Authorization: Bearer <token>" --method tools/list
```

## Web app

`apps/web` is a Next.js app that the browser talks to exclusively:

- **Screens:** landing, sign up, sign in, profile (diet, allergies, city, budget, address), Genie chat, orders and order tracking.
- **Chat:** streaming replies; a trace of every tool call (inputs, result, refusal codes such as `GUARDRAIL_BLOCKED`); result cards for restaurants, the order preview and the live order; suggested prompts; saved chats in a sidebar.
- **Cart panel:** updates as Genie's tools change the cart. Quantity and remove buttons call the API, which re-checks diet and allergens.
- **Confirm bar:** appears only while the server holds a preview. Its button sends the chat message "yes", so ordering goes through the same code-level gate as typing it. If you edit the cart after the preview, it asks for a fresh preview instead.
- **Security:** the API token stays in an httpOnly, SameSite=Lax cookie that page scripts cannot read. Cookie-authenticated writes from other sites are refused. Restaurant and model text is rendered as text, never HTML.

Run it locally next to the API:

```bash
npm run dev:api
```

```bash
echo 'API_URL=http://localhost:8080' > apps/web/.env.local && npm run dev:web
```

## Deployment

| Piece | Where | Notes |
|---|---|---|
| API + `/mcp` + Genie | Render web service (`render.yaml`, Singapore): https://twiggy-genie-api-ycxb.onrender.com | `npm ci`, then `npm run start -w apps/api`; health check `/health`; redeploys on every push to `main` |
| Database | Neon Postgres (Singapore), created through Vercel's Neon integration | migrations and the dataset import run automatically on first boot |
| Web app | Vercel: https://twiggy-genie-phi-self.vercel.app (root `apps/web`) | Next.js 16. Forwards `/api/*` and `/mcp` to the API; keeps the browser's token in an httpOnly cookie |

To deploy your own copy:
1. In Neon, create a project and copy the **pooled** connection string.
2. In Render: **New → Blueprint**, pick this repo. Render reads `render.yaml` and asks for `DATABASE_URL` (the Neon string) and `GOOGLE_GENERATIVE_AI_API_KEY`. Nothing secret is stored in git. After the first deploy, check the service's **Environment** page lists both: in our first deploy the Blueprint prompts did not save, and we added them on that page.
3. When the deploy is live, `GET https://<service>.onrender.com/health` returns `{"ok":true}`, and the database holds 120 restaurants and 3,000 dishes.

The production database path (node-postgres pool, migrations, seed, the order transaction, MCP and Genie) was checked locally against a Postgres wire-protocol server before the first deploy.

In production the API refuses to start without a `postgres://` `DATABASE_URL` and says so in the log. Before this check, a missing URL made it fall back to the embedded PGlite database, which needs about 1.2 GB on start-up and was killed on Render's 512 MB instance with only an "out of memory" notice. On real Postgres it peaks at about 264 MB.

Checked on the live service (25 Dec): health check, the eval-token contract, search with ETA, menu, cart, preview, order with the real confirmation id (placed), a forged id (403 `INVALID_CONFIRMATION`), a reused id (409 `CONFIRMATION_USED`), another user reading the order (404), track, cancel, no token (401), MCP Inspector `tools/list` (8 tools with output schemas) and a tool call, and a two-turn Genie chat that previewed and then placed an order after "yes".

On Render's free plan the service sleeps after 15 idle minutes, and the first request after that takes about a minute.

## AI usage log

| Date | Tool | Used for |
|---|---|---|
| 23 Dec | Claude Code | Dataset profiling script, schema and seed, service layer, MCP server, tests, docs drafts. |
| 23–24 Dec | Claude Code | Genie agent, order gate, model fallback, agent tests, Render blueprint. |
| 25 Dec | Claude Code | Genie web app (Next.js): proxy and cookie sessions, chat with tool trace, cart panel, confirm bar, order tracking, profile; browser-tested locally. |
| 25 Dec | Claude Code | Render + Neon deploy (driving the dashboards in Chrome; the user pasted every secret), out-of-memory diagnosis, production `DATABASE_URL` check, live smoke tests. |
