import { errorResponse, resolveRequestId } from "../../../../lib/http";
import { createLogger, describeError } from "../../../../lib/logger";
import { createRedisOrderStatusCacheStore, handleGetMyOrderStatus } from "../../../../lib/orders";
import { createRedisRateLimiter } from "../../../../lib/rateLimit";
import { createSupabaseOrderStatusReader } from "../../../../lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request);
  const logger = createLogger({ request_id: requestId, route: "GET /api/orders/saya" });
  try {
    return await handleGetMyOrderStatus(request, requestId, {
      statusReader: createSupabaseOrderStatusReader(),
      statusCache: createRedisOrderStatusCacheStore(logger),
      rateLimiter: createRedisRateLimiter(logger),
      logger,
    });
  } catch (error) {
    logger.critical("my_order_status_route_failed", { reason: describeError(error) });
    return errorResponse(requestId, 500, "internal_error", "Terjadi kesalahan di server.");
  }
}
