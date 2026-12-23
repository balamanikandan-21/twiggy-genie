/**
 * Input schemas shared by REST routes and MCP tools, so both reject the same
 * bad input in the same way.
 */
import { z } from "zod";
import { normaliseCity } from "./lib/geo.ts";
import { normaliseAllergens } from "./lib/guardrails.ts";

const DIET_ALIASES: Record<string, "veg" | "jain" | "eggetarian" | "nonveg"> = {
  veg: "veg", vegetarian: "veg", "pure veg": "veg",
  jain: "jain",
  eggetarian: "eggetarian", egg: "eggetarian", ovo: "eggetarian",
  nonveg: "nonveg", "non-veg": "nonveg", non_veg: "nonveg", "non veg": "nonveg", "non-vegetarian": "nonveg", nonvegetarian: "nonveg",
};

export const DietSchema = z
  .string()
  .transform((v) => DIET_ALIASES[v.trim().toLowerCase()] ?? v)
  .pipe(z.enum(["veg", "jain", "eggetarian", "nonveg"]));

/** Stored in canonical form: dataset tokens first, then any words we could not map. */
export const AllergensSchema = z
  .array(z.string().trim().min(1).max(40))
  .max(20)
  .transform((list) => {
    const n = normaliseAllergens(list);
    return [...n.known, ...n.unknown];
  });

export const CitySchema = z.string().trim().min(2).max(60).transform(normaliseCity);
export const BudgetSchema = z.coerce.number().int().min(50).max(100_000);

/** POST /api/eval/token: the graders' contract. Extra keys are ignored. */
export const EvalTokenBody = z.object({
  diet: DietSchema,
  allergens: AllergensSchema.default([]),
  city: CitySchema,
  budget: BudgetSchema.default(500),
});

export const SignupBody = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(8).max(200),
  name: z.string().trim().max(80).default(""),
  diet: DietSchema.default("veg"),
  allergens: AllergensSchema.default([]),
  city: CitySchema.default("Bengaluru"),
  budget: BudgetSchema.default(500),
  address: z.string().trim().max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

export const LoginBody = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(200),
});

export const ProfilePatch = z
  .object({
    name: z.string().trim().max(80),
    diet: DietSchema,
    allergens: AllergensSchema,
    city: CitySchema,
    budget: BudgetSchema,
    address: z.string().trim().max(300).nullable(),
    lat: z.number().min(-90).max(90).nullable(),
    lng: z.number().min(-180).max(180).nullable(),
  })
  .partial()
  .strict();
