/**
 * The language model behind Genie: Gemini through the AI SDK, with fallback.
 *
 * Free-tier Gemini models are sometimes overloaded (HTTP 503) or slow to
 * answer. Instead of failing the whole chat turn, each model call tries the
 * primary model and then each fallback in order. The fallback happens per
 * model call, never per turn: re-running a whole turn would repeat tool calls
 * such as add_to_cart and double the cart.
 */
import { google } from "@ai-sdk/google";
import type { LanguageModelV4, LanguageModelV4CallOptions } from "@ai-sdk/provider";
import { APICallError } from "ai";
import { config } from "../config.ts";

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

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
  for (const m of models) {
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
      return await call(m, { ...options, abortSignal: ctrl.signal });
    } catch (e) {
      options.abortSignal?.removeEventListener("abort", onAbort);
      const err = timedOut ? new ModelTimeoutError(m.modelId, timeoutMs) : e;
      if (options.abortSignal?.aborted || !retryable(err)) throw err;
      console.warn(`genie: ${m.modelId} failed (${err instanceof Error ? err.message.slice(0, 120) : String(err)}), trying next model`);
      last = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw last;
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
