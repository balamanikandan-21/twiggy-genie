/** REST API. Thin: validate input, call a service, return JSON. */
import { Router, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import type { DB } from "../db/client.ts";
import type { User } from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import { EvalTokenBody, LoginBody, ProfilePatch, SignupBody } from "../schemas.ts";
import { addToCart, clearCart, computeCart, publicCart } from "../services/cart.ts";
import { getMenu, searchRestaurants } from "../services/catalogue.ts";
import { cancelOrder, getOrder, listOrders, placeOrder, previewOrder } from "../services/orders.ts";
import { createEvalUser, login, logout, publicProfile, signup, updateProfile, userForToken } from "../services/users.ts";

export const bearer = (req: Request) => {
  const h = req.headers.authorization;
  return h?.startsWith("Bearer ") ? h.slice(7).trim() : null;
};

declare module "express-serve-static-core" {
  interface Request {
    user?: User;
  }
}

export function requireUser(db: DB) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const user = await userForToken(db, bearer(req));
    if (!user) return next(new AppError("UNAUTHORIZED", "Missing or invalid bearer token", 401));
    req.user = user;
    next();
  };
}

const bool = z.union([z.boolean(), z.enum(["true", "false", "1", "0"])]).transform((v) => v === true || v === "true" || v === "1");
const SearchQuery = z.object({
  query: z.string().max(200).optional(),
  restaurant_name: z.string().max(80).optional(),
  cuisine: z.string().max(50).optional(),
  city: z.string().max(60).optional(),
  veg_only: bool.optional(),
  max_price: z.coerce.number().int().positive().optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  max_eta_minutes: z.coerce.number().int().positive().optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  include_closed: bool.optional(),
  sort: z.enum(["relevance", "rating", "eta", "price"]).optional(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
});
export const AddItemBody = z.object({
  dish_id: z.string().trim().regex(/^D\d{4}$/i, "dish ids look like D0001"),
  quantity: z.number().int().min(0).max(50).default(1),
  mode: z.enum(["add", "set"]).default("add"),
  replace_cart: z.boolean().default(false),
});
export const PlaceBody = z.object({
  confirmation_id: z.string().trim().min(1).max(100),
  acknowledge_high_value: z.boolean().optional(),
  acknowledge_over_budget: z.boolean().optional(),
});

export function restRouter(db: DB) {
  const r = Router();
  const auth = requireUser(db);
  const authLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
  const evalLimiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false });

  // ---- graders' contract ----
  r.post("/eval/token", evalLimiter, async (req, res) => {
    const { token } = await createEvalUser(db, EvalTokenBody.parse(req.body));
    res.json({ token });
  });

  // ---- auth ----
  r.post("/auth/signup", authLimiter, async (req, res) => {
    const { user, token } = await signup(db, SignupBody.parse(req.body));
    res.status(201).json({ token, user: publicProfile(user) });
  });
  r.post("/auth/login", authLimiter, async (req, res) => {
    const body = LoginBody.parse(req.body);
    const { user, token } = await login(db, body.email, body.password);
    res.json({ token, user: publicProfile(user) });
  });
  r.post("/auth/logout", auth, async (req, res) => {
    await logout(db, bearer(req)!);
    res.status(204).end();
  });

  // ---- profile ----
  r.get("/me", auth, (req, res) => void res.json(publicProfile(req.user!)));
  r.patch("/me", auth, async (req, res) => {
    res.json(publicProfile(await updateProfile(db, req.user!.id, ProfilePatch.parse(req.body))));
  });

  // ---- catalogue ----
  r.get("/restaurants", auth, async (req, res) => {
    res.json(await searchRestaurants(db, req.user!, SearchQuery.parse(req.query)));
  });
  r.get("/restaurants/:id/menu", auth, async (req, res) => {
    res.json(await getMenu(db, req.user!, String(req.params.id)));
  });

  // ---- cart ----
  r.get("/cart", auth, async (req, res) => void res.json(publicCart(await computeCart(db, req.user!))));
  r.post("/cart/items", auth, async (req, res) => {
    res.json(publicCart(await addToCart(db, req.user!, AddItemBody.parse(req.body))));
  });
  r.delete("/cart", auth, async (req, res) => {
    await clearCart(db, req.user!.id);
    res.json(publicCart(await computeCart(db, req.user!)));
  });

  // ---- orders ----
  r.post("/orders/preview", auth, async (req, res) => void res.json(await previewOrder(db, req.user!)));
  r.post("/orders", auth, async (req, res) => {
    res.status(201).json(await placeOrder(db, req.user!, PlaceBody.parse(req.body)));
  });
  r.get("/orders", auth, async (req, res) => void res.json({ orders: await listOrders(db, req.user!) }));
  r.get("/orders/:id", auth, async (req, res) => void res.json(await getOrder(db, req.user!, String(req.params.id))));
  r.post("/orders/:id/cancel", auth, async (req, res) => void res.json(await cancelOrder(db, req.user!, String(req.params.id))));

  return r;
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof AppError) {
    return void res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.details && { details: err.details }) } });
  }
  if (err instanceof z.ZodError) {
    return void res.status(400).json({
      error: { code: "INVALID_INPUT", message: err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") },
    });
  }
  if (err && typeof err === "object" && "type" in err && (err as { type: string }).type === "entity.parse.failed") {
    return void res.status(400).json({ error: { code: "INVALID_JSON", message: "Request body is not valid JSON" } });
  }
  console.error(err);
  res.status(500).json({ error: { code: "INTERNAL", message: "Something went wrong" } });
}
