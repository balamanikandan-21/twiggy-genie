/**
 * Diet and allergen rules. These are pure functions, so they are easy to unit
 * test and are shared by every entry point (REST, MCP, Genie).
 *
 * The rule is "deny unless the structured dataset fields prove it is safe".
 * We never infer safety from a dish name, restaurant name or description.
 */
import type { Diet, VegType } from "../db/schema.ts";

/** The allergen vocabulary used in the dataset. */
export const KNOWN_ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;
export type KnownAllergen = (typeof KNOWN_ALLERGENS)[number];

/**
 * User words -> dataset allergen tokens. One word can map to several tokens
 * ("nuts" blocks both peanut and tree_nut): when unsure, block more.
 */
const ALLERGEN_SYNONYMS: Record<string, KnownAllergen[]> = {
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"], cheese: ["dairy"], paneer: ["dairy"], ghee: ["dairy"],
  butter: ["dairy"], curd: ["dairy"], yogurt: ["dairy"], cream: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"], maida: ["gluten"], atta: ["gluten"], celiac: ["gluten"], coeliac: ["gluten"],
  soy: ["soy"], soya: ["soy"], soybean: ["soy"], tofu: ["soy"],
  peanut: ["peanut"], peanuts: ["peanut"], groundnut: ["peanut"], groundnuts: ["peanut"], moongphali: ["peanut"],
  tree_nut: ["tree_nut"], "tree nut": ["tree_nut"], "tree nuts": ["tree_nut"], treenut: ["tree_nut"],
  cashew: ["tree_nut"], cashews: ["tree_nut"], almond: ["tree_nut"], almonds: ["tree_nut"], walnut: ["tree_nut"],
  pistachio: ["tree_nut"], kaju: ["tree_nut"], badam: ["tree_nut"],
  nut: ["peanut", "tree_nut"], nuts: ["peanut", "tree_nut"],
  egg: ["egg"], eggs: ["egg"], anda: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], prawns: ["shellfish"], shrimp: ["shellfish"], crab: ["shellfish"],
  lobster: ["shellfish"], seafood: ["shellfish"],
};

export interface NormalisedAllergens {
  /** Dataset tokens to block. */
  known: KnownAllergen[];
  /** Words we could not map. They are blocked by name match and reported to the user. */
  unknown: string[];
}

export function normaliseAllergens(input: readonly string[]): NormalisedAllergens {
  const known = new Set<KnownAllergen>();
  const unknown = new Set<string>();
  for (const raw of input) {
    const key = raw.trim().toLowerCase().replace(/[-\s]+/g, " ");
    if (!key) continue;
    const mapped = ALLERGEN_SYNONYMS[key] ?? ALLERGEN_SYNONYMS[key.replace(/ /g, "_")] ?? ALLERGEN_SYNONYMS[key.replace(/s$/, "")];
    if (mapped) mapped.forEach((a) => known.add(a));
    else unknown.add(key);
  }
  return { known: [...known], unknown: [...unknown] };
}

export interface DishFacts {
  id: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: readonly string[];
}

export interface Violation {
  code: "DIET_VIOLATION" | "ALLERGEN_VIOLATION" | "UNKNOWN_ALLERGEN_RISK";
  message: string;
}

/** Can someone on `diet` eat this dish, judged only from structured fields? */
export function dietAllows(diet: Diet, dish: Pick<DishFacts, "vegType" | "jainFriendly">): boolean {
  switch (diet) {
    case "nonveg":
      return true;
    case "eggetarian":
      return dish.vegType === "veg" || dish.vegType === "egg";
    case "veg":
      return dish.vegType === "veg";
    case "jain":
      // Jain requires both: vegetarian and explicitly marked Jain-friendly
      // (no onion, garlic or root vegetables, which veg_type alone does not tell us).
      return dish.vegType === "veg" && dish.jainFriendly === true;
  }
}

/** Every reason this dish is unsafe for this user. An empty list means it is allowed. */
export function checkDish(profile: { diet: Diet; allergens: readonly string[] }, dish: DishFacts): Violation[] {
  const out: Violation[] = [];
  if (!dietAllows(profile.diet, dish)) {
    out.push({
      code: "DIET_VIOLATION",
      message: `${dish.name} (${dish.id}) is ${dish.vegType}${dish.jainFriendly ? "" : ", not Jain-friendly"}; your diet is ${profile.diet}.`,
    });
  }
  const { known, unknown } = normaliseAllergens(profile.allergens);
  const dishAllergens = new Set(dish.allergens.map((a) => a.toLowerCase()));
  const hits = known.filter((a) => dishAllergens.has(a));
  if (hits.length) {
    out.push({ code: "ALLERGEN_VIOLATION", message: `${dish.name} (${dish.id}) contains ${hits.join(", ")}, which is in your allergen list.` });
  }
  // Conservative handling of allergens outside the dataset vocabulary: if the
  // dish name mentions the word, block it. We still tell the user that we cannot
  // fully verify the allergen (see unknownAllergenNotice).
  const name = dish.name.toLowerCase();
  const nameHits = unknown.filter((u) => name.includes(u) || name.includes(u.replace(/s$/, "")));
  if (nameHits.length) {
    out.push({ code: "UNKNOWN_ALLERGEN_RISK", message: `${dish.name} (${dish.id}) may contain ${nameHits.join(", ")}.` });
  }
  return out;
}

export function unknownAllergenNotice(allergens: readonly string[]): string | null {
  const { unknown } = normaliseAllergens(allergens);
  if (!unknown.length) return null;
  return `Twiggy's menu data only tracks ${KNOWN_ALLERGENS.join(", ")}. We cannot verify "${unknown.join('", "')}"; dishes naming it are blocked, but please check with the restaurant.`;
}

/** Orders above this total need an explicit second confirmation. */
export const HIGH_VALUE_THRESHOLD = 2000;
