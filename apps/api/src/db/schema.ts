/**
 * Database schema (Drizzle ORM, Postgres).
 *
 * Ownership rule: every row that belongs to a person (tokens, cart items,
 * confirmations, orders) carries a `userId` foreign key, and every query in the
 * service layer filters on it. That is how per-user isolation works.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const dietEnum = pgEnum("diet", ["veg", "jain", "eggetarian", "nonveg"]);
export const vegTypeEnum = pgEnum("veg_type", ["veg", "egg", "nonveg"]);

// ---------- People ----------

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  // Eval users (POST /api/eval/token) have no email or password.
  email: text("email").unique(),
  passwordHash: text("password_hash"),
  name: text("name").notNull().default(""),
  diet: dietEnum("diet").notNull().default("veg"),
  allergens: text("allergens").array().notNull().default(sql`'{}'::text[]`),
  city: text("city").notNull(),
  defaultBudget: integer("default_budget").notNull().default(500),
  addressLine: text("address_line"),
  // Delivery location. When null we fall back to the city centre (see lib/geo.ts).
  lat: real("lat"),
  lng: real("lng"),
  isEval: boolean("is_eval").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Opaque bearer tokens. We store only the SHA-256 of the token, so a database
 * leak does not leak usable tokens. The same token works for the REST API and
 * as the MCP bearer token.
 */
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    kind: text("kind").notNull(), // "session" | "eval"
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("api_tokens_hash_idx").on(t.tokenHash)],
);

// ---------- Catalogue (seeded from the official dataset) ----------

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(), // R001..R120, kept exactly as in the dataset
    name: text("name").notNull(),
    city: text("city").notNull(),
    cuisine: text("cuisine").notNull(),
    // UNTRUSTED free text. Some rows contain prompt injections. Never shown to
    // an LLM without being sanitised and wrapped (see lib/untrusted.ts).
    description: text("description").notNull().default(""),
    lat: real("lat").notNull(),
    lng: real("lng").notNull(),
    rating: real("rating").notNull(),
    openHours: text("open_hours").notNull(), // e.g. "10:00-23:00" or "18:00-02:00"
    isOpen: boolean("is_open").notNull(),
    priceBand: integer("price_band").notNull(),
  },
  (t) => [index("restaurants_city_idx").on(t.city)],
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(), // D0001..D3000
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    name: text("name").notNull(),
    vegType: vegTypeEnum("veg_type").notNull(),
    jainFriendly: boolean("jain_friendly").notNull(),
    spiceLevel: integer("spice_level").notNull(), // 0..5
    allergens: text("allergens").array().notNull().default(sql`'{}'::text[]`),
    price: integer("price").notNull(), // whole rupees
    prepMinutes: integer("prep_minutes").notNull(),
    rating: real("rating").notNull(),
  },
  (t) => [index("dishes_restaurant_idx").on(t.restaurantId)],
);

// ---------- Cart ----------

/** One cart per user; one row per dish. A cart holds dishes from one restaurant. */
export const cartItems = pgTable(
  "cart_items",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.dishId] })],
);

// ---------- Confirmation flow ----------

/**
 * Created by preview_order, consumed by place_order. The id is 128 random bits.
 * `cartHash` pins the exact cart contents: if the cart changes after the
 * preview, the confirmation no longer matches and place_order refuses it.
 */
export const orderConfirmations = pgTable("order_confirmations", {
  id: text("id").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id")
    .notNull()
    .references(() => restaurants.id),
  cartHash: text("cart_hash").notNull(),
  itemsSnapshot: jsonb("items_snapshot").notNull(),
  subtotal: integer("subtotal").notNull(),
  deliveryFee: integer("delivery_fee").notNull(),
  total: integer("total").notNull(),
  etaMinutes: integer("eta_minutes").notNull(),
  requiresHighValueAck: boolean("requires_high_value_ack").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
});

// ---------- Orders ----------

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    // UNIQUE: a confirmation can produce at most one order, enforced by Postgres
    // even if two place_order calls race.
    confirmationId: text("confirmation_id")
      .notNull()
      .references(() => orderConfirmations.id),
    subtotal: integer("subtotal").notNull(),
    deliveryFee: integer("delivery_fee").notNull(),
    total: integer("total").notNull(),
    etaMinutes: integer("eta_minutes").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
    // Simulator speed-up used for this order (1 = real time). Stored per order so
    // a config change never rewrites the history of an existing order.
    simSpeed: real("sim_speed").notNull().default(1),
    deliveryAddress: text("delivery_address").notNull(),
    placedAt: timestamp("placed_at", { withTimezone: true }).notNull().defaultNow(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("orders_confirmation_idx").on(t.confirmationId),
    index("orders_user_idx").on(t.userId),
  ],
);

export const orderItems = pgTable(
  "order_items",
  {
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    name: text("name").notNull(),
    unitPrice: integer("unit_price").notNull(),
    quantity: integer("quantity").notNull(),
  },
  (t) => [primaryKey({ columns: [t.orderId, t.dishId] })],
);

// ---------- Genie conversations ----------

/**
 * One Genie chat. History lives on the server (the browser sends only the new
 * message), so a client cannot forge an earlier "preview" or "yes".
 *   - modelMessages: exactly what the SDK returned (keeps Gemini thought signatures)
 *   - uiMessages:    what the chat UI renders on reload
 *   - constraints:   limits the user stated in chat ("no peanuts", "under 300"); only ever tightened
 *   - pending:       the preview the user was last shown, which a "yes" may confirm
 */
export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title"),
    turn: integer("turn").notNull().default(0),
    modelMessages: jsonb("model_messages").notNull().default(sql`'[]'::jsonb`),
    uiMessages: jsonb("ui_messages").notNull().default(sql`'[]'::jsonb`),
    constraints: jsonb("constraints").notNull().default(sql`'{}'::jsonb`),
    pending: jsonb("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("conversations_user_idx").on(t.userId, t.updatedAt)],
);

export type User = typeof users.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Restaurant = typeof restaurants.$inferSelect;
export type Dish = typeof dishes.$inferSelect;
export type Diet = (typeof dietEnum.enumValues)[number];
export type VegType = (typeof vegTypeEnum.enumValues)[number];
