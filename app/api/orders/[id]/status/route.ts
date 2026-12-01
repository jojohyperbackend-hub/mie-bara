import { errorResponse, resolveRequestId } from "../../../../../lib/http";
import { createLogger, describeError } from "../../../../../lib/logger";
import { createRedisOrderStatusCacheStore, handleGetOrderStatus } from "../../../../../lib/orders";
import { createRedisRateLimiter } from "../../../../../lib/rateLimit";
import { createSupabaseOrderStatusReader } from "../../../../../lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface OrderStatusRouteContext {
  readonly params: Promise<{ readonly id: string }>;
}

export async function GET(request: Request, context: OrderStatusRouteContext): Promise<Response> {
  const requestId = resolveRequestId(request);
  const logger = createLogger({ request_id: requestId, route: "GET /api/orders/:id/status" });
  try {
    const { id } = await context.params;
    return await handleGetOrderStatus(request, requestId, id, {
      statusReader: createSupabaseOrderStatusReader(),
      statusCache: createRedisOrderStatusCacheStore(logger),
      rateLimiter: createRedisRateLimiter(logger),
      logger,
    });
  } catch (error) {
    logger.critical("order_status_route_failed", { reason: describeError(error) });
    return errorResponse(requestId, 500, "internal_error", "Terjadi kesalahan di server.");
  }
}
