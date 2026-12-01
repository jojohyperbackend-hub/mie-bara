export const REQUIRED_ENVIRONMENT_VARIABLES = [
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "QSTASH_CURRENT_SIGNING_KEY",
  "QSTASH_NEXT_SIGNING_KEY",
  "ALLOWED_ORIGIN",
] as const;

export type RequiredEnvironmentVariable = (typeof REQUIRED_ENVIRONMENT_VARIABLES)[number];

export class MissingEnvironmentVariableError extends Error {
  readonly variableName: string;

  constructor(variableName: string) {
    super(`Environment variable ${variableName} wajib diset`);
    this.name = "MissingEnvironmentVariableError";
    this.variableName = variableName;
  }
}

export class InvalidAllowedOriginError extends Error {
  readonly rejectedEntry: string;

  constructor(rejectedEntry: string) {
    super(`ALLOWED_ORIGIN berisi entri tidak valid: ${rejectedEntry}`);
    this.name = "InvalidAllowedOriginError";
    this.rejectedEntry = rejectedEntry;
  }
}

export function readRequiredEnv(variableName: RequiredEnvironmentVariable): string {
  const rawValue = process.env[variableName];
  if (rawValue === undefined || rawValue.trim() === "") {
    throw new MissingEnvironmentVariableError(variableName);
  }
  return rawValue.trim();
}

export function findMissingEnvironmentVariables(): readonly RequiredEnvironmentVariable[] {
  return REQUIRED_ENVIRONMENT_VARIABLES.filter((variableName) => {
    const rawValue = process.env[variableName];
    return rawValue === undefined || rawValue.trim() === "";
  });
}

export interface AllowedOriginPolicy {
  readonly isAllowed: (origin: string) => boolean;
  readonly canonicalOrigin: string | null;
}

const EXACT_ORIGIN_PATTERN = /^https?:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/;
const WILDCARD_ORIGIN_PATTERN = /^https:\/\/([a-z0-9-]*\*[a-z0-9-]*\.)+?[a-z0-9.-]*[a-z0-9]$/;
const LOCAL_HTTP_HOSTS = new Set(["localhost", "127.0.0.1"]);
const MINIMUM_LITERAL_CHARACTERS_IN_WILDCARD_LABEL = 3;

function escapeForRegExp(value: string): string {
  return value.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

function compileOriginEntry(entry: string): RegExp {
  if (entry === "*" || entry.includes("**")) {
    throw new InvalidAllowedOriginError(entry);
  }
  if (entry.includes("*")) {
    if (!WILDCARD_ORIGIN_PATTERN.test(entry)) {
      throw new InvalidAllowedOriginError(entry);
    }
    const hostLabels = entry.slice("https://".length).split(".");
    const registrableSuffix = hostLabels.slice(-2).join(".");
    const wildcardLabels = hostLabels.filter((label) => label.includes("*"));
    const everyWildcardLabelIsScoped = wildcardLabels.every(
      (label) => label.replace(/\*/g, "").length >= MINIMUM_LITERAL_CHARACTERS_IN_WILDCARD_LABEL,
    );
    if (registrableSuffix.includes("*") || wildcardLabels.length !== 1 || !everyWildcardLabelIsScoped) {
      throw new InvalidAllowedOriginError(entry);
    }
    const patternSource = escapeForRegExp(entry).replace(/\*/g, "[a-z0-9-]+");
    return new RegExp(`^${patternSource}$`);
  }
  if (!EXACT_ORIGIN_PATTERN.test(entry)) {
    throw new InvalidAllowedOriginError(entry);
  }
  const parsedOrigin = new URL(entry);
  if (parsedOrigin.protocol === "http:" && !LOCAL_HTTP_HOSTS.has(parsedOrigin.hostname)) {
    throw new InvalidAllowedOriginError(entry);
  }
  return new RegExp(`^${escapeForRegExp(entry)}$`);
}

export function parseAllowedOriginPolicy(rawAllowedOrigin: string): AllowedOriginPolicy {
  const entries = rawAllowedOrigin
    .split(",")
    .map((entry) => entry.trim().toLowerCase().replace(/\/+$/, ""))
    .filter((entry) => entry.length > 0);
  if (entries.length === 0) {
    throw new InvalidAllowedOriginError(rawAllowedOrigin);
  }
  const compiledPatterns = entries.map(compileOriginEntry);
  const canonicalOrigin = entries.find((entry) => !entry.includes("*")) ?? null;
  return {
    isAllowed: (origin: string) => {
      const normalizedOrigin = origin.trim().toLowerCase();
      return compiledPatterns.some((pattern) => pattern.test(normalizedOrigin));
    },
    canonicalOrigin,
  };
}

let cachedAllowedOriginPolicy: AllowedOriginPolicy | null = null;

export function getAllowedOriginPolicy(): AllowedOriginPolicy {
  if (cachedAllowedOriginPolicy === null) {
    cachedAllowedOriginPolicy = parseAllowedOriginPolicy(readRequiredEnv("ALLOWED_ORIGIN"));
  }
  return cachedAllowedOriginPolicy;
}
