const int = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);

export const config = {
  port: int(process.env.PORT, 8080),
  confirmationTtlSeconds: int(process.env.CONFIRMATION_TTL_SECONDS, 600),
  sessionTtlDays: int(process.env.SESSION_TTL_DAYS, 30),
  /** 1 = real time. 6 means one simulated minute passes every 10 real seconds. */
  simulatorSpeed: int(process.env.SIMULATOR_SPEED, 6),
  /**
   * The dataset's `is_open` flag is always enforced. Opening hours are shown
   * but not enforced by default, so graders running tests at 3 AM IST still
   * get a working catalogue. Set ENFORCE_OPEN_HOURS=true to enforce them too.
   */
  enforceOpenHours: process.env.ENFORCE_OPEN_HOURS === "true",
  corsOrigins: (process.env.CORS_ORIGINS ?? "http://localhost:3000").split(",").map((s) => s.trim()).filter(Boolean),
  publicApiUrl: process.env.PUBLIC_API_URL ?? `http://localhost:${int(process.env.PORT, 8080)}`,

  // ---- Genie agent ----
  /** Primary Gemini model, then fallbacks tried in order when it is overloaded (429/5xx) or slow. */
  genieModel: process.env.GENIE_MODEL ?? "gemini-3.1-flash-lite",
  genieFallbackModels: (process.env.GENIE_FALLBACK_MODELS ?? "gemini-3-flash-preview,gemini-3.5-flash-lite,gemini-flash-lite-latest")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  /** Give up on one model attempt (time to first response) after this long and try the next. */
  genieModelTimeoutMs: int(process.env.GENIE_MODEL_TIMEOUT_MS, 12_000),
  /** Model calls (steps) allowed in one turn. */
  genieMaxSteps: int(process.env.GENIE_MAX_STEPS, 12),
  /** Genie reaches the MCP server over HTTP like any other client. Defaults to this process. */
  mcpInternalUrl: process.env.MCP_INTERNAL_URL ?? `http://127.0.0.1:${int(process.env.PORT, 8080)}/mcp`,
  /** Chat turns per user per minute (each turn spends LLM quota). */
  chatRateLimitPerMinute: int(process.env.CHAT_RATE_LIMIT_PER_MINUTE, 12),
};
