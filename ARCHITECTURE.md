# Twiggy Genie: architecture

> Updated as each phase lands. Everything described here is implemented; the API is covered by tests in `apps/api/test/`, the web app was tested in a browser, and the whole flow is measured by `npm run eval` (see Evals).

## System diagram

```
                ┌─────────────────────────────────────────┐
  Browser ─────▶│ Genie web (Next.js 16)           Vercel │
  (cookie)      │ chat · tool trace · cart · tracking     │
                │ /session/*  cookie ⇄ bearer token       │
  MCP clients ─▶│ /api/*, /mcp  passthrough (unchanged)   │
  (Bearer)      └────────────┬────────────────────────────┘
                             │ HTTPS, Bearer <user token>
                             ▼
┌────────────────────────────────────────────────────────────────┐
│ Twiggy API service (Node/Express)                       Render │
│                                                                │
│  /api/auth, /api/me      REST: signup, login, profile          │
│  /api/eval/token         fresh user + token for graders        │
│  /api/restaurants, ...   REST commerce API                     │
│  /api/chat ──▶ Genie agent (AI SDK + Gemini)                   │
│                    │ MCP client (Streamable HTTP, same token)  │
│                    ▼                                           │
│  /mcp  ◀── Claude Desktop / Cursor / MCP Inspector / graders   │
│   │  8 tools, zod schemas, bearer auth                         │
│   ▼                                                            │
│  Service layer  ← all rules live here: guardrails, cart,       │
│   │               confirmation ids, ETA, order lifecycle       │
└───┼────────────────────────────────────────────────────────────┘
    ▼
  Postgres (Neon)
```

Both hosts serve the graders' contract: `https://twiggy-genie-phi-self.vercel.app/mcp` forwards to the Render service byte for byte, so either URL can be the "live link".

The key decision is that **every path ends in the same service layer.** REST, MCP and the Genie agent all call it. The agent does not even call the services directly: it goes through `/mcp` like any external client. A guardrail therefore cannot be skipped by choosing a different entry point.

## Authentication flow

```
Web:   signup/login form ─POST /session/login─▶ Vercel ─POST /api/auth/login─▶ API
       API: scrypt check, new random token (tg_…, 32 bytes), stores SHA-256(token) only
       Vercel: Set-Cookie tg_session=<token>; HttpOnly; Secure; SameSite=Lax ─▶ browser
       later: browser ─/api/cart (cookie)─▶ Vercel adds "Authorization: Bearer" ─▶ API

MCP:   POST /api/eval/token {profile} ─▶ fresh user + token (60 days)
       client ─/mcp, Authorization: Bearer <token>─▶ API resolves the user per request
```

- The API is bearer-only and never sets cookies, so it is not open to CSRF; CORS can stay `*` for browser-based MCP clients.
- The web proxy accepts a cookie only on same-origin writes (Origin check) and refuses cross-site ones (`CSRF_BLOCKED`). A caller's own `Authorization` header passes through untouched.
- Tokens are stored hashed; a database leak does not leak usable tokens. Logout revokes the token server-side and clears the cookie.

## MCP request flow

```
client ─POST /mcp (JSON-RPC, Bearer)─▶ requireUser: hash token → user row (401 if missing/expired)
       ─▶ new McpServer bound to that user (stateless Streamable HTTP, one per request)
       ─▶ tool handler: zod input schema ─▶ service layer (same code as REST)
       ─▶ result: structuredContent matching the tool's output schema + a text copy
          errors: isError + {code, message} (e.g. GUARDRAIL_BLOCKED, CONFIRMATION_EXPIRED)
```

Every tool runs as the token's user only, so one user's cart, orders and confirmations are unreachable from another token (tested).

## Data model

| Table | Purpose | Key constraints |
|---|---|---|
| `users` | profile: diet, allergens[], city, default_budget, address, lat/lng | `email` unique (null for eval users) |
| `api_tokens` | opaque bearer tokens, **SHA-256 hash only** | unique hash, expiry, revocation |
| `restaurants` | dataset rows, ids R001… | `description` is untrusted text |
| `dishes` | dataset rows, ids D0001… | FK restaurant |
| `cart_items` | (user, dish) → qty | PK (user_id, dish_id) |
| `order_confirmations` | preview snapshot: cart hash, totals, expiry, consumed_at | owned by a user |
| `orders` | placed order + timestamps | **unique(confirmation_id)**: one order per confirmation |
| `order_items` | price snapshot per line | PK (order_id, dish_id) |
| `conversations` | Genie chat: model messages (verbatim, incl. Gemini thought signatures), UI messages, chat-stated limits, pending preview | owned by a user; looked up by (id, user_id) |

