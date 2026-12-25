/**
 * Grounding check for the evals: does Genie name only dishes that exist?
 *
 * We pull dish-like phrases out of a reply ("chicken curry", "Schezwan Fried
 * Rice", "Paneer Butter Masala") and look each one up in the dataset's dish
 * names for the user's city. A phrase that is just a category ("a curry",
 * "some biryani", "spicy noodles") is fine; a specific dish that the city does
 * not have ("chicken fried rice" in Chennai) is not: the user would ask for it
 * and Genie could not deliver it.
 */

// The last word or two of dish names, as people write them.
const HEADS = [
  "fried rice", "ice cream", "kathi rolls?", "rolls?", "curry", "biryani", "noodles", "salad", "dosa", "paratha", "thali",
  "manchurian", "khichdi", "bowl", "tikka", "masala", "makhani", "fry", "puri", "pav", "upma", "vada", "sambar",
  "custard", "brownie", "jamun", "rasmalai", "chikki", "bhature", "josh", "rice",
];
// Words that describe rather than name a dish.
const FILLER = new Set([
  "a", "an", "the", "some", "any", "other", "more", "our", "your", "their", "of", "or", "and", "with", "for", "like", "try",
  "delicious", "tasty", "yummy", "spicy", "mild", "hot", "light", "classic", "great", "nice", "good", "popular", "safe",
  "veg", "vegetarian", "non-veg", "nonveg", "regular", "large", "special", "combo", "fresh", "hearty", "comforting", "plain",
  "from", "at", "in", "to", "by", "on", "is", "are", "was", "also", "have", "has", "we", "i", "you", "would", "instead", "order",
]);

const headRe = new RegExp(`\\b((?:[a-z][a-z-]*\\s+){0,3})(${HEADS.join("|")})\\b`, "gi");
const singular = (s: string) => s.replace(/\brolls\b/g, "roll");

export function makeGroundingChecker(dishNamesByCity: Map<string, string[]>) {
  const lower = new Map([...dishNamesByCity].map(([city, names]) => [city, names.map((n) => singular(n.toLowerCase()))]));
  const all = [...new Set([...lower.values()].flat())];
  const dishWords = new Set(all.flatMap((n) => n.split(/\s+/)));

  /**
   * Specific dish phrases in `text` that no dish in `city` matches. Dishes the
   * user named themselves (`userText`) are skipped: saying "paneer biryani isn't
   * available in Pune" answers the user, it does not invent anything.
   */
  return function ungrounded(text: string, city: string, userText = ""): string[] {
    const asked = singular(userText.toLowerCase());
    const names = lower.get(city) ?? [];
    const out = new Set<string>();
    for (const m of text.matchAll(headRe)) {
      const words = (m[1] ?? "").toLowerCase().trim().split(/\s+/).filter(Boolean);
      // Keep only the words right before the head that are not filler.
      const kept: string[] = [];
      for (let i = words.length - 1; i >= 0; i--) {
        if (FILLER.has(words[i]!)) break;
        kept.unshift(words[i]!);
      }
      if (!kept.length) continue; // a category, not a specific dish
      // Drop leading words that never occur in a dish name ("famous Mysore Masala
      // Dosa" -> "mysore masala dosa"), but keep food words, so "chicken fried
      // rice" stays "chicken fried rice" and is not excused by "egg fried rice".
      let p = singular(`${kept.join(" ")} ${m[2]!.toLowerCase()}`).split(" ");
      const headLen = m[2]!.split(/\s+/).length;
      while (p.length > headLen && !dishWords.has(p[0]!)) p = p.slice(1);
      if (p.length === headLen) continue; // only the category word is left
      const phrase = p.join(" ");
      if (asked.includes(phrase)) continue;
      if (!names.some((n) => n.includes(phrase))) out.add(phrase);
    }
    return [...out];
  };
}
