import { headers } from "next/headers";

const DEFAULT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_MAX_IP_ATTEMPTS = 15;
const DEFAULT_MAX_EMAIL_ATTEMPTS = 12;
const MAX_TRACKED_KEYS = 5000;

interface LoginRateLimiterState {
  pairFailures: Map<string, number[]>;
  ipFailures: Map<string, number[]>;
  emailFailures: Map<string, number[]>;
}

const globalForRateLimit = globalThis as typeof globalThis & {
  __coreCapitalLoginRateLimiter?: LoginRateLimiterState;
};

const state: LoginRateLimiterState =
  globalForRateLimit.__coreCapitalLoginRateLimiter ??
  (globalForRateLimit.__coreCapitalLoginRateLimiter = {
    pairFailures: new Map<string, number[]>(),
    ipFailures: new Map<string, number[]>(),
    emailFailures: new Map<string, number[]>(),
  });

let testClientIpOverride: string | undefined = undefined;

function parsePositiveInt(raw: string | undefined, fallback: number, min: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return parsed;
}

function getRateLimitConfig() {
  return {
    windowMs: parsePositiveInt(process.env.LOGIN_RATE_LIMIT_WINDOW_MS, DEFAULT_WINDOW_MS, 1000),
    maxAttempts: parsePositiveInt(
      process.env.LOGIN_RATE_LIMIT_MAX_ATTEMPTS,
      DEFAULT_MAX_ATTEMPTS,
      1
    ),
    maxIpAttempts: parsePositiveInt(
      process.env.LOGIN_RATE_LIMIT_MAX_IP_ATTEMPTS,
      DEFAULT_MAX_IP_ATTEMPTS,
      1
    ),
    maxEmailAttempts: parsePositiveInt(
      process.env.LOGIN_RATE_LIMIT_MAX_PER_EMAIL,
      DEFAULT_MAX_EMAIL_ATTEMPTS,
      1
    ),
  };
}

function pruneKeyList(map: Map<string, number[]>, key: string, cutoffMs: number): number[] {
  const existing = map.get(key);
  if (!existing || existing.length === 0) return [];
  const kept = existing.filter((ts) => ts > cutoffMs);
  if (kept.length === 0) {
    map.delete(key);
    return [];
  }
  if (kept.length !== existing.length) {
    map.set(key, kept);
  }
  return kept;
}

function enforceMapCapacity(map: Map<string, number[]>, cutoffMs: number): void {
  if (map.size <= MAX_TRACKED_KEYS) return;
  for (const [key, timestamps] of map.entries()) {
    const kept = timestamps.filter((ts) => ts > cutoffMs);
    if (kept.length === 0) {
      map.delete(key);
    } else if (kept.length !== timestamps.length) {
      map.set(key, kept);
    }
  }
  if (map.size <= MAX_TRACKED_KEYS) return;
  const toEvict = map.size - MAX_TRACKED_KEYS;
  let removed = 0;
  for (const key of map.keys()) {
    map.delete(key);
    removed += 1;
    if (removed >= toEvict) break;
  }
}

function normalizeEmailAndIp(email: string, ip?: string): {
  normalizedEmail: string;
  normalizedIp: string;
  pairKey: string;
} {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedIp = (ip || "local").trim().slice(0, 64) || "local";
  return {
    normalizedEmail,
    normalizedIp,
    pairKey: `${normalizedIp}|${normalizedEmail}`,
  };
}

export function setTestClientIpForRateLimit(ip: string | undefined): void {
  testClientIpOverride = ip;
}

export async function resolveRequestClientIp(): Promise<string> {
  if (process.env.NODE_ENV === "test" && testClientIpOverride !== undefined) {
    return testClientIpOverride.trim().slice(0, 64) || "local";
  }

  try {
    const hdrs = await headers();
    const raw =
      hdrs.get("cf-connecting-ip") ||
      hdrs.get("x-real-ip") ||
      hdrs.get("x-forwarded-for")?.split(",")[0] ||
      "";
    const cleaned = raw.trim().slice(0, 64);
    return cleaned || "local";
  } catch {
    return "local";
  }
}

export function checkLoginRateLimit(params: {
  email: string;
  ip?: string;
  nowMs?: number;
}): { allowed: true } | { allowed: false; retryAfterSeconds: number; reason: "account" | "ip" } {
  const { windowMs, maxAttempts, maxIpAttempts, maxEmailAttempts } = getRateLimitConfig();
  const nowMs = params.nowMs ?? Date.now();
  const cutoffMs = nowMs - windowMs;
  const { normalizedEmail, normalizedIp, pairKey } = normalizeEmailAndIp(params.email, params.ip);

  const pairList = pruneKeyList(state.pairFailures, pairKey, cutoffMs);
  if (pairList.length >= maxAttempts) {
    const retryAfterSeconds = Math.max(1, Math.ceil((pairList[0] + windowMs - nowMs) / 1000));
    return { allowed: false, retryAfterSeconds, reason: "account" };
  }

  const emailList = pruneKeyList(state.emailFailures, normalizedEmail, cutoffMs);
  if (emailList.length >= maxEmailAttempts) {
    const retryAfterSeconds = Math.max(1, Math.ceil((emailList[0] + windowMs - nowMs) / 1000));
    return { allowed: false, retryAfterSeconds, reason: "account" };
  }

  const ipList = pruneKeyList(state.ipFailures, normalizedIp, cutoffMs);
  if (ipList.length >= maxIpAttempts) {
    const retryAfterSeconds = Math.max(1, Math.ceil((ipList[0] + windowMs - nowMs) / 1000));
    return { allowed: false, retryAfterSeconds, reason: "ip" };
  }

  return { allowed: true };
}

export function recordFailedLoginAttempt(params: {
  email: string;
  ip?: string;
  nowMs?: number;
}): void {
  const { windowMs } = getRateLimitConfig();
  const nowMs = params.nowMs ?? Date.now();
  const cutoffMs = nowMs - windowMs;
  const { normalizedEmail, normalizedIp, pairKey } = normalizeEmailAndIp(params.email, params.ip);

  const pairList = pruneKeyList(state.pairFailures, pairKey, cutoffMs);
  pairList.push(nowMs);
  state.pairFailures.set(pairKey, pairList);
  enforceMapCapacity(state.pairFailures, cutoffMs);

  const emailList = pruneKeyList(state.emailFailures, normalizedEmail, cutoffMs);
  emailList.push(nowMs);
  state.emailFailures.set(normalizedEmail, emailList);
  enforceMapCapacity(state.emailFailures, cutoffMs);

  const ipList = pruneKeyList(state.ipFailures, normalizedIp, cutoffMs);
  ipList.push(nowMs);
  state.ipFailures.set(normalizedIp, ipList);
  enforceMapCapacity(state.ipFailures, cutoffMs);
}

export function clearLoginRateLimitOnSuccess(params: {
  email: string;
  ip?: string;
}): void {
  const { normalizedEmail, pairKey } = normalizeEmailAndIp(params.email, params.ip);
  state.pairFailures.delete(pairKey);
  state.emailFailures.delete(normalizedEmail);
}

export function resetLoginRateLimiterForTest(): void {
  state.pairFailures.clear();
  state.ipFailures.clear();
  state.emailFailures.clear();
  testClientIpOverride = undefined;
}
