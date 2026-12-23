/**
 * Genie chat endpoints.
 *
 *   POST /api/chat                  { conversation_id?, message } -> UI message stream (SSE)
 *   GET  /api/conversations         the user's chats, newest first
 *   GET  /api/conversations/:id     one chat's messages (for reloading the page)
 *
 * The browser sends only the new message; history, chat limits and the pending
 * preview live in the database, scoped to the signed-in user.
 */
import { desc, eq } from "drizzle-orm";
import { Router, type Request } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { startTurn, loadConversation, type GenieDeps } from "../agent/genie.ts";
import { hasGeminiKey } from "../agent/model.ts";
import { config } from "../config.ts";
import { conversations } from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import { bearer, requireUser } from "./rest.ts";

const ChatBody = z.object({
  conversation_id: z.string().uuid().optional(),
  message: z.string().trim().min(1, "Say something").max(1000),
});

export function chatRouter(deps: GenieDeps) {
  const { db } = deps;
  const r = Router();
  const auth = requireUser(db);
  // Each turn spends LLM quota, so limit per user, not per IP.
  const chatLimiter = rateLimit({
    windowMs: 60_000,
    limit: config.chatRateLimitPerMinute,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: Request) => req.user?.id ?? "anonymous",
    message: { error: { code: "RATE_LIMITED", message: "Too many messages. Wait a minute and try again." } },
  });

  r.post("/chat", auth, chatLimiter, async (req, res) => {
    const body = ChatBody.parse(req.body);
    if (!deps.model && !hasGeminiKey()) throw new AppError("AGENT_UNAVAILABLE", "Genie is not configured on this server (no Gemini key).", 503);

    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) abort.abort();
    });

    const started = Date.now();
    const turn = await startTurn(deps, {
      user: req.user!,
      token: bearer(req)!,
      conversationId: body.conversation_id,
      text: body.message,
      abortSignal: abort.signal,
    });

    let servedBy: string | undefined;
    turn.stream.pipeUIMessageStreamToResponse(res, {
      originalMessages: turn.uiHistory,
      headers: { "X-Conversation-Id": turn.conversationId },
      messageMetadata: ({ part }) => {
        if (part.type === "finish-step") servedBy = part.response?.modelId ?? servedBy;
        if (part.type === "start") return { conversation_id: turn.conversationId, turn: turn.turn, mode: turn.mode };
        if (part.type === "finish") {
          return {
            conversation_id: turn.conversationId,
            model: servedBy,
            usage: { input_tokens: part.totalUsage.inputTokens ?? 0, output_tokens: part.totalUsage.outputTokens ?? 0 },
            tool_calls: turn.trace.length,
            trace: turn.trace,
            latency_ms: Date.now() - started,
          };
        }
        return undefined;
      },
      onFinish: async ({ messages }) => {
        await turn.finalize(messages);
      },
      onError: (e) => {
        console.error("genie stream error", e);
        void turn.finalize();
        return "Genie hit a problem answering that. Please try again in a moment.";
      },
    });
  });

  r.get("/conversations", auth, async (req, res) => {
    const rows = await db
      .select({ id: conversations.id, title: conversations.title, turn: conversations.turn, updated_at: conversations.updatedAt })
      .from(conversations)
      .where(eq(conversations.userId, req.user!.id))
      .orderBy(desc(conversations.updatedAt))
      .limit(30);
    res.json({ conversations: rows });
  });

  r.get("/conversations/:id", auth, async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) throw new AppError("NOT_FOUND", "Conversation not found", 404);
    const c = await loadConversation(db, req.user!, id.data);
    const pending = c.pending as { total?: number; needs?: string[]; stage?: string } | null;
    res.json({
      id: c.id,
      title: c.title,
      turn: c.turn,
      messages: c.uiMessages,
      constraints: c.constraints,
      // The confirmation id itself never leaves the server.
      awaiting_confirmation: pending ? { total: pending.total, needs: pending.needs, stage: pending.stage } : null,
    });
  });

  return r;
}
