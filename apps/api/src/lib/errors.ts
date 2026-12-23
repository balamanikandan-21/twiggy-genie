/** A business-rule failure with a stable machine-readable code. */
export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}
export const notFound = (what: string) => new AppError("NOT_FOUND", `${what} not found`, 404);
