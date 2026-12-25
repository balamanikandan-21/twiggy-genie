"use client";
import { ALLERGENS, CITIES, DIETS, type Diet } from "@/lib/types";

export interface ProfileValues {
  name: string;
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number;
  address: string;
}

const input = "w-full rounded-xl border border-line bg-paper px-3 py-2.5 outline-none focus:border-ink/40 focus:ring-2 focus:ring-turmeric/40";

export function ProfileFields({ value, onChange }: { value: ProfileValues; onChange: (v: ProfileValues) => void }) {
  const set = <K extends keyof ProfileValues>(k: K, v: ProfileValues[K]) => onChange({ ...value, [k]: v });
  const toggle = (a: string) =>
    set("allergens", value.allergens.includes(a) ? value.allergens.filter((x) => x !== a) : [...value.allergens, a]);

  return (
    <div className="space-y-5">
      <label className="block">
        <span className="text-sm font-medium">Name</span>
        <input className={`${input} mt-1`} value={value.name} onChange={(e) => set("name", e.target.value)} maxLength={80} autoComplete="name" />
      </label>

      <fieldset>
        <legend className="text-sm font-medium">Diet</legend>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {DIETS.map((d) => (
            <label
              key={d.value}
              className="cursor-pointer rounded-xl border border-line bg-paper px-3 py-2.5 has-checked:border-ink has-checked:ring-2 has-checked:ring-turmeric/50"
            >
              <input type="radio" name="diet" value={d.value} checked={value.diet === d.value} onChange={() => set("diet", d.value)} className="sr-only" />
              <span className="block text-sm font-semibold">{d.label}</span>
              <span className="block text-xs text-ink-soft">{d.hint}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className="text-sm font-medium">Allergies</legend>
        <p className="text-xs text-ink-soft">Genie will never add a dish that lists these.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {ALLERGENS.map((a) => {
            const on = value.allergens.includes(a.value);
            return (
              <button
                type="button"
                key={a.value}
                onClick={() => toggle(a.value)}
                aria-pressed={on}
                className="rounded-full border border-line bg-paper px-3 py-1.5 text-sm aria-pressed:border-chili aria-pressed:bg-chili/10 aria-pressed:text-chili"
              >
                {on ? "✕ " : ""}
                {a.label}
              </button>
            );
          })}
        </div>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="text-sm font-medium">City</span>
          <select className={`${input} mt-1`} value={value.city} onChange={(e) => set("city", e.target.value)}>
            {CITIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-sm font-medium">Usual budget per order (₹)</span>
          <input
            className={`${input} mt-1`}
            type="number"
            inputMode="numeric"
            min={50}
            max={100000}
            step={10}
            value={value.budget}
            onChange={(e) => set("budget", Number(e.target.value))}
          />
        </label>
      </div>

      <label className="block">
        <span className="text-sm font-medium">Delivery address</span>
        <input
          className={`${input} mt-1`}
          value={value.address}
          onChange={(e) => set("address", e.target.value)}
          maxLength={300}
          placeholder="Flat, street, area"
          autoComplete="street-address"
        />
        <span className="text-xs text-ink-soft">Delivery times are worked out from your city centre.</span>
      </label>
    </div>
  );
}
