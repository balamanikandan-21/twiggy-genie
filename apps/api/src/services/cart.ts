/**
 * Cart. One cart per user, one restaurant per cart. Prices always come from the
 * DB; nothing a client or LLM sends can set a price.
 */
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { DB } from "../db/client.ts";
import { cartItems, dishes, restaurants, type User } from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import { deliveryPoint, etaMinutes } from "../lib/geo.ts";
import { checkDish, HIGH_VALUE_THRESHOLD, unknownAllergenNotice } from "../lib/guardrails.ts";
import { acceptingOrders, closedReason, getDishWithRestaurant } from "./catalogue.ts";

export const MAX_LINE_QTY = 50;

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

async function cartRows(db: DB | Tx, userId: string) {
  return db
    .select({ item: cartItems, dish: dishes, restaurant: restaurants })
    .from(cartItems)
    .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
    .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
    .where(eq(cartItems.userId, userId))
    .orderBy(cartItems.addedAt, cartItems.dishId);
}

/** Fingerprint of exactly what would be ordered: restaurant, dishes, quantities and current prices. */
export function cartHash(restaurantId: string, lines: { dishId: string; quantity: number; unitPrice: number }[]) {
  const canonical = [restaurantId, ...[...lines].sort((a, b) => a.dishId.localeCompare(b.dishId)).map((l) => `${l.dishId}:${l.quantity}:${l.unitPrice}`)].join("|");
  return createHash("sha256").update(canonical).digest("hex");
}

/** The full priced cart, re-checked against the user's current profile. */
export async function computeCart(db: DB | Tx, user: User) {
  const rows = await cartRows(db, user.id);
  const restaurant = rows[0]?.restaurant ?? null;
  const to = deliveryPoint(user);
  const trip = restaurant && to ? etaMinutes(0, restaurant, to) : null;

  const items = rows.map(({ item, dish }) => {
    const violations = checkDish(user, dish);
    return {
      dish_id: dish.id,
      name: dish.name,
      quantity: item.quantity,
      unit_price: dish.price,
      line_total: dish.price * item.quantity,
      veg_type: dish.vegType,
      jain_friendly: dish.jainFriendly,
      spice_level: dish.spiceLevel,
      allergens: dish.allergens,
      prep_minutes: dish.prepMinutes,
      safe_for_you: violations.length === 0,
      blocked_reasons: violations.map((v) => v.message),
    };
  });
  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  // Delivery is free (Twiggy One), so "under ₹300" means the whole bill is ≤ ₹300.
  const deliveryFee = 0;
  const total = subtotal + deliveryFee;
  const prep = items.length ? Math.max(...items.map((i) => i.prep_minutes)) : 0;

  const warnings: string[] = [];
  if (restaurant && !acceptingOrders(restaurant)) warnings.push(closedReason(restaurant)!);
  items.filter((i) => !i.safe_for_you).forEach((i) => warnings.push(...i.blocked_reasons));
  if (total > user.defaultBudget) warnings.push(`Total ₹${total} is above your budget of ₹${user.defaultBudget}.`);
  if (total > HIGH_VALUE_THRESHOLD) warnings.push(`Total ₹${total} is above ₹${HIGH_VALUE_THRESHOLD}; the order needs an extra confirmation.`);
  const unknown = unknownAllergenNotice(user.allergens);
  if (unknown) warnings.push(unknown);

  return {
    restaurant: restaurant && {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      accepting_orders: acceptingOrders(restaurant),
    },
    items,
    item_count: items.reduce((s, i) => s + i.quantity, 0),
    subtotal,
    delivery_fee: deliveryFee,
    total,
    currency: "INR",
    prep_minutes: prep,
    distance_km: trip?.distanceKm ?? null,
    eta_minutes: trip ? prep + trip.travelMinutes : null,
    budget: user.defaultBudget,
    over_budget: total > user.defaultBudget,
    high_value: total > HIGH_VALUE_THRESHOLD,
    warnings,
    cart_hash: restaurant
      ? cartHash(restaurant.id, items.map((i) => ({ dishId: i.dish_id, quantity: i.quantity, unitPrice: i.unit_price })))
      : null,
  };
}
export type CartView = Awaited<ReturnType<typeof computeCart>>;

/** Strip the internal hash before showing a cart to clients. */
export function publicCart(c: CartView) {
  const { cart_hash: _hash, ...rest } = c;
  return rest;
}

export interface AddToCartInput {
  dish_id: string;
  quantity: number;
  /** "add" increases the quantity; "set" sets it exactly (0 removes the line). */
  mode?: "add" | "set";
  /** Empty a cart that holds another restaurant's dishes first. */
  replace_cart?: boolean;
}

export async function addToCart(db: DB, user: User, input: AddToCartInput) {
  const mode = input.mode ?? "add";
  if (!Number.isInteger(input.quantity) || input.quantity < 0 || input.quantity > MAX_LINE_QTY) {
    throw new AppError("INVALID_QUANTITY", `Quantity must be a whole number from 0 to ${MAX_LINE_QTY}`);
  }
  if (mode === "add" && input.quantity === 0) throw new AppError("INVALID_QUANTITY", "Quantity to add must be at least 1");

  const { dish, restaurant } = await getDishWithRestaurant(db, input.dish_id);

  await db.transaction(async (tx) => {
    const existing = await tx.select().from(cartItems).where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, dish.id)));
    const current = existing[0]?.quantity ?? 0;
    const next = mode === "add" ? current + input.quantity : input.quantity;

    if (next === 0) {
      // Removing is always allowed, even for a dish that is now unsafe or closed.
      await tx.delete(cartItems).where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, dish.id)));
      return;
    }
    // ---- Guardrails: enforced here, in code, for every caller. ----
    const violations = checkDish(user, dish);
    if (violations.length) {
      throw new AppError("GUARDRAIL_BLOCKED", violations.map((v) => v.message).join(" "), 422, { violations });
    }
    if (!acceptingOrders(restaurant)) {
      throw new AppError("RESTAURANT_CLOSED", `${restaurant.name} (${restaurant.id}): ${closedReason(restaurant)}`, 409);
    }
    if (next > MAX_LINE_QTY) throw new AppError("INVALID_QUANTITY", `At most ${MAX_LINE_QTY} of one dish per order`);

    const others = await cartRows(tx, user.id);
    const otherRestaurant = others.find((r) => r.restaurant.id !== restaurant.id);
    if (otherRestaurant) {
      if (!input.replace_cart) {
        throw new AppError(
          "CART_HAS_OTHER_RESTAURANT",
          `Your cart has dishes from ${otherRestaurant.restaurant.name}. A cart can hold one restaurant; pass replace_cart=true to empty it first.`,
          409,
        );
      }
      await tx.delete(cartItems).where(eq(cartItems.userId, user.id));
    }
    if (existing.length && !otherRestaurant) {
      await tx.update(cartItems).set({ quantity: next }).where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, dish.id)));
    } else {
      await tx.insert(cartItems).values({ userId: user.id, dishId: dish.id, quantity: next });
    }
  });
  return computeCart(db, user);
}

export async function clearCart(db: DB | Tx, userId: string) {
  await db.delete(cartItems).where(eq(cartItems.userId, userId));
}
