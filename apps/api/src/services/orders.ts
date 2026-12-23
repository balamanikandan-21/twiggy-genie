/**
 * preview_order -> place_order -> track_order / cancel_order.
 *
 * The confirmation id is how "the human said yes to this exact cart" becomes
 * something code can check. preview_order mints a random id bound to
 * (user, cart fingerprint, totals, expiry). place_order accepts nothing else:
 * no item list, no price, no "confirmed: true" flag. It re-derives everything
 * from the DB and refuses unless the id is valid, unexpired, unused, belongs to
 * the caller and still matches the cart byte-for-byte.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import { config } from "../config.ts";
import type { DB } from "../db/client.ts";
import { orderConfirmations, orderItems, orders, restaurants, type User } from "../db/schema.ts";
import { newConfirmationId } from "../lib/auth.ts";
import { AppError } from "../lib/errors.ts";
import { HIGH_VALUE_THRESHOLD } from "../lib/guardrails.ts";
import { clearCart, computeCart, type CartView } from "./cart.ts";
import { CANCELLABLE, statusAt } from "./lifecycle.ts";

const deliveryAddress = (u: User) => u.addressLine ?? `${u.city} city centre`;

/** Rules shared by preview and place, so both refuse exactly the same carts. */
function assertOrderable(cart: CartView, user: User) {
  if (!cart.restaurant || !cart.items.length) throw new AppError("EMPTY_CART", "Your cart is empty. Add dishes first.");
  if (!cart.restaurant.accepting_orders) {
    throw new AppError("RESTAURANT_CLOSED", `${cart.restaurant.name} is closed and cannot take orders.`, 409);
  }
  const unsafe = cart.items.filter((i) => !i.safe_for_you);
  if (unsafe.length) {
    throw new AppError("GUARDRAIL_BLOCKED", unsafe.flatMap((i) => i.blocked_reasons).join(" ") + " Remove these dishes first.", 422);
  }
  if (cart.eta_minutes == null) {
    throw new AppError("NO_DELIVERY_LOCATION", `We cannot deliver to "${user.city}". Set an address in a Twiggy city.`);
  }
}

export async function previewOrder(db: DB, user: User) {
  const cart = await computeCart(db, user);
  assertOrderable(cart, user);
  const id = newConfirmationId();
  const expiresAt = new Date(Date.now() + config.confirmationTtlSeconds * 1000);
  await db.insert(orderConfirmations).values({
    id,
    userId: user.id,
    restaurantId: cart.restaurant!.id,
    cartHash: cart.cart_hash!,
    itemsSnapshot: cart.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, unit_price: i.unit_price })),
    subtotal: cart.subtotal,
    deliveryFee: cart.delivery_fee,
    total: cart.total,
    etaMinutes: cart.eta_minutes!,
    requiresHighValueAck: cart.high_value,
    expiresAt,
  });

  const lines = cart.items.map((i) => `${i.quantity} × ${i.name} @ ₹${i.unit_price} = ₹${i.line_total}`);
  const extra: string[] = [];
  if (cart.high_value) extra.push(`This order is above ₹${HIGH_VALUE_THRESHOLD}. Ask the user to confirm the amount ₹${cart.total} a second time; place_order needs acknowledge_high_value=true.`);
  if (cart.over_budget) extra.push(`This is above the user's budget of ₹${user.defaultBudget}. Point that out; place_order needs acknowledge_over_budget=true.`);

  return {
    confirmation_id: id,
    expires_at: expiresAt.toISOString(),
    expires_in_seconds: config.confirmationTtlSeconds,
    restaurant: cart.restaurant!,
    items: cart.items.map(({ blocked_reasons: _b, safe_for_you: _s, ...i }) => i),
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    total: cart.total,
    currency: "INR",
    eta_minutes: cart.eta_minutes!,
    delivery_address: deliveryAddress(user),
    requires_high_value_ack: cart.high_value,
    requires_over_budget_ack: cart.over_budget,
    summary: [`Order from ${cart.restaurant!.name}:`, ...lines, `Total ₹${cart.total} (free delivery), arriving in about ${cart.eta_minutes} min at ${deliveryAddress(user)}.`, ...extra].join("\n"),
    next_step: "Show this preview to the user and wait for an explicit yes. Only then call place_order with this confirmation_id.",
  };
}

export interface PlaceOrderInput {
  confirmation_id: string;
  acknowledge_high_value?: boolean;
  acknowledge_over_budget?: boolean;
}

