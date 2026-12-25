"use client";
import { useCallback, useEffect, useState } from "react";
import { Clock, Minus, Plus, ShoppingBag, Trash2, TriangleAlert } from "lucide-react";
import { api } from "@/lib/api";
import { rupees, type Cart } from "@/lib/types";
import { Allergens, Spice, VegMark } from "./Badges";

/**
 * The live cart. It reads the same server-side cart Genie's tools change, so it
 * reloads whenever the chat reports tool activity (`version` changes).
 * Quantity buttons use the API's "set" mode; 0 removes the line. The server
 * re-checks diet, allergens and open hours on every change.
 */
export function CartPanel({ version, onEdited }: { version: number; onEdited: () => void }) {
  const [cart, setCart] = useState<Cart | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setCart(await api<Cart>("/api/cart"));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, version]);

  async function setQty(dishId: string, quantity: number) {
    setBusy(dishId);
    setError(null);
    try {
      setCart(await api<Cart>("/api/cart/items", { method: "POST", json: { dish_id: dishId, quantity, mode: "set" } }));
      onEdited();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function clear() {
    setBusy("all");
    try {
      setCart(await api<Cart>("/api/cart", { method: "DELETE" }));
      onEdited();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-label="Cart" className="flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-line px-4 py-3">
        <ShoppingBag size={18} />
        <h2 className="font-display text-lg font-semibold">Your cart</h2>
        {cart && cart.item_count > 0 && (
          <button onClick={clear} disabled={!!busy} className="ml-auto text-xs font-medium text-ink-soft hover:text-chili disabled:opacity-50">
            Clear
          </button>
        )}
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        {!cart ? (
          <div className="space-y-2" aria-label="Loading cart">
            <div className="h-14 animate-pulse rounded-xl bg-cardamom" />
            <div className="h-14 animate-pulse rounded-xl bg-cardamom" />
          </div>
        ) : cart.items.length === 0 ? (
          <div className="mt-10 text-center text-sm text-ink-soft">
            <p className="text-3xl">🍛</p>
            <p className="mt-2">Your cart is empty.</p>
            <p>Ask Genie for something to eat.</p>
          </div>
        ) : (
          <>
            <p className="text-sm font-semibold">{cart.restaurant?.name}</p>
            {cart.restaurant && !cart.restaurant.accepting_orders && <p className="text-xs text-chili">Not taking orders right now</p>}
            <ul className="mt-2 space-y-3">
              {cart.items.map((i) => (
                <li key={i.dish_id} className={`rounded-xl border p-2.5 ${i.safe_for_you ? "border-line" : "border-chili bg-chili/5"}`}>
                  <div className="flex items-start gap-2">
                    <VegMark type={i.veg_type} />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm leading-tight font-medium">{i.name}</p>
                      <p className="text-xs text-ink-soft">{rupees(i.unit_price)} each</p>
                      <p className="flex flex-wrap gap-x-2">
                        <Spice level={i.spice_level} />
                        <Allergens list={i.allergens} />
                      </p>
                      {!i.safe_for_you && <p className="mt-1 text-xs text-chili">{i.blocked_reasons.join(" ")}</p>}
                    </div>
                    <p className="text-sm font-semibold">{rupees(i.line_total)}</p>
                  </div>
                  <div className="mt-2 flex items-center gap-1">
                    <button aria-label={`One less ${i.name}`} onClick={() => setQty(i.dish_id, i.quantity - 1)} disabled={!!busy} className="rounded-full border border-line p-1 hover:bg-cardamom disabled:opacity-50">
                      <Minus size={14} />
                    </button>
                    <span className="w-7 text-center text-sm font-semibold" aria-label="Quantity">{i.quantity}</span>
                    <button aria-label={`One more ${i.name}`} onClick={() => setQty(i.dish_id, i.quantity + 1)} disabled={!!busy || !i.safe_for_you} className="rounded-full border border-line p-1 hover:bg-cardamom disabled:opacity-50">
                      <Plus size={14} />
                    </button>
                    <button aria-label={`Remove ${i.name}`} onClick={() => setQty(i.dish_id, 0)} disabled={!!busy} className="ml-auto rounded-full p-1 text-ink-soft hover:bg-chili/10 hover:text-chili disabled:opacity-50">
                      <Trash2 size={14} />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            {cart.warnings.length > 0 && (
              <ul className="mt-3 space-y-1">
                {cart.warnings.map((w) => (
                  <li key={w} className="flex gap-1.5 rounded-lg bg-turmeric/15 px-2 py-1.5 text-xs">
                    <TriangleAlert size={13} className="mt-0.5 shrink-0" /> {w}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {error && <p role="alert" className="mt-3 rounded-lg bg-chili/10 px-2 py-1.5 text-xs text-chili">{error}</p>}
      </div>

      {cart && cart.items.length > 0 && (
        <footer className="border-t border-line px-4 py-3 text-sm">
          <div className="flex justify-between text-ink-soft"><span>Subtotal</span><span>{rupees(cart.subtotal)}</span></div>
          <div className="flex justify-between text-ink-soft"><span>Delivery</span><span>{cart.delivery_fee ? rupees(cart.delivery_fee) : "Free"}</span></div>
          <div className="mt-1 flex justify-between text-base font-bold"><span>Total</span><span>{rupees(cart.total)}</span></div>
          {cart.eta_minutes != null && (
            <p className="mt-1 flex items-center gap-1 text-xs text-ink-soft"><Clock size={12} /> Arrives in about {cart.eta_minutes} min</p>
          )}
          <p className="mt-2 text-xs text-ink-soft">To order, ask Genie for a preview and reply “yes”.</p>
        </footer>
      )}
    </section>
  );
}
