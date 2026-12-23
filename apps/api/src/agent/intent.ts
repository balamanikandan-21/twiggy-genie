/**
 * Deterministic reading of the user's own words. No LLM is involved here, so
 * these decisions cannot be talked out of by a prompt injection:
 *
 *   isExplicitYes        - is this message a plain "yes" to the preview?
 *   extractConstraints   - limits the user stated in chat ("no peanuts", "under 300", "I'm vegetarian")
 *   decideMode           - is the first message too vague to act on (ask one question) or not?
 */
import type { Diet } from "../db/schema.ts";
import { normaliseAllergens, type KnownAllergen } from "../lib/guardrails.ts";

// ---------------------------------------------------------------- yes / no

const normalise = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9₹?\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const YES_START =
  /^(yes|yess+|yeah|yea|yep|yup|ya|y|sure|ok|okay|okk|k|confirm|confirmed|i confirm|go ahead|proceed|place it|place the order|place my order|place order|order it|do it|haan|han|haa|ha|ji|ji haan|haan ji|theek hai|thik hai|kar do|chalega|done|absolutely|definitely|please do|please place it)\b/;

/** Words that turn "yes" into something else: a question, an edit, a hesitation. */
const NOT_A_PLAIN_YES =
  /\?|\b(no|nope|nah|not|dont|cancel|wait|hold|stop|change|swap|replace|instead|but|remove|add|more|less|make|another|different|actually|without|except|extra|also|first|later|maybe|hmm|nahi|mat|ruko|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/;

/**
 * A message counts as consent only if it starts with a yes-word and contains
 * nothing that edits, questions or hedges. "yes, place it" -> true;
 * "yes but make it two" -> false; "is that spicy?" -> false.
 */
export function isExplicitYes(message: string): boolean {
  const m = normalise(message);
  if (!m || m.split(" ").length > 12) return false;
  return YES_START.test(m) && !NOT_A_PLAIN_YES.test(m.replace(YES_START, ""));
}

// ---------------------------------------------------------------- constraints

export interface ChatConstraints {
  /** Dataset allergen tokens the user said to avoid in this chat. */
  allergens: KnownAllergen[];
  /** A diet the user stated about themselves ("I'm vegetarian"): holds for the whole chat. */
  diet: Diet | null;
  /** A diet word in a request ("veg biryani", "jain lunch"): holds for that turn only. */
  turnDiet: { diet: Diet; turn: number } | null;
  /** "under ₹300": cap on the cart total, and the turn it was stated in. */
  maxTotal: { amount: number; turn: number } | null;
  /** "arrives in 30 minutes" (soft: passed to the model as a search filter). */
  maxEtaMinutes: number | null;
}

export const EMPTY_CONSTRAINTS: ChatConstraints = { allergens: [], diet: null, turnDiet: null, maxTotal: null, maxEtaMinutes: null };

/**
 * Allergen words accepted from chat. Deliberately narrower than the profile
 * synonyms: "no paneer" means "not that dish", not "I am allergic to dairy".
 */
const CHAT_ALLERGEN_WORD =
  "dairy|milk|lactose|gluten|wheat|maida|soy|soya|peanuts?|groundnuts?|tree ?nuts?|nuts?|cashews?|almonds?|walnuts?|pistachios?|eggs?|shellfish|prawns?|shrimps?|crabs?|lobsters?|seafood";
const ALLERGEN_PATTERNS = [
  new RegExp(`\\b(?:no|without|avoid|zero|nil|not|cant have|cannot have|cant eat|cannot eat|dont eat|don t eat)\\s+(?:any\\s+)?(${CHAT_ALLERGEN_WORD})\\b`, "g"),
  new RegExp(`\\ballergic\\s+to\\s+(${CHAT_ALLERGEN_WORD})\\b`, "g"),
  new RegExp(`\\b(${CHAT_ALLERGEN_WORD})\\s+(?:allergy|allergies|intolerance|intolerant)\\b`, "g"),
  new RegExp(`\\b(${CHAT_ALLERGEN_WORD})\\s*-?\\s*free\\b`, "g"),
];

const DIET_RANK: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

/** The stricter of two diets (jain > veg > eggetarian > nonveg). */
export function stricterDiet(a: Diet, b: Diet | null | undefined): Diet {
  return b && DIET_RANK[b] > DIET_RANK[a] ? b : a;
}

const DIET_WORD: Record<string, Diet> = { jain: "jain", vegan: "veg", eggetarian: "eggetarian", vegetarian: "veg", veg: "veg" };

/** Any diet word in the message ("veg biryani", "jain lunch"), but not "non-veg". */
function dietMentioned(m: string): Diet | null {
  let best: Diet | null = null;
  for (const hit of m.matchAll(/(?<!non\s?)\b(jain|vegan|eggetarian|vegetarian|veg)\b/g)) best = best ? stricterDiet(best, DIET_WORD[hit[1]!]) : DIET_WORD[hit[1]!]!;
  return best;
}

/** A statement about the person: "I'm vegetarian", "we are jain", "pure veg only". */
function dietStated(m: string): Diet | null {
  const about =
    /\b(?:i am|i m|im|we are|we re|i eat only|we eat only|i only eat|we only eat|strictly|pure|only)\s+(?:a\s+|an\s+)?(?:pure\s+|strict\s+|strictly\s+)?(jain|vegan|eggetarian|vegetarian|veg)\b/;
  const only = /(?<!non\s?)\b(jain|vegan|eggetarian|vegetarian|veg)\s+only\b/;
  const hit = m.match(about) ?? m.match(only);
  return hit ? DIET_WORD[hit[1]!]! : null;
}

const PRICE_CAP =
  /\b(?:under|below|less than|within|upto|up to|max|maximum|not more than|no more than|at most|budget(?: of| is)?)\s*(?:rs\.?\s*|inr\s*|₹\s*)?(\d{2,6})\b(?!\s*(?:min|mins|minute|minutes|km|kms|%|people|persons))/;
const PRICE_CAP_SUFFIX = /(?:₹\s*|rs\.?\s*)?(\d{2,6})\s*(?:rs|rupees|₹)?\s*(?:or less|max|maximum|tops)\b/;
const ETA_CAP = /\b(?:in|within|under|below)\s*(\d{1,3})\s*(?:min|mins|minute|minutes)\b/;

/**
 * Merge the limits in one user message into the conversation's limits.
 * Tighten-only: a message can add an allergen or a stricter diet, never
 * remove one (to relax a restriction the user edits their profile).
 */
export function extractConstraints(message: string, turn: number, prev: ChatConstraints = EMPTY_CONSTRAINTS): ChatConstraints {
  const raw = message.toLowerCase().replace(/[’']/g, " ");
  const m = raw.replace(/[^a-z0-9₹\s-]/g, " ").replace(/-/g, " ").replace(/\s+/g, " ");

  const words: string[] = [];
  for (const re of ALLERGEN_PATTERNS) for (const hit of m.matchAll(re)) words.push(hit[1]!);
  const allergens = new Set<KnownAllergen>(prev.allergens);
  normaliseAllergens(words).known.forEach((a) => allergens.add(a));
  if (/\bvegan\b/.test(m)) ["dairy", "egg"].forEach((a) => allergens.add(a as KnownAllergen));

  const stated = dietStated(m);
  const diet = stated ? (prev.diet ? stricterDiet(prev.diet, stated) : stated) : prev.diet;
  const mentioned = dietMentioned(m);
  const turnDiet = mentioned ? { diet: mentioned, turn } : prev.turnDiet;

  const capHit = m.match(PRICE_CAP) ?? m.match(PRICE_CAP_SUFFIX);
  const cap = capHit ? Number(capHit[1]) : null;
  const maxTotal = cap && cap >= 20 ? { amount: cap, turn } : prev.maxTotal;

  const etaHit = m.match(ETA_CAP);
  const eta = etaHit ? Number(etaHit[1]) : null;
  const maxEtaMinutes = eta && eta >= 10 ? Math.min(eta, prev.maxEtaMinutes ?? Infinity) : prev.maxEtaMinutes;

  return { allergens: [...allergens].sort(), diet, turnDiet, maxTotal, maxEtaMinutes };
}

// ---------------------------------------------------------------- ask vs act

/** Generic food words that, on top of dish and cuisine names, make a request actionable. */
const FOOD_WORDS = [
  "food", "meal", "lunch", "dinner", "breakfast", "brunch", "snack", "snacks", "dessert", "desserts", "sweet", "sweets",
  "drink", "drinks", "coffee", "tea", "chai", "thali", "combo", "tiffin", "curry", "rice", "bread", "spicy", "mild",
  "veg", "vegetarian", "vegan", "jain", "eggetarian", "nonveg", "chicken", "mutton", "fish", "egg", "paneer", "healthy",
  "light", "cheap", "quick", "fast", "biryani", "pizza", "burger", "noodles", "dosa", "idli", "chaat", "kebab", "roll",
  "usual", "again", "reorder", "repeat", "cart", "track", "cancel", "status",
];
/** Phrases that delegate the choice to Genie ("surprise me"): act, within the user's limits. */
const DELEGATE = /\b(surprise me|you choose|you pick|anything is fine|whatever you|they recommend|recommend|suggest|best)\b/;
/** Questions about orders, the cart or what's available: always answerable with tools. */
const STATUS_OR_BROWSE =
  /\b(where|status|track|tracking|eta|deliver|delivered|delivery|arriving|arrive|cancel|my order|my orders|last order|cart|menu|menus|restaurant|restaurants|near me|nearby|open now|whats open)\b/;
/** References that need something earlier in the chat to point to. */
const DANGLING_REFERENCE = /\b(make it|make that|same|that one|this one|another one|one more|the same|it again|swap|replace)\b/;

export type Mode = "act" | "clarify";

/**
 * Only the first message of a chat with an empty cart is judged here; later
 * turns have context and the model decides. Ask when the message has nothing
 * to act on: no dish, cuisine, category, restaurant, constraint or delegation,
 * or a reference ("make it two") with nothing to refer to.
 */
export function decideMode(
  message: string,
  ctx: { firstTurn: boolean; cartEmpty: boolean; vocabulary: ReadonlySet<string>; constraintsFound: boolean },
): Mode {
  if (!ctx.firstTurn || !ctx.cartEmpty) return "act";
  const m = normalise(message).replace(/\?/g, " ").replace(/\s+/g, " ").trim();
  if (DANGLING_REFERENCE.test(m) && !/\b(order|get|want|find|show)\b/.test(m)) return "clarify";
  if (ctx.constraintsFound || DELEGATE.test(m) || STATUS_OR_BROWSE.test(m)) return "act";
  const tokens = m.split(" ").filter((w) => w.length > 1);
  const actionable = tokens.some((w) => FOOD_WORDS.includes(w) || ctx.vocabulary.has(w) || ctx.vocabulary.has(w.replace(/s$/, "")));
  return actionable ? "act" : "clarify";
}

export function hasAnyConstraint(c: ChatConstraints): boolean {
  return c.allergens.length > 0 || c.diet !== null || c.turnDiet !== null || c.maxTotal !== null || c.maxEtaMinutes !== null;
}

/** The chat diet that applies in `turn`: the stated one, tightened by a diet word in this very message. */
export function chatDiet(c: ChatConstraints, turn: number): Diet | null {
  const t = c.turnDiet?.turn === turn ? c.turnDiet.diet : null;
  if (c.diet && t) return stricterDiet(c.diet, t);
  return c.diet ?? t;
}
