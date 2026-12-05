import { createCheckoutProofVerifier, createRedisProofNonceStore, readProofSecret } from "../../../lib/checkoutProof";
import { cryptoRandomIntBelow } from "../../../lib/discount";
import { getAllowedOriginPolicy } from "../../../lib/env";
import { errorResponse, resolveRequestId } from "../../../lib/http";
import { createRedisIdempotencyStore } from "../../../lib/idempotency";
import { createLogger, describeError } from "../../../lib/logger";
import { createMenuPriceSource, createRedisMenuCacheStore, handleCreateOrder } from "../../../lib/orders";
import { createRedisRateLimiter } from "../../../lib/rateLimit";
import { waitMilliseconds } from "../../../lib/redis";
import { createSupabaseOrderStatusReader, createSupabaseQueueDatabase, createSupabaseMenuPriceReader, createSupabaseStoreStatusReader } from "../../../lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request);
  const logger = createLogger({ request_id: requestId, route: "POST /api/orders" });
  try {
    return await handleCreateOrder(request, requestId, {
      allowedOriginPolicy: getAllowedOriginPolicy(),
      rateLimiter: createRedisRateLimiter(logger),
      idempotencyStore: createRedisIdempotencyStore(logger),
      checkoutProof: createCheckoutProofVerifier({
        secret: readProofSecret(),
        nonceStore: createRedisProofNonceStore(logger),
        nowEpochSeconds: () => Math.floor(Date.now() / 1000),
        logger,
      }),
      menuPriceSource: createMenuPriceSource(createRedisMenuCacheStore(logger), createSupabaseMenuPriceReader(), logger),
      queueDatabase: createSupabaseQueueDatabase(),
      statusReader: createSupabaseOrderStatusReader(),
      storeStatusReader: createSupabaseStoreStatusReader(),
      randomIntBelow: cryptoRandomIntBelow,
      logger,
      sleep: waitMilliseconds,
      nowEpochMs: Date.now,
    });
  } catch (error) {
    logger.critical("checkout_route_failed", { reason: describeError(error) });
    return errorResponse(requestId, 500, "internal_error", "Terjadi kesalahan di server. Pesanan tidak dibuat.");
  }
}