export async function placeOrder(db: DB, user: User, input: PlaceOrderInput) {
  const id = input.confirmation_id?.trim();
  if (!id) throw new AppError("CONFIRMATION_REQUIRED", "place_order needs the confirmation_id returned by preview_order.", 400);

  const orderId = await db.transaction(async (tx) => {
    const [c] = await tx.select().from(orderConfirmations).where(eq(orderConfirmations.id, id)).for("update");
    // Someone else's id looks exactly like a non-existent one: no information leak.
    if (!c || c.userId !== user.id) {
      throw new AppError("INVALID_CONFIRMATION", "This confirmation id is not valid. Call preview_order to get a new one.", 403);
    }
    if (c.consumedAt) throw new AppError("CONFIRMATION_USED", "This confirmation id was already used. Call preview_order again.", 409);
    if (c.expiresAt.getTime() <= Date.now()) {
      throw new AppError("CONFIRMATION_EXPIRED", "This confirmation id has expired. Call preview_order again and re-confirm with the user.", 410);
    }

    const cart = await computeCart(tx as unknown as DB, user);
    if (cart.cart_hash !== c.cartHash) {
      throw new AppError("CART_CHANGED", "The cart changed after the preview. Call preview_order again and show the user the new preview.", 409);
    }
    assertOrderable(cart, user); // diet, allergens, open restaurant, all re-checked now
    if (cart.high_value && input.acknowledge_high_value !== true) {
      throw new AppError(
        "HIGH_VALUE_CONFIRMATION_REQUIRED",
        `Total ₹${cart.total} is above ₹${HIGH_VALUE_THRESHOLD}. Ask the user to confirm this amount again, then call place_order with acknowledge_high_value=true.`,
        428,
      );
    }
    if (cart.over_budget && input.acknowledge_over_budget !== true) {
      throw new AppError(
        "OVER_BUDGET_CONFIRMATION_REQUIRED",
        `Total ₹${cart.total} is above the user's budget of ₹${user.defaultBudget}. Ask the user, then call place_order with acknowledge_over_budget=true.`,
        428,
      );
    }

    // Consume first, conditionally: if a concurrent call got here first, 0 rows.
    const consumed = await tx
      .update(orderConfirmations)
      .set({ consumedAt: new Date() })
      .where(and(eq(orderConfirmations.id, id), isNull(orderConfirmations.consumedAt)))
      .returning({ id: orderConfirmations.id });
    if (!consumed.length) throw new AppError("CONFIRMATION_USED", "This confirmation id was already used.", 409);

    const [o] = await tx
      .insert(orders)
      .values({
        userId: user.id,
        restaurantId: cart.restaurant!.id,
        confirmationId: id, // UNIQUE in the DB: a second order for this id is impossible
        subtotal: cart.subtotal,
        deliveryFee: cart.delivery_fee,
        total: cart.total,
        etaMinutes: cart.eta_minutes!,
        prepMinutes: cart.prep_minutes,
        simSpeed: config.simulatorSpeed,
        deliveryAddress: deliveryAddress(user),
      })
      .returning({ id: orders.id });
    await tx.insert(orderItems).values(
      cart.items.map((i) => ({ orderId: o!.id, dishId: i.dish_id, name: i.name, unitPrice: i.unit_price, quantity: i.quantity })),
    );
    await clearCart(tx, user.id);
    return o!.id;
  });
  return getOrder(db, user, orderId);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getOrder(db: DB, user: User, orderId?: string) {
  let row;
  if (orderId) {
    if (!UUID.test(orderId)) throw new AppError("NOT_FOUND", "Order not found", 404);
    [row] = await db.select({ o: orders, r: restaurants }).from(orders).innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
      .where(and(eq(orders.id, orderId), eq(orders.userId, user.id)));
  } else {
    [row] = await db.select({ o: orders, r: restaurants }).from(orders).innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
      .where(eq(orders.userId, user.id)).orderBy(desc(orders.placedAt)).limit(1);
  }
  // Another user's order is reported as "not found", never "forbidden".
  if (!row) throw new AppError("NOT_FOUND", orderId ? "Order not found" : "You have no orders yet", 404);
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, row.o.id));
  const s = statusAt(row.o);
  return {
    order_id: row.o.id,
    restaurant: { id: row.r.id, name: row.r.name },
    items: items.map((i) => ({ dish_id: i.dishId, name: i.name, quantity: i.quantity, unit_price: i.unitPrice })),
    total: row.o.total,
    currency: "INR",
    delivery_address: row.o.deliveryAddress,
    placed_at: row.o.placedAt.toISOString(),
    eta_minutes: row.o.etaMinutes,
    cancellable: CANCELLABLE.includes(s.status),
    ...s,
  };
}

export async function listOrders(db: DB, user: User, limit = 10) {
  const rows = await db.select({ id: orders.id }).from(orders).where(eq(orders.userId, user.id)).orderBy(desc(orders.placedAt)).limit(limit);
  return Promise.all(rows.map((r) => getOrder(db, user, r.id)));
}

export async function cancelOrder(db: DB, user: User, orderId: string) {
  const current = await getOrder(db, user, orderId);
  if (current.status === "CANCELLED") throw new AppError("ALREADY_CANCELLED", "This order is already cancelled.", 409);
  if (!current.cancellable) {
    throw new AppError("CANCEL_NOT_ALLOWED", `The order is ${current.status}; orders can be cancelled only while PLACED or ACCEPTED.`, 409);
  }
  await db.update(orders).set({ cancelledAt: new Date() }).where(and(eq(orders.id, orderId), eq(orders.userId, user.id), isNull(orders.cancelledAt)));
  return getOrder(db, user, orderId);
}