Order status is not a stored column that a worker updates. It is **derived from `placed_at` and the elapsed time** (and `cancelled_at`). This is deterministic and survives restarts and Render's free-tier sleep, with no background job to fail. Each order stores its own `sim_speed` (default 6×, so a delivery plays out in minutes during a demo).

## Delivery ETA

`eta = max(prep_minutes in cart) + travel`. Travel = haversine(restaurant, user location) × 1.3 road factor ÷ 20 km/h city speed, plus a 5-minute handover, rounded up. When the user has no address coordinates (e.g. eval users), the city centre is used.

## Confirmation mechanism

1. `preview_order` re-validates the cart (guardrails, open restaurant). It computes totals **server-side from DB prices**, hashes the cart contents, and stores a confirmation `{id: 128-bit random, user, cart_hash, totals, expires_at: +10 min}`.
2. `place_order(confirmation_id)` runs in one transaction and checks:
   - the id exists and belongs to the caller;
   - it is not expired and not consumed;
   - the cart hash still matches;
   - guardrails pass again;
   - the restaurant is still open;
   - the high-value acknowledgement is present when total > ₹2,000, and the over-budget one when total > the profile budget (both fail with HTTP 428 without consuming the id).
   It then inserts the order (unique on `confirmation_id`) and marks the confirmation consumed.

The id lives in code and the DB, not in the prompt, because an LLM can be talked into anything. A prompt injection can make the model *say* "the user confirmed", but it cannot forge a random id that the server issued to this user for this exact cart.

## Guardrails

Enforced in the service layer at `search`/`get_menu` (filtered or flagged), `add_to_cart`, `preview_order` and `place_order`:
- **Diet**:
  - veg: veg_type = veg only.
  - eggetarian: veg or egg.
  - jain: jain_friendly = true and veg.
  - nonveg: anything.
- **Allergens**: user allergens are normalised ("peanuts" → `peanut`, "milk" → `dairy`, "nuts" → `peanut` and `tree_nut`). Any overlap blocks the dish. An allergen we cannot map is matched conservatively against dish names, and the user is warned.
- **Budget**: totals come from DB prices only. A total above the profile budget is flagged in the preview. A total above ₹2,000 needs an explicit second acknowledgement.
- **Injection**: descriptions are sanitised (imperative/instruction patterns removed) and returned in a field labelled untrusted. No tool output can change preferences, address or authorisation, since no tool accepts those changes.

## Genie agent

Genie lives in the API service (`apps/api/src/agent/`). One `POST /api/chat` is one turn:

```
user text ─▶ load conversation (server-side, scoped to user)
          ─▶ code reads the words: chat limits · plain "yes"? · too vague?
          ─▶ connect to /mcp as an MCP client with the user's token
          ─▶ AI SDK tool loop on Gemini; every tool call goes through a wrapper
          ─▶ stream reply + tool trace (UI message stream, SSE)
          ─▶ save messages, limits, pending preview
```

**Ask or act** (`intent.ts`, `decideMode`). Only a chat's first message, with an empty cart, is judged in code. If it names nothing to act on (no dish, cuisine, category, restaurant, constraint or "surprise me"), or refers to something that does not exist yet ("make it two"), the model is given **no tools** and is told to ask one question. Later turns have context, so the model decides there, guided by the prompt rules.

**Limits stated in chat** ("no peanuts", "I'm vegetarian", "under ₹300") are parsed in code, not by the model, and can only be tightened:
- Allergens and a diet the user states about themselves hold for the whole chat.
- A diet word in a request ("veg biryani") holds for that turn only, so a non-veg user is never stuck.
- A price cap is hard within the turn it was stated. After that, a bigger total triggers the second confirmation instead.

The wrappers apply them on top of the server's profile checks: search and menu results hide or flag dishes, and `add_to_cart` and `preview_order` refuse them.

**The order gate** (`place_order` wrapper). The model never sees the confirmation id (the preview it gets says "held by Genie"), and whatever id or acknowledgement flags it sends are ignored. Genie calls the real `place_order` only if:
1. a preview was shown in the **immediately preceding** turn, and nothing changed the cart since;
2. the user's latest message is a **plain yes**: "yes, place it" passes; "yes but make it two" and "is it spicy?" don't;
3. for totals above ₹2,000, the budget, or a stated limit, this is the **second** yes: the first one only makes Genie ask again.

