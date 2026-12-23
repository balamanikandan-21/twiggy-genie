/**
 * The language model behind Genie: Gemini through the AI SDK, with fallback.
 *
 * Free-tier Gemini models are sometimes overloaded (HTTP 503) or slow to
 * answer. Instead of failing the whole chat turn, each model call tries the
 * primary model and then each fallback in order. The fallback happens per
 * model call, never per turn: re-running a whole turn would repeat tool calls
 * such as add_to_cart and double the cart.
 *
 * A model that just failed is skipped for a minute, so later steps do not each
 * wait out its timeout again. Every response is labelled with the model that
 * actually produced it, so usage and cost are attributed correctly.
 */
import { google } from "@ai-sdk/google";
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { APICallError } from "ai";
import { config } from "../config.ts";

// 404 too: Google retires model ids (gemini-2.5-flash closed to new keys in 2026),
// and a retired primary should fall back, not take Genie down.
const RETRYABLE_STATUS = new Set([404, 408, 429, 500, 502, 503, 504]);
const COOLDOWN_MS = 60_000;
/** modelId -> time until which it is skipped after a failure. Shared by all requests. */
const coolingDown = new Map<string, number>();

/** Models not cooling down first (in configured order), then the rest as a last resort. */
function attemptOrder(models: LanguageModelV4[]): LanguageModelV4[] {
  const now = Date.now();
  const ready = models.filter((m) => (coolingDown.get(m.modelId) ?? 0) <= now);
  return [...ready, ...models.filter((m) => !ready.includes(m))];
}

export class ModelTimeoutError extends Error {
  constructor(modelId: string, ms: number) {
    super(`${modelId} did not respond within ${ms} ms`);
    this.name = "ModelTimeoutError";
  }
}

function retryable(e: unknown): boolean {
  if (e instanceof ModelTimeoutError) return true;
  if (APICallError.isInstance(e)) return e.isRetryable || (e.statusCode != null && RETRYABLE_STATUS.has(e.statusCode));
  return false;
}

/**
 * Run `call` against each model until one succeeds. `timeoutMs` bounds the
 * time until the model starts answering (for a stream: until the response
 * headers arrive), not the length of the answer.
 */
async function firstThatAnswers<T>(
  models: LanguageModelV4[],
  options: LanguageModelV4CallOptions,
  timeoutMs: number,
  call: (m: LanguageModelV4, o: LanguageModelV4CallOptions) => PromiseLike<T>,
): Promise<T> {
  let last: unknown;
  for (const m of attemptOrder(models)) {
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort(options.abortSignal?.reason);
    options.abortSignal?.addEventListener("abort", onAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort(new ModelTimeoutError(m.modelId, timeoutMs));
    }, timeoutMs);
    try {
      // On success the caller's abort signal stays linked: a stream keeps
      // flowing after its headers arrive, and the user may still stop it.
      const result = await call(m, { ...options, abortSignal: ctrl.signal });
      coolingDown.delete(m.modelId);
      return label(result, m.modelId);
    } catch (e) {
      options.abortSignal?.removeEventListener("abort", onAbort);
      const err = timedOut ? new ModelTimeoutError(m.modelId, timeoutMs) : e;
      if (options.abortSignal?.aborted || !retryable(err)) throw err;
      coolingDown.set(m.modelId, Date.now() + COOLDOWN_MS);
      console.warn(`genie: ${m.modelId} failed (${err instanceof Error ? err.message.slice(0, 120) : String(err)}), trying next model`);
      last = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw last;
}

/** Tag a result with the model that produced it (the SDK reads it into step.response.modelId). */
function label<T>(result: T, modelId: string): T {
  const r = result as { stream?: ReadableStream<LanguageModelV4StreamPart>; response?: { modelId?: string } };
  if (r.stream) {
    const tagged = r.stream.pipeThrough(
      new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
        start: (c) => c.enqueue({ type: "response-metadata", modelId }),
      }),
    );
    return { ...result, stream: tagged };
  }
  return { ...result, response: { ...r.response, modelId: r.response?.modelId ?? modelId } };
}

export function withFallback(models: LanguageModelV4[], timeoutMs = config.genieModelTimeoutMs): LanguageModelV4 {
  if (!models.length) throw new Error("withFallback needs at least one model");
  const [primary] = models as [LanguageModelV4];
  return {
    specificationVersion: "v4",
    provider: primary.provider,
    modelId: primary.modelId,
    supportedUrls: primary.supportedUrls,
    doGenerate: (o) => firstThatAnswers(models, o, timeoutMs, (m, x) => m.doGenerate(x)),
    doStream: (o) => firstThatAnswers(models, o, timeoutMs, (m, x) => m.doStream(x)),
  };
}

export function hasGeminiKey(): boolean {
  return Boolean(process.env.GOOGLE_GENERATIVE_AI_API_KEY);
}

/** Genie's production model: the configured Gemini model plus fallbacks. */
export function genieModel(): LanguageModelV4 {
  const ids = [config.genieModel, ...config.genieFallbackModels.filter((id) => id !== config.genieModel)];
  return withFallback(ids.map((id) => google(id) as LanguageModelV4));
}
