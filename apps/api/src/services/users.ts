/**
 * Users, sessions and profiles.
 *
 * One token format serves both the REST API and MCP. A token is looked up by
 * its SHA-256 hash; an unknown, expired or revoked token resolves to nobody.
 */
import { and, eq, gt, isNull } from "drizzle-orm";
import type { z } from "zod";
import { config } from "../config.ts";
import type { DB } from "../db/client.ts";
import { apiTokens, users, type User } from "../db/schema.ts";
import { hashPassword, hashToken, newToken, verifyPassword } from "../lib/auth.ts";
import { AppError } from "../lib/errors.ts";
import { CITY_CENTRES } from "../lib/geo.ts";
import type { EvalTokenBody, ProfilePatch, SignupBody } from "../schemas.ts";

const DAY = 86_400_000;

async function issueToken(db: DB, userId: string, kind: "session" | "eval"): Promise<string> {
  const token = newToken();
  await db.insert(apiTokens).values({
    userId,
    tokenHash: hashToken(token),
    kind,
    // Eval tokens must outlive the grading window (the live link stays up to 31 Jan).
    expiresAt: new Date(Date.now() + (kind === "eval" ? 60 : config.sessionTtlDays) * DAY),
  });
  return token;
}

export async function createEvalUser(db: DB, body: z.output<typeof EvalTokenBody>) {
  const [user] = await db
    .insert(users)
    .values({
      name: "Eval user",
      diet: body.diet,
      allergens: body.allergens,
      city: body.city,
      defaultBudget: body.budget,
      addressLine: CITY_CENTRES[body.city] ? `${body.city} city centre` : null,
      isEval: true,
    })
    .returning();
  return { user: user!, token: await issueToken(db, user!.id, "eval") };
}

export async function signup(db: DB, body: z.output<typeof SignupBody>) {
  const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, body.email));
  if (existing.length) throw new AppError("EMAIL_TAKEN", "An account with this email already exists", 409);
  const [user] = await db
    .insert(users)
    .values({
      email: body.email,
      passwordHash: await hashPassword(body.password),
      name: body.name,
      diet: body.diet,
      allergens: body.allergens,
      city: body.city,
      defaultBudget: body.budget,
      addressLine: body.address ?? null,
      lat: body.lat ?? null,
      lng: body.lng ?? null,
    })
    .returning();
  return { user: user!, token: await issueToken(db, user!.id, "session") };
}

export async function login(db: DB, email: string, password: string) {
  const [user] = await db.select().from(users).where(eq(users.email, email));
  // Same error for "no such user" and "wrong password": do not reveal which emails exist.
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    throw new AppError("INVALID_CREDENTIALS", "Email or password is incorrect", 401);
  }
  return { user, token: await issueToken(db, user.id, "session") };
}

export async function logout(db: DB, token: string) {
  await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.tokenHash, hashToken(token)));
}

/** Bearer token -> user, or null. */
export async function userForToken(db: DB, token: string | undefined | null): Promise<User | null> {
  if (!token || token.length > 200) return null;
  const rows = await db
    .select({ user: users })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(and(eq(apiTokens.tokenHash, hashToken(token)), isNull(apiTokens.revokedAt), gt(apiTokens.expiresAt, new Date())));
  return rows[0]?.user ?? null;
}

export async function updateProfile(db: DB, userId: string, patch: z.output<typeof ProfilePatch>) {
  const [user] = await db
    .update(users)
    .set({
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.diet !== undefined && { diet: patch.diet }),
      ...(patch.allergens !== undefined && { allergens: patch.allergens }),
      ...(patch.city !== undefined && { city: patch.city }),
      ...(patch.budget !== undefined && { defaultBudget: patch.budget }),
      ...(patch.address !== undefined && { addressLine: patch.address }),
      ...(patch.lat !== undefined && { lat: patch.lat }),
      ...(patch.lng !== undefined && { lng: patch.lng }),
    })
    .where(eq(users.id, userId))
    .returning();
  return user!;
}

/** The public view of a user: never includes the password hash. */
export function publicProfile(u: User) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    diet: u.diet,
    allergens: u.allergens,
    city: u.city,
    budget: u.defaultBudget,
    address: u.addressLine,
    lat: u.lat,
    lng: u.lng,
  };
}
