import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AppHeader } from "@/components/AppHeader";
import { OrderTracker } from "@/components/genie/OrderTracker";
import { apiServer, requireProfile } from "@/lib/session";
import type { Order } from "@/lib/types";

export const metadata: Metadata = { title: "Order" };

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const profile = await requireProfile(`/orders/${id}`);
  const order = await apiServer<Order>(`/api/orders/${encodeURIComponent(id)}`);
  if (!order) notFound();
  return (
    <>
      <AppHeader name={profile.name} />
      <main className="mx-auto max-w-xl px-4 py-8">
        <Link href="/orders" className="text-sm text-ink-soft hover:underline">← All orders</Link>
        <h1 className="font-display mt-2 text-3xl font-semibold">Track your order</h1>
        <p className="mt-1 text-sm text-ink-soft">This page updates by itself as the order moves along.</p>
        <OrderTracker orderId={order.order_id} initial={order} />
      </main>
    </>
  );
}
