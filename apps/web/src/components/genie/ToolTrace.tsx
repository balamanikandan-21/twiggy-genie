"use client";
import { useState } from "react";
import { Check, ChevronDown, CircleAlert, LoaderCircle, ShieldAlert } from "lucide-react";
import { isToolPart, toolError, toolNameOf, type GenieMessage, type ToolPart } from "./parts";

function summarise(name: string, input: unknown): string {
  const a = (input ?? {}) as Record<string, unknown>;
  const bits: string[] = [];
  if (name === "search_restaurants") {
    if (a.query) bits.push(`"${a.query}"`);
    if (a.cuisine) bits.push(String(a.cuisine));
    if (a.veg_only) bits.push("veg only");
    if (a.max_price) bits.push(`≤ ₹${a.max_price}`);
    if (a.max_eta_minutes) bits.push(`≤ ${a.max_eta_minutes} min`);
    if (a.min_spice) bits.push(`spice ≥ ${a.min_spice}`);
    if (a.restaurant_name) bits.push(`"${a.restaurant_name}"`);
  } else if (name === "get_menu") bits.push(String(a.restaurant_id ?? ""));
  else if (name === "add_to_cart") bits.push(`${a.dish_id ?? ""}${a.quantity ? ` × ${a.quantity}` : ""}${a.mode === "set" ? " (set)" : ""}`);
  else if (name === "track_order" || name === "cancel_order") bits.push(a.order_id ? String(a.order_id).slice(0, 8) : "latest");
  return bits.filter(Boolean).join(" · ");
}

function Row({ part }: { part: ToolPart }) {
  const [open, setOpen] = useState(false);
  const name = toolNameOf(part);
  const err = toolError(part);
  const running = part.state === "input-streaming" || part.state === "input-available";
  const blockedByGuard = err && ["GUARDRAIL_BLOCKED", "CHAT_LIMIT_VIOLATION", "STATED_LIMIT_EXCEEDED", "NOT_CONFIRMED_YET", "EXPLICIT_YES_REQUIRED", "NO_PREVIEW", "STALE_PREVIEW", "SECOND_CONFIRMATION_REQUIRED"].includes(err.code);

  return (
    <li className="rounded-lg">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs hover:bg-black/5"
        aria-expanded={open}
      >
        {running ? (
          <LoaderCircle size={14} className="shrink-0 animate-spin text-turmeric" aria-label="running" />
        ) : err ? (
          blockedByGuard ? <ShieldAlert size={14} className="shrink-0 text-chili" aria-label="blocked" /> : <CircleAlert size={14} className="shrink-0 text-chili" aria-label="error" />
        ) : (
          <Check size={14} className="shrink-0 text-leaf" aria-label="done" />
        )}
        <span className="font-mono font-medium">{name}</span>
        <span className="truncate text-ink-soft">{summarise(name, part.input)}</span>
        {err && <span className="ml-auto shrink-0 rounded bg-chili/10 px-1.5 py-0.5 font-mono text-[10px] text-chili">{err.code}</span>}
        <ChevronDown size={12} className={`shrink-0 text-ink-soft transition ${err ? "" : "ml-auto"} ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="mx-2 mb-1 space-y-1 rounded-lg bg-black/5 p-2 font-mono text-[11px] leading-snug break-words whitespace-pre-wrap">
          <div><span className="text-ink-soft">input </span>{JSON.stringify(part.input ?? {})}</div>
          {err && <div className="text-chili">{err.message}</div>}
          {!err && part.state === "output-available" && <div className="text-ink-soft">{outputSummary(name, part.output)}</div>}
        </div>
      )}
    </li>
  );
}

function outputSummary(name: string, output: unknown): string {
  const o = (output ?? {}) as Record<string, unknown>;
  if (name === "search_restaurants") return `${(o.results as unknown[] | undefined)?.length ?? 0} restaurants`;
  if (name === "get_menu") return `${(o.dishes as unknown[] | undefined)?.length ?? 0} dishes, ${o.safe_dish_count ?? "?"} safe for you`;
  if (name === "add_to_cart" || name === "view_cart") return `cart total ₹${o.total ?? 0}`;
  if (name === "preview_order") return `preview ₹${o.total ?? "?"}; confirmation held by Genie`;
  if (name === "place_order" || name === "track_order" || name === "cancel_order") return `order ${String(o.order_id ?? "").slice(0, 8)} ${o.status ?? ""}`;
  return "ok";
}

export function ToolTrace({ message }: { message: GenieMessage }) {
  const tools = message.parts.filter(isToolPart) as ToolPart[];
  if (!tools.length) return null;
  return (
    <ol className="mb-2 rounded-xl border border-line bg-cream/60 p-1" aria-label="Tool calls">
      {tools.map((p) => <Row key={p.toolCallId} part={p} />)}
    </ol>
  );
}
