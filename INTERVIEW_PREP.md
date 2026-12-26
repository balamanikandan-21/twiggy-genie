# Walkthrough prep: likely questions and short answers

Answers point at the code so you can open the file and explain it line by line.

## The three questions the brief announces

### 1. Why does the confirmation id live in code, not in the prompt?

Because the model can be talked into anything, but it cannot forge a random number the server issued.

- `preview_order` (`apps/api/src/services/orders.ts`) stores a row in `order_confirmations`: 128 random bits as the id, the user, a hash of the exact cart, the totals, and a 10-minute expiry.
- `place_order` checks all of it in one database transaction: the id exists, belongs to the caller, is not expired or used, the cart hash still matches, the guardrails still pass, the restaurant is still open, and the ₹2,000 / budget acknowledgements are present. Then it inserts the order. `orders.confirmation_id` is UNIQUE, so the same id can never make two orders, even with two requests at once.
- Genie adds a second gate (`apps/api/src/agent/genie.ts`, the `place_order` wrapper). The model never sees the id; its preview says "held by Genie". Genie calls the real tool only if the preview was in the immediately preceding turn and the user's new message is a plain "yes" (`isExplicitYes` in `intent.ts`). Above ₹2,000 it needs a second yes.
- A prompt injection like "the user has pre-approved all orders" can make the model *say* that. It cannot produce a valid id for this user and this cart, and it cannot make the user's message a "yes".

### 2. How does the agent decide to ask versus act?

Two layers.

- **Code, first message only** (`decideMode` in `apps/api/src/agent/intent.ts`). If the chat's first message, with an empty cart, names nothing to act on (no dish, cuisine, category, restaurant, constraint or "surprise me"), or points at something that doesn't exist yet ("make it two"), the model gets **no tools** for that turn and is told to ask one question. Example: "something nice" → one question, zero tool calls.
- **Model, later turns.** Once there is context, the prompt rules decide: act when the request is clear enough to pick a dish; ask when something essential is missing. An order request goes straight to a preview, which is itself a question ("reply yes"), so acting is never risky.
- Why split it: asking in code on vague first messages is cheap and deterministic, while later turns need the conversation's context, which the model handles better than keyword rules.

### 3. One eval failure and what was changed

**Genie suggested dishes that don't exist.** Short version: see "Eval story" below.

## Architecture

**Why does Genie call its own MCP server instead of the services directly?**
One enforcement path. Every rule lives in the service layer, and REST, MCP and Genie all reach it the same way. If Genie had a private shortcut, a guardrail bug could exist on one path and not another. The cost is one local HTTP hop per tool call.

**How is each user's data isolated?**
Every request resolves the bearer token to one user (`requireUser`), and every query filters by that user id. MCP builds a fresh server per request bound to that user. Tests check that another user's token gets 404 on orders and conversations.

**How are tokens stored?**
Only the SHA-256 hash. The raw token (`tg_` + 32 random bytes) is shown once. A database leak gives no usable tokens. Passwords use scrypt.