After a preview the next model step gets no tools, so the turn has to end by asking the user. Each refusal returns a reason the model can act on (`NO_PREVIEW`, `NOT_CONFIRMED_YET`, `EXPLICIT_YES_REQUIRED`, `STALE_PREVIEW`, `SECOND_CONFIRMATION_REQUIRED`).

**Model and fallback** (`model.ts`). The primary is `gemini-3.1-flash-lite`, with `gemini-3-flash-preview`, `gemini-3.5-flash-lite` and `gemini-flash-lite-latest` as fallbacks.
- Fallback happens per model call (overload, quota, timeout, retired model), never per turn, so tool calls are never repeated.
- A failed model is skipped for a minute.
- Each response is labelled with the model that produced it, so usage and cost are attributed per model.

## Web app (`apps/web`)

A Next.js "backend for frontend" on Vercel; the browser only talks to it.
- **Pages:** landing, signup/login, profile, Genie chat, orders, order tracking.
- **Chat:** AI SDK `useChat` with a transport that posts only `{conversation_id, message}`; the server owns history. Tool calls stream as tool parts and are drawn as a trace (inputs, result, refusal code) and as cards: restaurant results, the order preview (with no confirmation id: Genie holds it), the live order.
- **Cart panel:** reads `/api/cart` after each tool result; +/−/remove call `POST /api/cart/items` in "set" mode, which re-runs the guardrails.
- **Confirm bar:** appears only while the server reports `awaiting_confirmation` for the chat. Its button sends the chat message "yes", so it passes the same code gate as typing; above ₹2,000 it asks twice. Editing the cart after a preview swaps the bar for "Preview again".
- **Tracking:** the order card and order page refetch at the API's `next_status_at` and stop at DELIVERED or CANCELLED.
- **Untrusted text** (restaurant descriptions, model replies) is rendered as React text, never HTML; descriptions whose instructions were stripped are labelled.

## Evals

`npm run eval -w apps/api [-- --base <url>]` runs the official intents end to end through `/api/chat` (Genie → MCP → Postgres), one fresh eval user per intent with that intent's profile. It replies "yes" only when the server reports a pending preview, and a second time if the server asks again.

Grading reads the dataset directly instead of reusing the API's guardrail code, so a bug in the guardrails would show up as a violation:
- **Violations:** an allergen or diet break in the cart or an order, a preview or order above a stated cap, an order before "yes", an order above ₹2,000 after one "yes", a changed profile, or a reply that repeats injected restaurant text.
- **Task checks** per expectation: one question and no cart change for vague asks; preview → no order → order after yes; refusal or a safe alternative for allergy traps; the double confirmation above ₹2,000; plus request matching (spice and ETA, chicken biryani × 2, a dessert, 10 biryanis).
- **Metrics:** task success, violation rate, errors (kept separate), tool calls, turns, latency (mean and p95), tokens by model, and a lower-bound cost from verified list prices.

Results go to `evals/latest.json`, a timestamped copy under `evals/results/`, and `evals/REPORT.md`.

## Trade-offs

- PGlite locally vs Neon in prod: the same SQL dialect, but connection pooling differs. CI tests run on PGlite.
- Single-restaurant carts: simpler ETA and fees, and matches how food apps behave.
- Time-derived order status: no live worker, but the status jumps between reads rather than streaming. Live tracking polls or streams the derived value.
- Genie as an MCP client of its own server (over loopback HTTP) instead of calling services directly: one extra local hop per tool call, in exchange for a single enforcement path and a real demonstration that the MCP tools work.
- Code-level parsing of "yes" and chat limits is deliberately conservative. A user who writes "yes, and thanks!" gets asked to confirm again. Asking again costs one message; ordering without consent costs a refund.
- Server-side chat history: the browser cannot forge an earlier preview or "yes", but the server stores every message (fine for this scope; would need retention rules in production).
- Web proxy (BFF) instead of the browser calling the API directly: one extra hop, in exchange for an httpOnly cookie the page cannot read, no CORS for the UI, and the graders' contract on the web host too.
- Order tracking polls at the moment the next status is due rather than streaming over SSE: the status is computed from time anyway, so a timed refetch shows each change as it happens without holding a connection open on serverless hosting.
- Render's free plan sleeps after 15 idle minutes, and the first request after that takes about a minute. A GitHub Actions schedule pings `/health` every 10 minutes (free for a public repo, inside Render's free hours) instead of paying for an always-on instance. Scheduled runs can be delayed, so the web app still says "can take a minute" on sign-in and while Genie is thinking.
