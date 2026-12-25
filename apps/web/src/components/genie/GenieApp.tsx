"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import { MessageSquarePlus, ShoppingBag, X } from "lucide-react";
import { AppHeader } from "@/components/AppHeader";
import type { Profile } from "@/lib/types";
import { CartPanel } from "./CartPanel";
import { GenieChat, type Awaiting } from "./GenieChat";
import type { GenieMessage } from "./parts";

export interface ConversationSummary {
  id: string;
  title: string | null;
  turn: number;
  updated_at: string;
}
export interface ConversationDetail {
  id: string;
  title: string | null;
  messages: GenieMessage[];
  awaiting_confirmation: Awaiting | null;
}

export function GenieApp({ profile, conversations, conversation }: { profile: Profile; conversations: ConversationSummary[]; conversation: ConversationDetail | null }) {
  const [cartVersion, setCartVersion] = useState(0);
  const [cartEditedAt, setCartEditedAt] = useState(0);
  const [cartOpen, setCartOpen] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(conversation?.id ?? null);
  const [chats, setChats] = useState(conversations);

  const bumpCart = useCallback(() => setCartVersion((v) => v + 1), []);
  const onConversation = useCallback((id: string, title?: string) => {
    setActiveId(id);
    // A chat started on this page: list it straight away.
    setChats((list) => (list.some((c) => c.id === id) ? list : [{ id, title: title?.slice(0, 80) ?? "New chat", turn: 1, updated_at: new Date().toISOString() }, ...list]));
    // Keep the address bar in step so a reload reopens this chat.
    window.history.replaceState(null, "", `/chat?c=${id}`);
  }, []);

  return (
    <div className="flex h-dvh flex-col">
      <AppHeader
        name={profile.name}
        right={
          <button onClick={() => setCartOpen(true)} className="rounded-full p-2 text-ink-soft hover:bg-cardamom lg:hidden" aria-label="Open cart">
            <ShoppingBag size={18} />
          </button>
        }
      />
      <div className="mx-auto flex min-h-0 w-full max-w-7xl flex-1">
        <aside className="hidden w-60 shrink-0 flex-col border-r border-line lg:flex" aria-label="Your chats">
          <div className="p-3">
            <a href="/chat" className="flex items-center gap-2 rounded-xl border border-line bg-paper px-3 py-2 text-sm font-medium hover:bg-cardamom">
              <MessageSquarePlus size={16} /> New chat
            </a>
          </div>
          <nav className="flex-1 overflow-y-auto px-2 pb-3">
            {chats.length === 0 && <p className="px-2 text-xs text-ink-soft">Your chats will appear here.</p>}
            {chats.map((c) => (
              <Link
                key={c.id}
                href={`/chat?c=${c.id}`}
                aria-current={c.id === activeId ? "page" : undefined}
                className="block truncate rounded-lg px-2 py-1.5 text-sm text-ink-soft hover:bg-cardamom aria-[current=page]:bg-cardamom aria-[current=page]:font-medium aria-[current=page]:text-ink"
              >
                {c.title || "New chat"}
              </Link>
            ))}
          </nav>
        </aside>

        <main className="min-w-0 flex-1">
          <GenieChat
            key={conversation?.id ?? "new"}
            profile={profile}
            conversationId={conversation?.id ?? null}
            initialMessages={conversation?.messages ?? []}
            initialAwaiting={conversation?.awaiting_confirmation ?? null}
            cartEditedAt={cartEditedAt}
            onConversation={onConversation}
            onActivity={bumpCart}
          />
        </main>

        <aside className="hidden w-80 shrink-0 border-l border-line bg-paper/60 lg:block">
          <CartPanel version={cartVersion} onEdited={() => setCartEditedAt(Date.now())} />
        </aside>
      </div>

      {cartOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Cart">
          <button className="absolute inset-0 bg-ink/40" aria-label="Close cart" onClick={() => setCartOpen(false)} />
          <div className="absolute inset-x-0 bottom-0 max-h-[85dvh] overflow-hidden rounded-t-3xl bg-paper shadow-xl">
            <button onClick={() => setCartOpen(false)} className="absolute top-3 right-3 z-10 rounded-full p-1.5 hover:bg-cardamom" aria-label="Close cart">
              <X size={18} />
            </button>
            <div className="h-[70dvh]">
              <CartPanel version={cartVersion} onEdited={() => setCartEditedAt(Date.now())} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
