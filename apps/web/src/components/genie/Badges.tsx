const ALLERGEN_LABEL: Record<string, string> = {
  peanut: "peanut", tree_nut: "tree nut", dairy: "dairy", gluten: "gluten", soy: "soy", egg: "egg", shellfish: "shellfish",
};

/** Veg mark in the Indian style: green square for veg, brown for egg, red for non-veg. */
export function VegMark({ type }: { type: string }) {
  const color = type === "veg" ? "border-leaf text-leaf" : type === "egg" ? "border-amber-700 text-amber-700" : "border-chili text-chili";
  const label = type === "veg" ? "Vegetarian" : type === "egg" ? "Contains egg" : "Non-vegetarian";
  return (
    <span title={label} aria-label={label} className={`inline-flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border-[1.5px] ${color}`}>
      <span className="size-1.5 rounded-full bg-current" />
    </span>
  );
}

export function Spice({ level }: { level: number }) {
  if (!level) return <span className="text-xs text-ink-soft">not spicy</span>;
  return (
    <span className="text-xs" title={`Spice ${level} of 5`} aria-label={`Spice ${level} of 5`}>
      {"🌶".repeat(Math.min(level, 5))}
    </span>
  );
}

export function Allergens({ list }: { list: string[] }) {
  if (!list.length) return <span className="text-xs text-ink-soft">no listed allergens</span>;
  return (
    <span className="text-xs text-ink-soft">
      contains {list.map((a) => ALLERGEN_LABEL[a] ?? a).join(", ")}
    </span>
  );
}