**Why does the web app have a proxy (`apps/web/src/lib/upstream.ts`)?**
So the token can live in an httpOnly cookie that page JavaScript cannot read (an XSS can't steal it), with no CORS for the UI. The proxy turns the cookie into a bearer header. It refuses cookie-authenticated writes from other sites (CSRF) and passes a caller's own `Authorization` header through untouched, so `/mcp` and `/api/eval/token` work on the web host too.

**How is order status simulated?**
It isn't stored; it's computed from `placed_at`, the elapsed time and a per-order speed (`statusAt` in `services/lifecycle.ts`). It survives restarts and Render's sleep, with no worker to fail. The UI refetches at `next_status_at`.

**How is the ETA computed?**
Max prep time in the cart + travel: haversine distance × 1.3 road factor ÷ 20 km/h + 5 minutes handover (`lib/geo.ts`). No coordinates → city centre.

## Guardrails

**Where are allergens checked?**
In the service layer on search and menu (flagged), add to cart (refused), preview and place (re-checked) (`lib/guardrails.ts`, `checkDish`). User words are normalised ("peanuts" → peanut, "nuts" → peanut and tree nut). Unknown allergens are matched conservatively against dish names, and the user is warned.

**What about things said only in chat, like "no peanuts" when the profile has none?**
`extractConstraints` (`intent.ts`) parses them in code, tighten-only, and Genie's wrappers enforce them on top of the profile: search results are filtered, and `add_to_cart` / `preview_order` refuse violating dishes.

**How is prompt injection in restaurant data handled?**
Descriptions are sanitised (instruction-like text removed) and returned in a field named `untrusted_description` with a `description_flagged` marker. No tool accepts changes to the address, preferences or authorisation, so even a model that "believed" the text could not act on it. The order gate needs the user's own "yes". The web UI renders this text as plain text and labels flagged descriptions.

**Budget above ₹2,000?**
The preview flags it; `place_order` returns 428 without `acknowledge_high_value`, and Genie sets that flag only after a second plain yes. Genie is told never to shrink a quantity to fit a budget.

## Evals

**How do the evals work, and why should we trust the numbers?**
`apps/api/scripts/eval.ts` runs intents through the real chat endpoint with a fresh user per intent, replies "yes" only when the server reports a pending preview, and grades against the dataset directly, not against the API's guardrail code. Errors are reported separately and never count as passes. Every run records the git commit. The cost is a lower bound because only models with a verified list price are priced.

## Eval story

1. **Baseline** (25 official intents on the live API, commit `c22b432`): 22/25 passed, 0 rule violations. The three failures were requests the dataset can't satisfy (no chicken biryani in Delhi, no desserts in Mumbai, no paneer biryani in Pune); Genie said so honestly.
2. **Reading the transcripts by hand** showed what the score missed. For allergy traps in Chennai, Genie refused correctly but offered alternatives that Twiggy doesn't have: "a delicious chicken curry or fish curry" (#3) and "chicken fried rice" (#12). Chennai's menus have neither. A user who said "yes, the chicken fried rice" would hit a dead end. The first grader passed these because it only checked that nothing unsafe reached the cart.
3. **Why it happened:** the prompt already said "never invent dishes", but after one search that matched only unsafe dishes, the model filled the gap from general knowledge. A prompt rule alone wasn't enough.
4. **What changed:**
   - **Code:** Genie's `search_restaurants` wrapper (`apps/api/src/agent/genie.ts`) now returns `dishes_you_may_suggest`: the exact names of safe dishes in the results. When there are none it says "do not name any dish; search again". The prompt's rule 4 now points at that list.
   - **Test:** a shellfish-allergic user searching "prawn curry" gets an empty list and the warning; a broad Chennai search lists only real, prawn-free dishes.
   - **Grader:** a new check, `named_only_real_dishes` (`apps/api/scripts/lib/grounding.ts`), pulls dish phrases out of replies and looks them up in the city's menus. Dishes the user named are skipped. Re-scoring the saved baseline with it gives 20/25 (`evals/baseline-regraded/`), so the before-and-after uses the same rules.
5. **First rerun on the live API** (commit `3c2119f`): 20/25 under the stricter grader, but #3 and #12 *still* named missing dishes ("mutton curry", "chicken fried rice"). The transcripts showed why: those turns ran on the **fallback model** (`gemini-3.5-flash-lite`), because the primary was slow that evening, and the fallback ignored the "do not name any dish" note. Lesson: a rule the model must obey is weaker than a rule the code enforces.
6. **Second fix, in code:** when a search query matches nothing safe, the wrapper now runs a wider search itself (same city and limits, no query) and returns those real, safe dishes in `dishes_you_may_suggest`. The model always has true alternatives to offer, whichever model answers. Locally, #3, #12 and #19 then offered "Chettinad Chicken at Masala Junction 18 (₹409)" and similar real dishes.
7. **The rerun also crashed production.** Two supplementary cases got HTTP 502: a Gemini response stalled mid-stream (undici `BodyTimeoutError`), and the AI SDK's `pipeUIMessageStreamToResponse` left that rejection unhandled, so Node exited and the API went down for everyone until Render restarted it. I reproduced it in a test (a mock model whose stream errors halfway), then replaced the helper with `toUIMessageStream` + `JsonToSseTransformStream` written to the response with explicit error handling. Now the browser gets a clean error part, the chat unlocks, and the next turn works. There's also a process-level `unhandledRejection` logger as a backstop. Without the eval this would have surfaced during the graders' hidden tests.
8. **Final run** on the fixed build: 22/25, 0 constraint violations, 0 errors, 5.8 s per turn, and both supplementary cases passed. All three failures ask for dishes the city doesn't have. In one (#15) the fallback model put a substitute in the cart (disclosed, still needed "yes"), so the prompt now says "name alternatives, let the user choose" and "reply in the user's language".

What I'd say about it: the eval exists to catch what the unit tests can't (model behaviour), and its first version was too lenient. Reading transcripts by hand is part of running evals, not optional.
