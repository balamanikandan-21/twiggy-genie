"use client";
import { useCallback, useEffect, useState } from "react";
import { Bike, Check, ChefHat, CircleX, PackageCheck, Receipt } from "lucide-react";
import { api } from "@/lib/api";
import { rupees, STATUS_FLOW, STATUS_LABEL, type Order, type OrderStatus } from "@/lib/types";

const ICON: Record<OrderStatus, React.ReactNode> = {
  PLACED: <Receipt size={14} />,
  ACCEPTED: <Check size={14} />,
  PREPARING: <ChefHat size={14} />,
  OUT_FOR_DELIVERY: <Bike size={14} />,
  DELIVERED: <PackageCheck size={14} />,
  CANCELLED: <CircleX size={14} />,
};
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/**
 * Live order status. The API works status out from the time since the order was
 * placed, and tells us when the next change is due (next_status_at), so we
 * refetch exactly then and stop once the order is delivered or cancelled.
 */
export function OrderTracker({ orderId, initial, compact = false }: { orderId: string; initial?: Partial<Order>; compact?: boolean }) {
  const [order, setOrder] = useState<Order | null>(initial && "timeline" in initial ? (initial as Order) : null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const load = useCallback(async () => {
    try {
      setOrder(await api<Order>(`/api/orders/${orderId}`));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [orderId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!order || order.status === "DELIVERED" || order.status === "CANCELLED") return;
    const due = order.next_status_at ? new Date(order.next_status_at).getTime() - Date.now() : 15_000;
    const t = setTimeout(() => void load(), Math.min(Math.max(due + 400, 1_500), 30_000));
    return () => clearTimeout(t);
  }, [order, load]);

  async function cancel() {
    setCancelling(true);
    try {
      setOrder(await api<Order>(`/api/orders/${orderId}/cancel`, { method: "POST" }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCancelling(false);
    }
  }

  if (!order) return <div className="my-2 h-24 animate-pulse rounded-2xl bg-cardamom" aria-label="Loading order" />;
  const cancelled = order.status === "CANCELLED";
  const reachedIdx = cancelled ? -1 : STATUS_FLOW.indexOf(order.status);

  return (
    <section className="my-2 rounded-2xl border border-line bg-paper p-4" aria-live="polite">
      <header className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold tracking-wide text-ink-soft uppercase">Order · {order.restaurant.name}</p>
          <p className={`mt-0.5 text-lg font-semibold ${cancelled ? "text-chili" : ""}`}>{STATUS_LABEL[order.status]}</p>
          {!cancelled && order.status !== "DELIVERED" && order.delivered_by && (
            <p className="text-sm text-ink-soft">Arrives by about {time(order.delivered_by)}</p>
          )}
        </div>
        <p className="font-bold">{rupees(order.total)}</p>
      </header>

      <ol className="mt-3 grid grid-cols-5 gap-1" aria-label="Order progress">
        {STATUS_FLOW.map((s, i) => {
          const done = i <= reachedIdx;
          const at = order.timeline.find((t) => t.status === s)?.at;
          return (
            <li key={s} className="flex flex-col items-center text-center">
              <span className={`flex size-7 items-center justify-center rounded-full ${done ? "bg-leaf text-white" : "bg-cardamom text-ink-soft"} ${i === reachedIdx && s !== "DELIVERED" ? "ring-4 ring-leaf/20" : ""}`}>
                {ICON[s]}
              </span>
              {!compact && <span className="mt-1 text-[10px] leading-tight text-ink-soft">{STATUS_LABEL[s]}</span>}
              {!compact && at && done && <span className="text-[10px] text-ink-soft">{time(at)}</span>}
            </li>
          );
        })}
      </ol>

      {!compact && (
        <ul className="mt-3 border-t border-line pt-2 text-sm">
          {order.items.map((i) => (
            <li key={i.dish_id} className="flex justify-between">
              <span>{i.quantity} × {i.name}</span>
              <span className="text-ink-soft">{rupees(i.unit_price * i.quantity)}</span>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="mt-2 text-xs text-chili">{error}</p>}
      {order.cancellable && (
        <button onClick={cancel} disabled={cancelling} className="mt-3 rounded-full border border-chili px-3 py-1 text-xs font-semibold text-chili hover:bg-chili/10 disabled:opacity-60">
          {cancelling ? "Cancelling…" : "Cancel order"}
        </button>
      )}
    </section>
  );
}
