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
import { createIdGenerator, JsonToSseTransformStream, UI_MESSAGE_STREAM_HEADERS } from "ai";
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

const newMessageId = createIdGenerator({ prefix: "msg", size: 16 });
const FRIENDLY_ERROR = "Genie hit a problem answering that. Please try again in a moment.";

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

    // No abort on client disconnect: the turn runs to completion on the server
    // and is saved, so a closed tab never leaves a half-finished, locked chat.
    const started = Date.now();
    const turn = await startTurn(deps, {
      user: req.user!,
      token: bearer(req)!,
      conversationId: body.conversation_id,
      text: body.message,
    });

    const usageByModel: Record<string, { input_tokens: number; output_tokens: number; steps: number }> = {};
    const ui = turn.stream.toUIMessageStream({
      originalMessages: turn.uiHistory,
      // Saved chats need a real id on each reply; without one every assistant
      // message is stored with id "" and the web UI cannot tell them apart.
      generateMessageId: newMessageId,
      messageMetadata: ({ part }) => {
        if (part.type === "finish-step") {
          const id = part.response?.modelId ?? "unknown";
          const u = (usageByModel[id] ??= { input_tokens: 0, output_tokens: 0, steps: 0 });
          u.input_tokens += part.usage.inputTokens ?? 0;
          u.output_tokens += part.usage.outputTokens ?? 0;
          u.steps += 1;
        }
        if (part.type === "start") return { conversation_id: turn.conversationId, turn: turn.turn, mode: turn.mode };
        if (part.type === "finish") {
          const models = Object.keys(usageByModel);
          return {
            conversation_id: turn.conversationId,
            model: models.length === 1 ? models[0] : models.join(" + "),
            usage: { input_tokens: part.totalUsage.inputTokens ?? 0, output_tokens: part.totalUsage.outputTokens ?? 0 },
            usage_by_model: usageByModel,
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
        console.error("genie stream error", e instanceof Error ? e.message : e);
        return FRIENDLY_ERROR;
      },
    });
    // Write the stream ourselves instead of pipeUIMessageStreamToResponse: when the
    // model's response dies mid-stream (e.g. a Gemini body timeout), the SDK helper
    // leaves a rejected promise unhandled, and Node exits, taking the API down for
    // everyone. Here the failure is caught, the browser gets an error part, and the
    // response ends cleanly.
    res.on("error", () => undefined);
    res.writeHead(200, { ...UI_MESSAGE_STREAM_HEADERS, "X-Conversation-Id": turn.conversationId });
    const reader = ui.pipeThrough(new JsonToSseTransformStream()).getReader();
    const writable = () => !res.writableEnded && !res.destroyed;
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (writable()) res.write(value);
        }
      } catch (e) {
        console.error("genie stream failed", e instanceof Error ? e.message : e);
        if (writable()) res.write(`data: ${JSON.stringify({ type: "error", errorText: FRIENDLY_ERROR })}\n\n`);
      } finally {
        if (writable()) res.end();
      }
    })();
    // Read the stream to the end even if the browser has gone, then make sure
    // the turn is saved and the chat unlocked (finalize runs only once; normally
    // onFinish above has already called it with the full UI messages).
    void Promise.resolve(turn.stream.consumeStream({ onError: () => undefined })).finally(() => {
      setTimeout(() => void turn.finalize(), 3000);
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
