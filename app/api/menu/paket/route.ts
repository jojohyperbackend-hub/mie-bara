import { errorResponse, resolveRequestId } from "../../../../lib/http";
import { createLogger, describeError } from "../../../../lib/logger";
import { createMenuPriceSource, createRedisMenuCacheStore, handleGetBundleStatus } from "../../../../lib/orders";
import { createRedisRateLimiter } from "../../../../lib/rateLimit";
import { createSupabaseBundleStatusReader, createSupabaseMenuPriceReader, createSupabaseStoreStatusReader } from "../../../../lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request);
  const logger = createLogger({ request_id: requestId, route: "GET /api/menu/paket" });
  try {
    return await handleGetBundleStatus(request, requestId, {
      bundleStatusReader: createSupabaseBundleStatusReader(),
      storeStatusReader: createSupabaseStoreStatusReader(),
      menuPriceSource: createMenuPriceSource(createRedisMenuCacheStore(logger), createSupabaseMenuPriceReader(), logger),
      rateLimiter: createRedisRateLimiter(logger),
      logger,
    });
  } catch (error) {
    logger.critical("bundle_status_route_failed", { reason: describeError(error) });
    return errorResponse(requestId, 500, "internal_error", "Terjadi kesalahan di server.");
  }
}
