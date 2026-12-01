import { findMissingEnvironmentVariables } from "../../../lib/env";
import { jsonResponse, resolveRequestId } from "../../../lib/http";
import { createLogger } from "../../../lib/logger";
import { pingRedis } from "../../../lib/redis";
import { pingSupabase } from "../../../lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request);
  const logger = createLogger({ request_id: requestId, route: "GET /api/health" });
  const missingVariables = findMissingEnvironmentVariables();
  const [databaseHealthy, redisHealthy] = await Promise.all([pingSupabase(), pingRedis(logger)]);
  const overallStatus = !databaseHealthy ? "down" : !redisHealthy || missingVariables.length > 0 ? "degraded" : "ok";
  if (overallStatus !== "ok") {
    logger.warning("health_check_not_ok", {
      status: overallStatus,
      database: databaseHealthy,
      redis: redisHealthy,
      missing_config_count: missingVariables.length,
    });
  }
  return jsonResponse(
    {
      status: overallStatus,
      checks: {
        database: databaseHealthy ? "ok" : "down",
        redis: redisHealthy ? "ok" : "degraded",
        configuration: missingVariables.length === 0 ? "ok" : "incomplete",
      },
      version: process.env.VERCEL_GIT_COMMIT_SHA ?? "local",
      checked_at: new Date().toISOString(),
    },
    { status: databaseHealthy ? 200 : 503, requestId },
  );
}
