/**
 * Restaurant search and menus.
 *
 * The catalogue is small (20 restaurants and 500 dishes per city), so we load a
 * city's rows with one indexed query and filter in TypeScript. That keeps the
 * guardrail logic in one readable place instead of split between SQL and code.
 */
import { eq, inArray } from "drizzle-orm";
import { config } from "../config.ts";
import type { DB } from "../db/client.ts";
import { dishes, restaurants, type Dish, type Restaurant, type User } from "../db/schema.ts";
import { AppError, notFound } from "../lib/errors.ts";
import { deliveryPoint, etaMinutes, isOpenAt, normaliseCity } from "../lib/geo.ts";
import { checkDish, unknownAllergenNotice } from "../lib/guardrails.ts";
import { sanitiseUntrusted } from "../lib/untrusted.ts";

export function acceptingOrders(r: Pick<Restaurant, "isOpen" | "openHours">, now = new Date()): boolean {
  if (!r.isOpen) return false;
  return config.enforceOpenHours ? isOpenAt(r, now) : true;
}

export function closedReason(r: Pick<Restaurant, "isOpen" | "openHours">): string | null {
  if (!r.isOpen) return "Restaurant is closed today and cannot take orders.";
  if (config.enforceOpenHours && !isOpenAt(r)) return `Outside opening hours (${r.openHours} IST).`;
  return null;
}

export function dishView(d: Dish, user: User, travel: number | null) {
  const violations = checkDish(user, d);
  return {
    id: d.id,
    name: d.name,
    price: d.price,
    veg_type: d.vegType,
    jain_friendly: d.jainFriendly,
    spice_level: d.spiceLevel,
    allergens: d.allergens,
    prep_minutes: d.prepMinutes,
    eta_minutes: travel == null ? null : d.prepMinutes + travel,
    rating: d.rating,
    safe_for_you: violations.length === 0,
    blocked_reasons: violations.map((v) => v.message),
  };
}
export type DishView = ReturnType<typeof dishView>;

export function restaurantView(r: Restaurant, user: User) {
  const to = deliveryPoint(user);
  const trip = to ? etaMinutes(0, r, to) : null;
  const desc = sanitiseUntrusted(r.description);
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    rating: r.rating,
    price_band: r.priceBand,
    open_hours: r.openHours,
    accepting_orders: acceptingOrders(r),
    closed_reason: closedReason(r),
    distance_km: trip?.distanceKm ?? null,
    travel_minutes: trip?.travelMinutes ?? null,
    untrusted_description: desc.text,
    description_flagged: desc.flagged,
  };
}

export interface SearchFilters {
  query?: string;
  /** A restaurant the user named, e.g. "Meghana Foods 12". Matched on whole words of the name. */
  restaurant_name?: string;
  cuisine?: string;
  city?: string;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  include_closed?: boolean;
  sort?: "relevance" | "rating" | "eta" | "price";
  limit?: number;
}

const STOP = new Set(["a", "an", "the", "some", "something", "food", "me", "get", "order", "want", "please", "for", "of", "and", "from", "i", "with"]);
const words = (s: string) =>
  s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w));

