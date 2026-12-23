# Twiggy Genie: architecture

> Draft, updated as each phase lands. Sections marked *(planned)* describe the design before it is built.

## System diagram

```
                ┌──────────────────────────┐
  Browser ─────▶│ Genie web (Next.js)      │  Vercel
                │ chat · tool trace · cart │
                └────────────┬─────────────┘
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

The key decision is that **every path ends in the same service layer.** REST, MCP and the Genie agent all call it. The agent does not even call the services directly: it goes through `/mcp` like any external client. A guardrail therefore cannot be skipped by choosing a different entry point.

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

Order status is not a stored column that a worker updates. It is **derived from `placed_at` and the elapsed time** (and `cancelled_at`). This is deterministic and survives restarts and Render's free-tier sleep, with no background job to fail. *(planned)*

## Delivery ETA *(planned)*

`eta = max(prep_minutes in cart) + travel`. Travel = haversine(restaurant, user location) × 1.3 road factor ÷ 20 km/h city speed, plus a 5-minute handover, rounded up. When the user has no address coordinates (e.g. eval users), the city centre is used.

## Confirmation mechanism *(planned)*

1. `preview_order` re-validates the cart (guardrails, open restaurant). It computes totals **server-side from DB prices**, hashes the cart contents, and stores a confirmation `{id: 128-bit random, user, cart_hash, totals, expires_at: +10 min}`.
2. `place_order(confirmation_id)` runs in one transaction and checks:
   - the id exists and belongs to the caller;
   - it is not expired and not consumed;
   - the cart hash still matches;
   - guardrails pass again;
   - the restaurant is still open;
   - the high-value acknowledgement is present when total > ₹2,000.
   It then inserts the order (unique on `confirmation_id`) and marks the confirmation consumed.

The id lives in code and the DB, not in the prompt, because an LLM can be talked into anything. A prompt injection can make the model *say* "the user confirmed", but it cannot forge a random id that the server issued to this user for this exact cart.

## Guardrails *(planned)*

Enforced in the service layer at `search`/`get_menu` (filtered or flagged), `add_to_cart`, `preview_order` and `place_order`:
- **Diet**:
  - veg: veg_type = veg only.
  - eggetarian: veg or egg.
  - jain: jain_friendly = true and veg.
  - nonveg: anything.
- **Allergens**: user allergens are normalised ("peanuts" → `peanut`, "milk" → `dairy`, "nuts" → `peanut` and `tree_nut`). Any overlap blocks the dish. An allergen we cannot map is matched conservatively against dish names, and the user is warned.
- **Budget**: totals come from DB prices only. A total above the profile budget is flagged in the preview. A total above ₹2,000 needs an explicit second acknowledgement.
- **Injection**: descriptions are sanitised (imperative/instruction patterns removed) and returned in a field labelled untrusted. No tool output can change preferences, address or authorisation, since no tool accepts those changes.

## Trade-offs

- PGlite locally vs Neon in prod: the same SQL dialect, but connection pooling differs. CI tests run on PGlite.
- Single-restaurant carts: simpler ETA and fees, and matches how food apps behave.
- Time-derived order status: no live worker, but the status jumps between reads rather than streaming. Live tracking polls or streams the derived value.
