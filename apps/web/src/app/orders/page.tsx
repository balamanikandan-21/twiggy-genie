import type { Metadata } from "next";
import Link from "next/link";
import { AppHeader } from "@/components/AppHeader";
import { apiServer, requireProfile } from "@/lib/session";
import { rupees, STATUS_LABEL, type Order } from "@/lib/types";

export const metadata: Metadata = { title: "Orders" };

const tone: Record<string, string> = {
  DELIVERED: "bg-leaf/10 text-leaf",
  CANCELLED: "bg-chili/10 text-chili",
};

export default async function OrdersPage() {
  const profile = await requireProfile("/orders");
  const data = await apiServer<{ orders: Order[] }>("/api/orders");
  const orders = data?.orders ?? [];
  return (
    <>
      <AppHeader name={profile.name} />
      <main className="mx-auto max-w-2xl px-4 py-8">
        <h1 className="font-display text-3xl font-semibold">Your orders</h1>
        {orders.length === 0 ? (
          <div className="mt-8 rounded-3xl border border-line bg-paper p-8 text-center text-ink-soft">
            <p className="text-3xl">🥡</p>
            <p className="mt-2">No orders yet.</p>
            <Link href="/chat" className="mt-4 inline-block rounded-full bg-tomato px-5 py-2 font-semibold text-white hover:bg-tomato-dark">Ask Genie</Link>
          </div>
        ) : (
          <ul className="mt-6 space-y-3">
            {orders.map((o) => (
              <li key={o.order_id}>
                <Link href={`/orders/${o.order_id}`} className="block rounded-2xl border border-line bg-paper p-4 hover:border-ink/30">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-semibold">{o.restaurant.name}</p>
                      <p className="text-sm text-ink-soft">{o.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}</p>
                      <p className="mt-1 text-xs text-ink-soft">{new Date(o.placed_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</p>
                    </div>
                    <div className="text-right">
                      <p className="font-bold">{rupees(o.total)}</p>
                      <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-medium ${tone[o.status] ?? "bg-turmeric/20"}`}>{STATUS_LABEL[o.status]}</span>
                    </div>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </main>
    </>
  );
}
