"use client";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, RotateCcw, ShieldCheck, Sparkles } from "lucide-react";
import { api } from "@/lib/api";
import { rupees, type Profile } from "@/lib/types";
import { PreviewCard, RestaurantResults } from "./Cards";
import { OrderTracker } from "./OrderTracker";
import { isToolPart, textOf, toolError, toolNameOf, type GenieMessage, type ToolPart } from "./parts";
import { RichText } from "./RichText";
import { ToolTrace } from "./ToolTrace";

export interface Awaiting {
  total?: number;
  needs?: string[];
  stage?: "previewed" | "asked_again";
}

interface Props {
  profile: Profile;
  conversationId: string | null;
  initialMessages: GenieMessage[];
  initialAwaiting: Awaiting | null;
  /** Bumped by the cart panel when the user edits the cart by hand. */
  cartEditedAt: number;
  onConversation: (id: string, title?: string) => void;
  onActivity: () => void;
}

const SUGGESTIONS = (p: Profile) => [
  `Something spicy under ₹300 that arrives in 30 minutes`,
  `A light ${p.diet === "nonveg" ? "" : "veg "}lunch for under ₹250`,
  `What's good tonight?`,
  `Where is my order?`,
];

export function GenieChat({ profile, conversationId, initialMessages, initialAwaiting, cartEditedAt, onConversation, onActivity }: Props) {
  const convRef = useRef<string | null>(conversationId);
  const [awaiting, setAwaiting] = useState<Awaiting | null>(initialAwaiting);
  const [previewSeenAt, setPreviewSeenAt] = useState(() => (initialAwaiting ? Date.now() : 0));
  const [input, setInput] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // The browser sends only the new message; the server keeps the history and
  // the pending preview, scoped to the signed-in user.
  const transport = useMemo(
    () =>
      new DefaultChatTransport<GenieMessage>({
        api: "/api/chat",
        prepareSendMessagesRequest: ({ messages }) => {
          const last = messages[messages.length - 1]!;
          return { body: { conversation_id: convRef.current ?? undefined, message: textOf(last) } };
        },
      }),
    [],
  );

  const firstUserRef = useRef<string>("");
  const firstUserText = () => firstUserRef.current;

  const refreshAwaiting = useCallback(async () => {
    if (!convRef.current) return;
    try {
      const c = await api<{ awaiting_confirmation: Awaiting | null }>(`/api/conversations/${convRef.current}`);
      setAwaiting(c.awaiting_confirmation);
      if (c.awaiting_confirmation) setPreviewSeenAt(Date.now());
    } catch {
      /* the bar just stays as it was */
    }
  }, []);

  const { messages, sendMessage, status, error, clearError, setMessages } = useChat<GenieMessage>({
    id: conversationId ?? undefined,
    messages: initialMessages,
    transport,
    throttle: 50,
    onFinish: async ({ message }) => {
      const id = message.metadata?.conversation_id;
      if (id && id !== convRef.current) {
        convRef.current = id;
        onConversation(id, firstUserText());
      }
      onActivity();
      await refreshAwaiting();
    },
    onError: () => onActivity(),
  });

  // The conversation id also arrives at the start of the stream; keep it as soon as it does.
  const lastMeta = messages[messages.length - 1]?.metadata;
  useEffect(() => {
    const id = lastMeta?.conversation_id;
    if (id && !convRef.current) {
      convRef.current = id;
      onConversation(id, firstUserText());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastMeta, onConversation]);

  // Refresh the cart as tool results stream in, not only at the end of the turn.
  const toolOutputs = messages.reduce((n, m) => n + m.parts.filter((p) => isToolPart(p) && (p as ToolPart).state === "output-available").length, 0);
  useEffect(() => {
    if (toolOutputs) onActivity();
  }, [toolOutputs, onActivity]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, status]);

  const busy = status === "submitted" || status === "streaming";
  const last = messages[messages.length - 1];
  const lastHasText = last?.role === "assistant" && textOf(last).trim().length > 0;
  const cartChangedSincePreview = !!awaiting && cartEditedAt > previewSeenAt;

  function send(text: string) {
    const t = text.trim();
    if (!t || busy) return;
    clearError();
    setAwaiting(null);
    if (!firstUserRef.current) firstUserRef.current = t;
    void sendMessage({ text: t });
    setInput("");
  }

  async function reloadConversation() {
    clearError();
    if (!convRef.current) return;
    const c = await api<{ messages: GenieMessage[]; awaiting_confirmation: Awaiting | null }>(`/api/conversations/${convRef.current}`).catch(() => null);
    if (c) {
      setMessages(c.messages);
      setAwaiting(c.awaiting_confirmation);
    }
    onActivity();
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex-1 overflow-y-auto px-4 py-6">
        <div className="mx-auto max-w-2xl space-y-5">
          {messages.length === 0 && (
            <div className="animate-rise pt-6 text-center">
              <p className="inline-flex items-center gap-1.5 rounded-full bg-cardamom px-3 py-1 text-xs font-medium text-ink-soft">
                <ShieldCheck size={13} /> {profile.diet === "nonveg" ? "Non-veg" : profile.diet} · {profile.allergens.length ? `no ${profile.allergens.join(", ")}` : "no allergies set"} · budget {rupees(profile.budget)} · {profile.city}
              </p>
              <h1 className="font-display mt-5 text-3xl font-semibold">What are you in the mood for?</h1>
              <p className="mt-2 text-ink-soft">Ask in your own words. Genie shows the cart and waits for your “yes”.</p>
              <div className="mt-6 grid gap-2 sm:grid-cols-2">
                {SUGGESTIONS(profile).map((s) => (
                  <button key={s} onClick={() => send(s)} className="rounded-2xl border border-line bg-paper px-4 py-3 text-left text-sm hover:border-ink/30 hover:bg-cardamom">
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m, i) =>
            m.role === "user" ? (
              <div key={m.id || `m${i}`} className="animate-rise flex justify-end">
                <p className="max-w-[85%] rounded-2xl rounded-br-sm bg-ink px-4 py-2.5 whitespace-pre-wrap text-cream">{textOf(m)}</p>
              </div>
            ) : (
              <AssistantMessage key={m.id || `m${i}`} message={m} />
            ),
          )}

          {(status === "submitted" || (status === "streaming" && !lastHasText)) && (
            <div className="flex items-center gap-2 text-sm text-ink-soft" role="status">
              <Sparkles size={16} className="animate-pulse text-turmeric" />
              {status === "submitted" ? "Genie is thinking… the first reply after a quiet spell can take a minute." : "Genie is working on it…"}
            </div>
          )}

          {error && (
            <div role="alert" className="rounded-2xl border border-chili/30 bg-chili/5 p-3 text-sm">
              <p className="font-medium text-chili">Genie couldn&apos;t finish that reply.</p>
              <p className="mt-0.5 text-ink-soft">{readableError(error)}</p>
              <button onClick={reloadConversation} className="mt-2 inline-flex items-center gap-1 rounded-full border border-line bg-paper px-3 py-1 text-xs font-medium hover:bg-cardamom">
                <RotateCcw size={12} /> Reload chat
              </button>
            </div>
          )}
          <div ref={endRef} />
        </div>
      </div>

      {awaiting && !busy && (
        <div className="border-t border-line bg-paper/95 px-4 py-3">
          <div className="mx-auto flex max-w-2xl flex-wrap items-center gap-3">
            {cartChangedSincePreview ? (
              <>
                <p className="flex-1 text-sm">You changed the cart after the preview. Genie needs to show a fresh one first.</p>
                <button onClick={() => send("Please preview my cart again.")} className="rounded-full bg-ink px-4 py-2 text-sm font-semibold text-cream hover:bg-ink/90">
                  Preview again
                </button>
              </>
            ) : (
              <>
                <div className="flex-1 text-sm">
                  <p className="font-semibold">
                    {awaiting.stage === "asked_again" ? "Confirm once more" : "Ready to order"} · {rupees(awaiting.total ?? 0)}
                  </p>
                  {awaiting.needs?.length ? (
                    <p className="text-xs text-ink-soft">
                      {awaiting.needs.includes("high_value") && "Over ₹2,000. "}
                      {awaiting.needs.includes("over_budget") && "Over your usual budget. "}
                      {awaiting.needs.includes("over_stated_limit") && "Over the limit you mentioned. "}
                      {awaiting.stage === "asked_again" ? "Say yes again to place it." : "Genie will ask you to confirm twice."}
                    </p>
                  ) : (
                    <p className="text-xs text-ink-soft">Nothing is ordered until you say yes.</p>
                  )}
                </div>
                <button onClick={() => inputRef.current?.focus()} className="rounded-full border border-line px-4 py-2 text-sm font-medium hover:bg-cardamom">
                  Change something
                </button>
                <button onClick={() => send("yes")} className="rounded-full bg-tomato px-5 py-2 text-sm font-semibold text-white hover:bg-tomato-dark">
                  {awaiting.stage === "asked_again" ? "Yes, I'm sure" : "Yes, place order"}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
        className="border-t border-line bg-cream px-4 py-3"
      >
        <div className="mx-auto flex max-w-2xl items-end gap-2 rounded-3xl border border-line bg-paper p-2 focus-within:border-ink/30 focus-within:ring-2 focus-within:ring-turmeric/30">
          <label htmlFor="genie-input" className="sr-only">Message Genie</label>
          <textarea
            id="genie-input"
            ref={inputRef}
            rows={1}
            value={input}
            maxLength={1000}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(input);
              }
            }}
            placeholder={busy ? "Genie is working…" : "Ask for food, change the cart, or say yes"}
            className="max-h-40 min-h-10 flex-1 resize-none bg-transparent px-3 py-2 outline-none field-sizing-content"
          />
          <button type="submit" disabled={busy || !input.trim()} aria-label="Send" className="rounded-full bg-tomato p-2.5 text-white hover:bg-tomato-dark disabled:bg-ink/20">
            <ArrowUp size={18} />
          </button>
        </div>
      </form>
    </div>
  );
}

function readableError(e: Error): string {
  try {
    const parsed = JSON.parse(e.message) as { error?: { message?: string } };
    if (parsed.error?.message) return parsed.error.message;
  } catch {
    /* not JSON */
  }
  return e.message || "Please try again.";
}

function AssistantMessage({ message }: { message: GenieMessage }) {
  const tools = message.parts.filter(isToolPart) as ToolPart[];
  const okOutput = (name: string) => tools.filter((p) => toolNameOf(p) === name && p.state === "output-available" && !toolError(p)).at(-1)?.output;
  const search = okOutput("search_restaurants") as Parameters<typeof RestaurantResults>[0]["output"] | undefined;
  const preview = okOutput("preview_order") as Parameters<typeof PreviewCard>[0]["output"] | undefined;
  const order = (okOutput("place_order") ?? okOutput("track_order") ?? okOutput("cancel_order")) as { order_id?: string } | undefined;
  const text = textOf(message);
  const meta = message.metadata;

  return (
    <div className="animate-rise">
      <ToolTrace message={message} />
      {search && !preview && !order && <RestaurantResults output={search} />}
      {preview && !order && <PreviewCard output={preview} />}
      {order?.order_id && <OrderTracker orderId={order.order_id} />}
      {text && (
        <div className="max-w-[95%] rounded-2xl rounded-bl-sm bg-paper px-4 py-3 shadow-sm">
          <RichText text={text} />
        </div>
      )}
      {meta?.latency_ms != null && (
        <p className="mt-1 text-[11px] text-ink-soft">
          {(meta.latency_ms / 1000).toFixed(1)}s · {meta.tool_calls ?? 0} tool call{meta.tool_calls === 1 ? "" : "s"}
          {meta.model ? ` · ${meta.model}` : ""}
          {meta.mode === "clarify" ? " · asked to clarify" : ""}
        </p>
      )}
    </div>
  );
}
