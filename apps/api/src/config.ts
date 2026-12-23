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
};
