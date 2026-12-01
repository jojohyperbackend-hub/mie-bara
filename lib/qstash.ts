import { Receiver } from "@upstash/qstash";
import { getAllowedOriginPolicy, readRequiredEnv } from "./env";

export const QSTASH_CLOCK_TOLERANCE_SECONDS = 5;
export const RESET_QUEUE_PATH = "/api/internal/reset-queue";

let cachedReceiver: Receiver | null = null;

export function getQStashReceiver(): Receiver {
  if (cachedReceiver === null) {
    cachedReceiver = new Receiver({
      currentSigningKey: readRequiredEnv("QSTASH_CURRENT_SIGNING_KEY"),
      nextSigningKey: readRequiredEnv("QSTASH_NEXT_SIGNING_KEY"),
      devMode: false,
    });
  }
  return cachedReceiver;
}

const HOST_HEADER_PATTERN = /^[a-z0-9.-]+(:[0-9]{1,5})?$/i;

export function resolvePublishedTargetUrl(request: Request): string {
  const canonicalOrigin = getAllowedOriginPolicy().canonicalOrigin;
  if (canonicalOrigin !== null) {
    return `${canonicalOrigin}${RESET_QUEUE_PATH}`;
  }
  const forwardedHost = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
  if (!HOST_HEADER_PATTERN.test(forwardedHost)) {
    throw new Error("host request tidak valid untuk verifikasi QStash");
  }
  return `https://${forwardedHost.toLowerCase()}${RESET_QUEUE_PATH}`;
}

export function createQStashSignatureVerifier(request: Request): (signature: string, rawBody: string) => Promise<boolean> {
  return async (signature, rawBody) => {
    const targetUrl = resolvePublishedTargetUrl(request);
    return getQStashReceiver().verify({
      signature,
      body: rawBody,
      url: targetUrl,
      clockTolerance: QSTASH_CLOCK_TOLERANCE_SECONDS,
    });
  };
}
