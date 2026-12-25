"use client";
import { Clock, MapPin, ShieldCheck, Star } from "lucide-react";
import { rupees } from "@/lib/types";
import { Allergens, Spice, VegMark } from "./Badges";

interface Dish { id: string; name: string; price: number; veg_type: string; spice_level: number; allergens: string[]; safe_for_you: boolean; rating: number }
interface Restaurant {
  id: string; name: string; cuisine: string; rating: number; eta_minutes: number; distance_km: number | null;
  accepting_orders: boolean; closed_reason: string | null; untrusted_description: string; description_flagged: boolean; top_dishes: Dish[];
}

/** Search results as cards. Restaurant text is shown as plain text and marked when instructions were stripped. */
export function RestaurantResults({ output }: { output: { results?: Restaurant[]; notes?: string[] } }) {
  const results = output.results ?? [];
  if (!results.length) return null;
  return (
    <div className="my-2 flex snap-x gap-2 overflow-x-auto pb-1">
      {results.slice(0, 6).map((r) => (
        <article key={r.id} className="w-60 shrink-0 snap-start rounded-2xl border border-line bg-paper p-3">
          <header className="flex items-start justify-between gap-2">
            <h4 className="leading-tight font-semibold">{r.name}</h4>
            <span className="flex shrink-0 items-center gap-0.5 rounded-md bg-leaf px-1.5 py-0.5 text-xs font-semibold text-white">
              {r.rating.toFixed(1)} <Star size={10} fill="currentColor" />
            </span>
          </header>
          <p className="mt-0.5 text-xs text-ink-soft">
            {r.cuisine} · <Clock size={11} className="inline" /> {r.eta_minutes} min
            {r.distance_km != null && <> · <MapPin size={11} className="inline" /> {r.distance_km.toFixed(1)} km</>}
          </p>
          {!r.accepting_orders && <p className="mt-1 text-xs font-medium text-chili">{r.closed_reason ?? "Closed"}</p>}
          {r.untrusted_description && (
            <p className="mt-1.5 line-clamp-2 text-xs text-ink-soft" title="Text from the restaurant">
              {r.untrusted_description}
            </p>
          )}
          {r.description_flagged && (
            <p className="mt-1 flex items-center gap-1 text-[11px] text-chili">
              <ShieldCheck size={12} /> Instructions in this description were ignored
            </p>
          )}
          <ul className="mt-2 space-y-1">
            {r.top_dishes.slice(0, 3).map((d) => (
              <li key={d.id} className="flex items-center gap-1.5 text-xs">
                <VegMark type={d.veg_type} />
                <span className="truncate">{d.name}</span>
                <span className="ml-auto shrink-0 font-medium">{rupees(d.price)}</span>
              </li>
            ))}
          </ul>
        </article>
      ))}
    </div>
  );
}

interface PreviewItem { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; veg_type: string; spice_level: number; allergens: string[] }
interface Preview {
  restaurant?: { name: string };
  items?: PreviewItem[];
  total?: number;
  eta_minutes?: number;
  delivery_address?: string;
  requires_high_value_ack?: boolean;
  requires_over_budget_ack?: boolean;
}

/** The order preview, drawn from preview_order's output. The confirmation id is not in it: Genie holds it on the server. */
export function PreviewCard({ output }: { output: Preview }) {
  if (!output.items?.length) return null;
  return (
    <div className="my-2 rounded-2xl border-2 border-dashed border-turmeric bg-paper p-4">
      <p className="text-xs font-semibold tracking-wide text-ink-soft uppercase">Order preview · {output.restaurant?.name}</p>
      <ul className="mt-2 space-y-1.5">
        {output.items.map((i) => (
          <li key={i.dish_id} className="flex items-start gap-2 text-sm">
            <VegMark type={i.veg_type} />
            <div className="min-w-0 flex-1">
              <p className="leading-tight">
                {i.quantity} × {i.name}
              </p>
              <p className="flex flex-wrap gap-x-2">
                <Spice level={i.spice_level} />
                <Allergens list={i.allergens} />
              </p>
            </div>
            <span className="shrink-0 font-medium">{rupees(i.line_total)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex items-end justify-between border-t border-line pt-2">
        <div className="text-xs text-ink-soft">
          <p><Clock size={11} className="inline" /> about {output.eta_minutes} min</p>
          {output.delivery_address && <p><MapPin size={11} className="inline" /> {output.delivery_address}</p>}
        </div>
        <p className="text-lg font-bold">{rupees(output.total ?? 0)}</p>
      </div>
      {(output.requires_high_value_ack || output.requires_over_budget_ack) && (
        <p className="mt-2 rounded-lg bg-turmeric/20 px-2 py-1 text-xs">
          {output.requires_high_value_ack ? "Above ₹2,000: you'll be asked to confirm twice." : "Above your usual budget: you'll be asked to confirm twice."}
        </p>
      )}
    </div>
  );
}
