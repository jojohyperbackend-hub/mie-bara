import type { z } from "zod";
import type { AllowedOriginPolicy } from "./env";

export const MAX_JSON_BODY_BYTES = 10 * 1024;
export const MAX_JSON_NESTING_DEPTH = 6;
export const REQUEST_ID_HEADER = "x-request-id";

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export type FieldErrors = Readonly<Record<string, readonly string[]>>;

export interface ApiErrorPayload {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly fields?: FieldErrors;
  };
  readonly request_id: string;
}

export interface ResponseOptions {
  readonly status: number;
  readonly requestId: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export function jsonResponse(body: unknown, options: ResponseOptions): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Request-Id": options.requestId,
  });
  Object.entries(options.headers ?? {}).forEach(([headerName, headerValue]) => {
    headers.set(headerName, headerValue);
  });
  return new Response(JSON.stringify(body), { status: options.status, headers });
}

export interface ErrorResponseExtras {
  readonly fields?: FieldErrors;
  readonly headers?: Readonly<Record<string, string>>;
}

export function errorResponse(
  requestId: string,
  status: number,
  code: string,
  message: string,
  extras: ErrorResponseExtras = {},
): Response {
  const payload: ApiErrorPayload = {
    error: extras.fields === undefined ? { code, message } : { code, message, fields: extras.fields },
    request_id: requestId,
  };
  return jsonResponse(payload, { status, requestId, headers: extras.headers });
}

export function resolveRequestId(request: Request): string {
  const incomingRequestId = request.headers.get(REQUEST_ID_HEADER);
  if (incomingRequestId !== null && SAFE_REQUEST_ID_PATTERN.test(incomingRequestId)) {
    return incomingRequestId;
  }
  return globalThis.crypto.randomUUID();
}

export function resolveClientIp(request: Request): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  const firstForwardedAddress = forwardedFor?.split(",")[0]?.trim();
  if (firstForwardedAddress !== undefined && firstForwardedAddress !== "") {
    return firstForwardedAddress.slice(0, 64);
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp !== undefined && realIp !== "") {
    return realIp.slice(0, 64);
  }
  return "unknown";
}

export function isRequestOriginAllowed(request: Request, policy: AllowedOriginPolicy): boolean {
  const origin = request.headers.get("origin");
  return origin !== null && origin.length <= 255 && policy.isAllowed(origin);
}

export function measureJsonDepth(value: unknown): number {
  if (value === null || typeof value !== "object") {
    return 0;
  }
  const children: readonly unknown[] = Array.isArray(value) ? value : Object.values(value);
  return 1 + children.reduce<number>((deepest, child) => Math.max(deepest, measureJsonDepth(child)), 0);
}

export type JsonBodyResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly response: Response };

function isJsonContentType(contentTypeHeader: string | null): boolean {
  if (contentTypeHeader === null) {
    return false;
  }
  const mediaType = contentTypeHeader.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

async function readBodyWithLimit(
  request: Request,
  maxBytes: number,
): Promise<{ readonly exceeded: boolean; readonly bytes: Uint8Array }> {
  if (request.body === null) {
    return { exceeded: false, bytes: new Uint8Array(0) };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let receivedBytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    receivedBytes += value.byteLength;
    if (receivedBytes > maxBytes) {
      await reader.cancel();
      return { exceeded: true, bytes: new Uint8Array(0) };
    }
    chunks.push(value);
  }
  const combinedBytes = new Uint8Array(receivedBytes);
  let writeOffset = 0;
  chunks.forEach((chunk) => {
    combinedBytes.set(chunk, writeOffset);
    writeOffset += chunk.byteLength;
  });
  return { exceeded: false, bytes: combinedBytes };
}

export async function readJsonBody(
  request: Request,
  requestId: string,
  maxBytes: number = MAX_JSON_BODY_BYTES,
): Promise<JsonBodyResult> {
  if (!isJsonContentType(request.headers.get("content-type"))) {
    return {
      ok: false,
      response: errorResponse(requestId, 415, "unsupported_media_type", "Content-Type wajib application/json"),
    };
  }
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return {
      ok: false,
      response: errorResponse(requestId, 413, "payload_too_large", "Ukuran body melebihi batas"),
    };
  }
  let bodyRead: { readonly exceeded: boolean; readonly bytes: Uint8Array };
  try {
    bodyRead = await readBodyWithLimit(request, maxBytes);
  } catch {
    return { ok: false, response: errorResponse(requestId, 400, "invalid_body", "Body request gagal dibaca") };
  }
  if (bodyRead.exceeded) {
    return {
      ok: false,
      response: errorResponse(requestId, 413, "payload_too_large", "Ukuran body melebihi batas"),
    };
  }
  let rawText: string;
  try {
    rawText = new TextDecoder("utf-8", { fatal: true }).decode(bodyRead.bytes);
  } catch {
    return { ok: false, response: errorResponse(requestId, 400, "invalid_body", "Body bukan UTF-8 yang valid") };
  }
  if (rawText.trim() === "") {
    return { ok: false, response: errorResponse(requestId, 400, "empty_body", "Body request kosong") };
  }
  let parsedValue: unknown;
  try {
    parsedValue = JSON.parse(rawText);
  } catch {
    return { ok: false, response: errorResponse(requestId, 400, "malformed_json", "Format JSON tidak valid") };
  }
  if (measureJsonDepth(parsedValue) > MAX_JSON_NESTING_DEPTH) {
    return {
      ok: false,
      response: errorResponse(requestId, 400, "payload_too_deep", "Struktur JSON terlalu dalam"),
    };
  }
  return { ok: true, value: parsedValue };
}

export function zodIssuesToFieldErrors(issues: readonly z.core.$ZodIssue[]): FieldErrors {
  return issues.reduce<Record<string, string[]>>((fieldErrors, issue) => {
    const fieldPath = issue.path.length === 0 ? "body" : issue.path.map(String).join(".");
    const existingMessages = fieldErrors[fieldPath] ?? [];
    return { ...fieldErrors, [fieldPath]: [...existingMessages, issue.message] };
  }, {});
}
