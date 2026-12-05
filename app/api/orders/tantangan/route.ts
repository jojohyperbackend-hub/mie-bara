import { handleIssueChallenge, readProofSecret } from "../../../../lib/checkoutProof";
import { errorResponse, resolveRequestId } from "../../../../lib/http";
import { createLogger, describeError } from "../../../../lib/logger";
import { createRedisRateLimiter } from "../../../../lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request);
  const logger = createLogger({ request_id: requestId, route: "GET /api/orders/tantangan" });
  try {
    return await handleIssueChallenge(request, requestId, {
      secret: readProofSecret(),
      rateLimiter: createRedisRateLimiter(logger),
      nowEpochSeconds: () => Math.floor(Date.now() / 1000),
      logger,
    });
  } catch (error) {
    logger.critical("checkout_challenge_route_failed", { reason: describeError(error) });
    return errorResponse(requestId, 500, "internal_error", "Terjadi kesalahan di server.");
  }
}
