import { findMissingEnvironmentVariables, getAllowedOriginPolicy } from "./lib/env";
import { createLogger, describeError } from "./lib/logger";

export function register(): void {
  const logger = createLogger({ stage: "startup" });
  const missingVariables = findMissingEnvironmentVariables();
  if (missingVariables.length > 0) {
    logger.critical("environment_configuration_incomplete", { missing: missingVariables.join(",") });
    return;
  }
  try {
    getAllowedOriginPolicy();
    logger.info("environment_configuration_verified");
  } catch (error) {
    logger.critical("environment_configuration_invalid", { reason: describeError(error) });
  }
}
