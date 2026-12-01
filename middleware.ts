import { NextResponse, type NextRequest } from "next/server";
import { getAllowedOriginPolicy, type AllowedOriginPolicy } from "./lib/env";

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|favicon.svg|qr-dana.png).*)"],
};

const REQUEST_ID_HEADER = "x-request-id";
const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const CORS_ALLOWED_METHODS = "GET, POST, OPTIONS";
const CORS_ALLOWED_HEADERS = "Content-Type, Idempotency-Key";
const CORS_EXPOSED_HEADERS =
  "X-Request-Id, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Retry-After, Idempotent-Replayed";
const CORS_MAX_AGE_SECONDS = "600";

function resolveRequestId(request: NextRequest): string {
  const incomingRequestId = request.headers.get(REQUEST_ID_HEADER);
  return incomingRequestId !== null && SAFE_REQUEST_ID_PATTERN.test(incomingRequestId)
    ? incomingRequestId
    : crypto.randomUUID();
}

function buildContentSecurityPolicy(nonce: string, isSecureRequest: boolean): string {
  const isDevelopment = process.env.NODE_ENV === "development";
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDevelopment ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${isDevelopment ? " ws: wss:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "manifest-src 'self'",
    "worker-src 'self' blob:",
  ];
  return isSecureRequest ? [...directives, "upgrade-insecure-requests"].join("; ") : directives.join("; ");
}

function jsonError(status: number, code: string, message: string, requestId: string): NextResponse {
  return NextResponse.json(
    { error: { code, message }, request_id: requestId },
    { status, headers: { "X-Request-Id": requestId, "Cache-Control": "no-store", Vary: "Origin" } },
  );
}

function applyCorsHeaders(response: NextResponse, origin: string): void {
  response.headers.set("Access-Control-Allow-Origin", origin);
  response.headers.set("Access-Control-Allow-Methods", CORS_ALLOWED_METHODS);
  response.headers.set("Access-Control-Allow-Headers", CORS_ALLOWED_HEADERS);
  response.headers.set("Access-Control-Expose-Headers", CORS_EXPOSED_HEADERS);
  response.headers.set("Access-Control-Max-Age", CORS_MAX_AGE_SECONDS);
  response.headers.append("Vary", "Origin");
}

function handleInternalApiRequest(request: NextRequest, requestId: string): NextResponse {
  const forwardedHeaders = new Headers(request.headers);
  forwardedHeaders.set(REQUEST_ID_HEADER, requestId);
  const response = NextResponse.next({ request: { headers: forwardedHeaders } });
  response.headers.set("X-Request-Id", requestId);
  return response;
}

function handlePublicApiRequest(request: NextRequest, requestId: string, policy: AllowedOriginPolicy): NextResponse {
  const origin = request.headers.get("origin");
  const originAllowed = origin !== null && policy.isAllowed(origin);

  if (origin !== null && !originAllowed) {
    return jsonError(403, "forbidden_origin", "Origin tidak diizinkan", requestId);
  }

  if (request.method === "OPTIONS") {
    if (!originAllowed || origin === null) {
      return jsonError(403, "forbidden_origin", "Origin tidak diizinkan", requestId);
    }
    const preflightResponse = new NextResponse(null, { status: 204, headers: { "X-Request-Id": requestId } });
    applyCorsHeaders(preflightResponse, origin);
    return preflightResponse;
  }

  const forwardedHeaders = new Headers(request.headers);
  forwardedHeaders.set(REQUEST_ID_HEADER, requestId);
  const response = NextResponse.next({ request: { headers: forwardedHeaders } });
  response.headers.set("X-Request-Id", requestId);
  if (originAllowed && origin !== null) {
    applyCorsHeaders(response, origin);
  } else {
    response.headers.append("Vary", "Origin");
  }
  return response;
}

function handlePageRequest(request: NextRequest, requestId: string): NextResponse {
  const nonce = btoa(crypto.randomUUID());
  const forwardedProtocol = request.headers.get("x-forwarded-proto");
  const isSecureRequest = request.nextUrl.protocol === "https:" || forwardedProtocol === "https";
  const contentSecurityPolicy = buildContentSecurityPolicy(nonce, isSecureRequest);
  const forwardedHeaders = new Headers(request.headers);
  forwardedHeaders.set("x-nonce", nonce);
  forwardedHeaders.set("Content-Security-Policy", contentSecurityPolicy);
  forwardedHeaders.set(REQUEST_ID_HEADER, requestId);
  const response = NextResponse.next({ request: { headers: forwardedHeaders } });
  response.headers.set("Content-Security-Policy", contentSecurityPolicy);
  response.headers.set("X-Request-Id", requestId);
  return response;
}

export function middleware(request: NextRequest): NextResponse {
  const requestId = resolveRequestId(request);
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/api/internal/")) {
    return handleInternalApiRequest(request, requestId);
  }

  if (pathname.startsWith("/api/")) {
    let policy: AllowedOriginPolicy;
    try {
      policy = getAllowedOriginPolicy();
    } catch {
      return jsonError(500, "configuration_error", "Konfigurasi origin server tidak valid", requestId);
    }
    return handlePublicApiRequest(request, requestId, policy);
  }

  return handlePageRequest(request, requestId);
}
