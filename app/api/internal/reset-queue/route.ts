import { errorResponse, resolveRequestId } from "../../../../lib/http";
import { createLogger, describeError } from "../../../../lib/logger";
import { createQStashSignatureVerifier } from "../../../../lib/qstash";
import { createRedisQueueResetStateStore, handleResetQueueRequest } from "../../../../lib/queue";
import { createSupabaseQueueDatabase } from "../../../../lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request);
  const logger = createLogger({ request_id: requestId, route: "POST /api/internal/reset-queue" });
  try {
    return await handleResetQueueRequest(request, requestId, {
      verifySignature: createQStashSignatureVerifier(request),
      stateStore: createRedisQueueResetStateStore(logger),
      queueDatabase: createSupabaseQueueDatabase(),
      now: () => new Date(),
      logger,
    });
  } catch (error) {
    logger.critical("queue_reset_route_failed", { reason: describeError(error) });
    return errorResponse(requestId, 500, "internal_error", "Reset antrian gagal diproses");
  }
}