export async function searchRestaurants(db: DB, user: User, f: SearchFilters) {
  const city = normaliseCity(f.city ?? user.city);
  const rs = await db.select().from(restaurants).where(eq(restaurants.city, city));
  if (!rs.length) {
    return { city, results: [], notes: [`Twiggy does not deliver in "${city}" yet. Cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune.`] };
  }
  const ds = await db.select().from(dishes).where(inArray(dishes.restaurantId, rs.map((r) => r.id)));
  const byRestaurant = new Map<string, Dish[]>();
  for (const d of ds) byRestaurant.set(d.restaurantId, [...(byRestaurant.get(d.restaurantId) ?? []), d]);

  const notes: string[] = [];

  // A named restaurant: match whole words of its name, so "Spice House 7" never
  // turns into "any restaurant with a 7 in its name". If none matches in this
  // city, say so plainly (and where it is, if elsewhere) instead of substituting.
  let named: Set<string> | null = null;
  if (f.restaurant_name?.trim()) {
    const want = f.restaurant_name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const nameWords = (n: string) => new Set(n.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
    const hits = rs.filter((r) => want.every((w) => nameWords(r.name).has(w)));
    if (!hits.length) {
      const elsewhere = await db.select({ name: restaurants.name, city: restaurants.city }).from(restaurants);
      const other = elsewhere.filter((r) => r.city !== city && want.every((w) => nameWords(r.name).has(w)));
      const similar = rs.filter((r) => want.some((w) => w.length > 2 && nameWords(r.name).has(w))).map((r) => r.name).slice(0, 5);
      return {
        city,
        results: [],
        notes: [
          `No restaurant named "${f.restaurant_name}" delivers in ${city}.`,
          ...(other.length ? [`${other.map((o) => `${o.name} is in ${o.city}`).join("; ")}.`] : []),
          ...(similar.length ? [`Restaurants in ${city} with similar names: ${similar.join(", ")}.`] : []),
          `Tell the user, and offer to search ${city} for what they want instead.`,
        ],
      };
    }
    named = new Set(hits.map((r) => r.id));
  }

  // Mood words in the free-text query become structured filters.
  let q = words(f.query ?? "");
  if (q.some((w) => ["spicy", "hot", "fiery", "teekha"].includes(w)) && f.min_spice == null) f = { ...f, min_spice: 3 };
  if (q.some((w) => ["mild", "bland"].includes(w)) && f.max_spice == null) f = { ...f, max_spice: 2 };
  q = q.filter((w) => !["spicy", "hot", "fiery", "teekha", "mild", "bland", "veg", "vegetarian", "jain", "cheap", "quick", "fast"].includes(w));
  const cuisine = f.cuisine?.trim().toLowerCase();
  const haystack = (r: Restaurant, d: Dish) => `${d.name} ${r.cuisine} ${r.name}`.toLowerCase();
  // Prefer dishes matching every query word; fall back to any word; if no dish
  // matches any word at all ("something nice"), ignore the text and say so.
  const anyDish = (pred: (r: Restaurant, d: Dish) => boolean) => rs.some((r) => (byRestaurant.get(r.id) ?? []).some((d) => pred(r, d)));
  if (q.length && !anyDish((r, d) => q.some((w) => haystack(r, d).includes(w)))) {
    notes.push(`No dish name matched "${f.query}", so the text was ignored and structured filters were used instead.`);
    q = [];
  }
  const anyAllMatch = q.length > 0 && anyDish((r, d) => q.every((w) => haystack(r, d).includes(w)));
  const queryMatch = (r: Restaurant, d: Dish) =>
    q.length === 0 || (anyAllMatch ? q.every((w) => haystack(r, d).includes(w)) : q.some((w) => haystack(r, d).includes(w)));

  let blockedForSafety = 0;
  let closedMatches = 0;
  const blockedExamples = new Set<string>();
  const results = [];

  for (const r of rs) {
    if (named && !named.has(r.id)) continue;
    if (cuisine && !r.cuisine.toLowerCase().includes(cuisine)) continue;
    if (f.min_rating != null && r.rating < f.min_rating) continue;
    const rv = restaurantView(r, user);
    const travel = rv.travel_minutes;

    const candidates = (byRestaurant.get(r.id) ?? []).filter(
      (d) =>
        queryMatch(r, d) &&
        (!f.veg_only || d.vegType === "veg") &&
        (f.max_price == null || d.price <= f.max_price) &&
        (f.min_spice == null || d.spiceLevel >= f.min_spice) &&
        (f.max_spice == null || d.spiceLevel <= f.max_spice) &&
        (f.max_eta_minutes == null || (travel != null && d.prepMinutes + travel <= f.max_eta_minutes)),
    );
    const views = candidates.map((d) => dishView(d, user, travel));
    const safe = views.filter((v) => v.safe_for_you);
    const unsafe = views.filter((v) => !v.safe_for_you);
    if (!safe.length) {
      blockedForSafety += unsafe.length;
      unsafe.slice(0, 2).forEach((u) => blockedExamples.add(u.blocked_reasons[0]!));
      continue;
    }
    if (!rv.accepting_orders && !f.include_closed) {
      closedMatches++;
      continue;
    }
    blockedForSafety += unsafe.length;
    const top = [...safe].sort((a, b) => b.rating - a.rating || a.price - b.price).slice(0, 5);
    results.push({
      ...rv,
      eta_minutes: Math.min(...safe.map((s) => s.eta_minutes ?? Infinity)),
      matching_safe_dishes: safe.length,
      top_dishes: top,
    });
  }

  const sort = f.sort ?? "relevance";
  results.sort((a, b) =>
    sort === "eta"
      ? a.eta_minutes - b.eta_minutes
      : sort === "price"
        ? Math.min(...a.top_dishes.map((d) => d.price)) - Math.min(...b.top_dishes.map((d) => d.price))
        : sort === "rating"
          ? b.rating - a.rating
          : b.matching_safe_dishes * b.rating - a.matching_safe_dishes * a.rating || b.rating - a.rating,
  );

  if (blockedForSafety) notes.push(`${blockedForSafety} matching dish(es) hidden because they conflict with your diet (${user.diet}) or allergens (${user.allergens.join(", ") || "none"}). E.g. ${[...blockedExamples].slice(0, 2).join(" ")}`);
  if (closedMatches) notes.push(`${closedMatches} matching restaurant(s) are closed and were left out.`);
  const unknown = unknownAllergenNotice(user.allergens);
  if (unknown) notes.push(unknown);

  return { city, results: results.slice(0, Math.min(f.limit ?? 8, 20)), notes };
}

export async function getMenu(db: DB, user: User, restaurantId: string) {
  const [r] = await db.select().from(restaurants).where(eq(restaurants.id, restaurantId.trim().toUpperCase()));
  if (!r) throw notFound(`Restaurant ${restaurantId}`);
  const rv = restaurantView(r, user);
  const ds = await db.select().from(dishes).where(eq(dishes.restaurantId, r.id)).orderBy(dishes.id);
  const items = ds.map((d) => dishView(d, user, rv.travel_minutes));
  return {
    restaurant: rv,
    dishes: items,
    safe_dish_count: items.filter((d) => d.safe_for_you).length,
    notes: [unknownAllergenNotice(user.allergens)].filter(Boolean) as string[],
  };
}

export async function getDishWithRestaurant(db: DB, dishId: string) {
  const id = dishId.trim().toUpperCase();
  const rows = await db.select({ dish: dishes, restaurant: restaurants }).from(dishes)
    .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId)).where(eq(dishes.id, id));
  if (!rows[0]) throw new AppError("NOT_FOUND", `Dish ${dishId} not found`, 404);
  return rows[0];
}
