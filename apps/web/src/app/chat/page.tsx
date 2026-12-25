import type { Metadata } from "next";
import { GenieApp, type ConversationDetail, type ConversationSummary } from "@/components/genie/GenieApp";
import { apiServer, requireProfile } from "@/lib/session";

export const metadata: Metadata = { title: "Genie" };
export const maxDuration = 60;

export default async function ChatPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { c } = await searchParams;
  const profile = await requireProfile(c ? `/chat?c=${c}` : "/chat");
  const id = c && /^[0-9a-f-]{36}$/i.test(c) ? c : null;
  const [list, conversation] = await Promise.all([
    apiServer<{ conversations: ConversationSummary[] }>("/api/conversations"),
    id ? apiServer<ConversationDetail>(`/api/conversations/${id}`) : Promise.resolve(null),
  ]);
  return <GenieApp profile={profile} conversations={list?.conversations ?? []} conversation={conversation} />;
}
