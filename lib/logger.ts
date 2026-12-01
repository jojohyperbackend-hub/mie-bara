export type LogLevel = "info" | "warning" | "error" | "critical";

export type LogCategory = "operational" | "security" | "business" | "incident";

export type LogFieldValue = string | number | boolean | null | undefined;

export type LogFields = Readonly<Record<string, LogFieldValue>>;

export interface Logger {
  readonly info: (event: string, fields?: LogFields) => void;
  readonly warning: (event: string, fields?: LogFields) => void;
  readonly error: (event: string, fields?: LogFields) => void;
  readonly critical: (event: string, fields?: LogFields) => void;
  readonly security: (event: string, fields?: LogFields) => void;
  readonly business: (event: string, fields?: LogFields) => void;
  readonly incident: (event: string, fields?: LogFields) => void;
}

const APPLICATION_NAME = "quickorder-client";
const SENSITIVE_FIELD_PATTERN = /password|pin|token|secret|authorization|cookie|signature|key/i;
const MAX_FIELD_STRING_LENGTH = 300;

function resolveApplicationVersion(): string {
  return process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.npm_package_version ?? "local";
}

function sanitizeFieldValue(value: LogFieldValue): LogFieldValue {
  if (typeof value === "string" && value.length > MAX_FIELD_STRING_LENGTH) {
    return `${value.slice(0, MAX_FIELD_STRING_LENGTH)}…`;
  }
  return value;
}

function sanitizeFields(fields: LogFields): Record<string, LogFieldValue> {
  const sanitizedEntries = Object.entries(fields)
    .filter(([fieldName]) => !SENSITIVE_FIELD_PATTERN.test(fieldName))
    .map(([fieldName, value]) => [fieldName, sanitizeFieldValue(value)] as const);
  return Object.fromEntries(sanitizedEntries);
}

function writeLogEntry(
  level: LogLevel,
  category: LogCategory,
  event: string,
  boundFields: LogFields,
  fields: LogFields,
): void {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    category,
    event,
    app: APPLICATION_NAME,
    version: resolveApplicationVersion(),
    ...sanitizeFields(boundFields),
    ...sanitizeFields(fields),
  };
  const serializedEntry = JSON.stringify(entry);
  if (level === "error" || level === "critical") {
    console.error(serializedEntry);
    return;
  }
  if (level === "warning") {
    console.warn(serializedEntry);
    return;
  }
  console.log(serializedEntry);
}

export function createLogger(boundFields: LogFields = {}): Logger {
  return {
    info: (event, fields = {}) => writeLogEntry("info", "operational", event, boundFields, fields),
    warning: (event, fields = {}) => writeLogEntry("warning", "operational", event, boundFields, fields),
    error: (event, fields = {}) => writeLogEntry("error", "operational", event, boundFields, fields),
    critical: (event, fields = {}) => writeLogEntry("critical", "operational", event, boundFields, fields),
    security: (event, fields = {}) => writeLogEntry("warning", "security", event, boundFields, fields),
    business: (event, fields = {}) => writeLogEntry("info", "business", event, boundFields, fields),
    incident: (event, fields = {}) => writeLogEntry("critical", "incident", event, boundFields, fields),
  };
}

export function describeError(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  return "unknown_error";
}
