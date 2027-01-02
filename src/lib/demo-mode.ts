export const DEFAULT_DEMO_USERNAME = 'demo';
export const DEFAULT_DEMO_PASSWORD = 'AscendDemo2026!';
export const DEFAULT_DEMO_RESET_INTERVAL_HOURS = 1;
export const DEFAULT_DEMO_WEBSITE_URL = 'https://ascend.air0.net';

export const DEMO_ENTITY_LIMITS = {
    maxActivities: 500,
    maxAccounts: 30,
    maxOwners: 15,
    maxPlatforms: 15,
    maxBenchmarks: 15,
    maxInvestments: 100,
    maxFireProfiles: 10,
    maxRebalancerProfiles: 10,
    maxTaxProxyPairs: 50,
    maxEquityGrants: 25,
    maxFixedIncomeInstruments: 40,
    maxOptionContracts: 40,
    maxApiKeys: 10,
    maxSentinelChannels: 10,
    maxSentinelRules: 20,
    maxImportRowsDemo: 50,
    maxImportSymbolsDemo: 10,
    maxImportRowsProd: 2000,
    maxBatchIdsDemo: 100,
    maxDividendsBatchDemo: 50,
    maxStringLength: 100,
    maxProfileNameLength: 80,
} as const;

export interface DemoPublicConfig {
    enabled: boolean;
    username?: string;
    password?: string;
    resetIntervalHours?: number;
    websiteUrl: string;
}

export interface MemoryRateLimitEntry {
    count: number;
    resetAt: number;
}

export interface MemoryRateLimitResult {
    allowed: boolean;
    retryAfterSec: number;
    remaining: number;
}

const MAX_RATE_LIMIT_ENTRIES = 5000;
const MAX_IP_LENGTH = 64;
const IP_TOKEN_REGEX = /^[0-9a-fA-F:.]+$/;

type GlobalWithDemoRateLimit = typeof globalThis & {
    __ascendDemoRateLimitMap?: Map<string, MemoryRateLimitEntry>;
};

function getRateLimitMap(): Map<string, MemoryRateLimitEntry> {
    const g = globalThis as GlobalWithDemoRateLimit;
    if (!(g.__ascendDemoRateLimitMap instanceof Map)) {
        g.__ascendDemoRateLimitMap = new Map<string, MemoryRateLimitEntry>();
    }
    return g.__ascendDemoRateLimitMap;
}

/**
 * Clears all in-memory demo rate limit entries (for deterministic unit tests).
 */
export function resetMemoryRateLimitForTests(): void {
    getRateLimitMap().clear();
}

/**
 * Runtime check for public demo mode. Never cached at build time so a single Docker
 * image can toggle DEMO_MODE via runtime environment variables.
 */
export function isDemoMode(): boolean {
    return (process.env.DEMO_MODE || '').trim().toLowerCase() === 'true';
}

/**
 * Reads runtime demo login credentials.
 */
export function getDemoCredentials(): { username: string; password: string } {
    const rawUser = (process.env.DEMO_USERNAME || '').trim();
    const rawPass = (process.env.DEMO_PASSWORD || '').trim();
    return {
        username: rawUser || DEFAULT_DEMO_USERNAME,
        password: rawPass || DEFAULT_DEMO_PASSWORD,
    };
}

/**
 * Reads and clamps the demo database reset interval in hours [1, 24]. Defaults to 1 hour.
 */
export function getDemoResetIntervalHours(): number {
    const raw = (process.env.DEMO_RESET_INTERVAL_HOURS || '').trim();
    if (!raw) return DEFAULT_DEMO_RESET_INTERVAL_HOURS;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_DEMO_RESET_INTERVAL_HOURS;
    return Math.min(parsed, 24);
}

/**
 * Returns the public website URL shown in demo banners and login copy.
 * Only permits http/https URLs to prevent javascript: links from misconfiguration.
 */
export function getDemoWebsiteUrl(): string {
    const raw = (process.env.DEMO_WEBSITE_URL || '').trim();
    if (!raw) return DEFAULT_DEMO_WEBSITE_URL;
    try {
        const parsed = new URL(raw);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            return parsed.toString().replace(/\/$/, '');
        }
    } catch {
        // Fallback to default below
    }
    return DEFAULT_DEMO_WEBSITE_URL;
}

/**
 * Returns demo configuration safe to pass from Server Components to Client Components.
 * Credentials are only included when DEMO_MODE is explicitly enabled.
 */
export function getDemoPublicConfig(): DemoPublicConfig {
    const websiteUrl = getDemoWebsiteUrl();
    if (!isDemoMode()) {
        return { enabled: false, websiteUrl };
    }

    const { username, password } = getDemoCredentials();
    return {
        enabled: true,
        username,
        password,
        resetIntervalHours: getDemoResetIntervalHours(),
        websiteUrl,
    };
}

/**
 * Returns a standard 403 response for features disabled in demo mode.
 */
export function demoForbiddenResponse(message?: string): Response {
    return Response.json(
        { error: message || 'This action is disabled in demo mode.' },
        { status: 403 }
    );
}

/**
 * Returns a standard 429 response when a demo entity cap is reached.
 */
export function demoLimitResponse(resource: string, max: number): Response {
    const hours = getDemoResetIntervalHours();
    const hourLabel = hours === 1 ? 'hour' : 'hours';
    return Response.json(
        {
            error: `Demo limit reached (max ${max} ${resource}). The demo database resets automatically every ${hours} ${hourLabel}.`,
        },
        { status: 429 }
    );
}

function sanitizeIpToken(raw: string | null | undefined): string | null {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_IP_LENGTH) return null;
    if (!IP_TOKEN_REGEX.test(trimmed)) return null;
    return trimmed;
}

/**
 * Extracts a bounded, sanitized client IP token for per-IP rate limiting.
 * Honors CF-Connecting-IP when TRUST_CF_HEADERS=true (or behind cloudflared in demo mode),
 * falling back to the rightmost X-Forwarded-For entry, then X-Real-IP.
 */
export function extractTrustedClientIp(request: Request): string {
    const trustCfEnv = (process.env.TRUST_CF_HEADERS || '').trim().toLowerCase();
    const trustCf = trustCfEnv === 'true' || (trustCfEnv !== 'false' && isDemoMode());

    if (trustCf) {
        const cfIp = sanitizeIpToken(request.headers.get('cf-connecting-ip'));
        if (cfIp) return cfIp;
    }

    const xff = request.headers.get('x-forwarded-for');
    if (xff) {
        const parts = xff.split(',');
        for (let i = parts.length - 1; i >= 0; i--) {
            const candidate = sanitizeIpToken(parts[i]);
            if (candidate) return candidate;
        }
    }

    const realIp = sanitizeIpToken(request.headers.get('x-real-ip'));
    if (realIp) return realIp;

    return 'unknown';
}

/**
 * Bounded fixed-window in-memory rate limiter. Evicts expired keys and oldest entries
 * when exceeding MAX_RATE_LIMIT_ENTRIES so spoofed IP floods cannot exhaust heap memory.
 */
export function checkMemoryRateLimit(
    key: string,
    limit: number,
    windowMs: number,
    now: number = Date.now()
): MemoryRateLimitResult {
    const map = getRateLimitMap();
    const safeLimit = Math.max(1, Math.floor(limit));
    const safeWindowMs = Math.max(1000, Math.floor(windowMs));

    const existing = map.get(key);
    if (existing && now < existing.resetAt) {
        if (existing.count >= safeLimit) {
            return {
                allowed: false,
                retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
                remaining: 0,
            };
        }
        existing.count += 1;
        // Refresh insertion order for rough LRU retention of active keys
        map.delete(key);
        map.set(key, existing);
        return {
            allowed: true,
            retryAfterSec: 0,
            remaining: Math.max(0, safeLimit - existing.count),
        };
    }

    if (existing) {
        map.delete(key);
    }

    if (map.size >= MAX_RATE_LIMIT_ENTRIES) {
        for (const [entryKey, entry] of map.entries()) {
            if (now >= entry.resetAt) {
                map.delete(entryKey);
            }
            if (map.size < MAX_RATE_LIMIT_ENTRIES) break;
        }
        while (map.size >= MAX_RATE_LIMIT_ENTRIES) {
            const oldestKey = map.keys().next().value;
            if (oldestKey === undefined) break;
            map.delete(oldestKey);
        }
    }

    map.set(key, {
        count: 1,
        resetAt: now + safeWindowMs,
    });

    return {
        allowed: true,
        retryAfterSec: 0,
        remaining: Math.max(0, safeLimit - 1),
    };
}

/**
 * Enforces an in-memory per-IP rate limit only when DEMO_MODE is active.
 * Returns a 429 Response when exceeded, or null when allowed (or outside demo mode).
 */
export function checkDemoRateLimit(
    request: Request,
    bucket: string,
    limit: number,
    windowMs: number
): Response | null {
    if (!isDemoMode()) return null;

    const ip = extractTrustedClientIp(request);
    const result = checkMemoryRateLimit(`${bucket}:${ip}`, limit, windowMs);
    if (result.allowed) return null;

    return Response.json(
        { error: 'Too many requests in demo mode. Please wait a moment and try again.' },
        {
            status: 429,
            headers: {
                'Retry-After': String(result.retryAfterSec),
            },
        }
    );
}

export const DEMO_MAX_BODY_BYTES = 512 * 1024;

function payloadTooLargeResponse(maxBytes: number): Response {
    const maxKb = Math.max(1, Math.ceil(maxBytes / 1024));
    return Response.json(
        { error: `Request body too large in demo mode (max ${maxKb} KB).` },
        { status: 413 }
    );
}

/**
 * Fast-fails requests whose Content-Length exceeds maxBytes when DEMO_MODE is active.
 * Returns a 413 Response when oversized, or null when allowed (or outside demo mode).
 */
export function checkDemoContentLength(
    request: Request,
    maxBytes: number = DEMO_MAX_BODY_BYTES
): Response | null {
    if (!isDemoMode()) return null;

    const raw = request.headers.get('content-length');
    if (!raw) return null;

    const parts = raw.split(',');
    for (const part of parts) {
        const trimmed = part.trim();
        if (!/^\d+$/.test(trimmed)) continue;
        const parsed = Number(trimmed);
        if (parsed > maxBytes) {
            return payloadTooLargeResponse(maxBytes);
        }
    }
    return null;
}

/**
 * Reads a request body as UTF-8 text while enforcing a strict byte cap in demo mode.
 * Cancels the underlying stream immediately if total bytes exceed maxBytes.
 */
export async function readDemoBoundedText(
    request: Request,
    maxBytes: number = DEMO_MAX_BODY_BYTES
): Promise<{ ok: true; text: string } | { ok: false; response: Response }> {
    if (!isDemoMode()) {
        return { ok: true, text: await request.text() };
    }

    const clError = checkDemoContentLength(request, maxBytes);
    if (clError) return { ok: false, response: clError };

    if (!request.body) {
        const text = await request.text();
        if (new TextEncoder().encode(text).byteLength > maxBytes) {
            return { ok: false, response: payloadTooLargeResponse(maxBytes) };
        }
        return { ok: true, text };
    }

    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;

            totalBytes += value.byteLength;
            if (totalBytes > maxBytes) {
                try {
                    await reader.cancel('Request body exceeds demo size limit');
                } catch {
                    // Ignore cancel errors from already-closed streams
                }
                return { ok: false, response: payloadTooLargeResponse(maxBytes) };
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }

    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
    }

    return { ok: true, text: new TextDecoder().decode(combined) };
}

/**
 * Parses a JSON request body while enforcing a strict byte cap in demo mode.
 * Returns 413 on oversized bodies and 400 on malformed JSON.
 */
export async function readDemoBoundedJson<T = unknown>(
    request: Request,
    maxBytes: number = DEMO_MAX_BODY_BYTES
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
    if (!isDemoMode()) {
        return { ok: true, data: (await request.json()) as T };
    }

    const bounded = await readDemoBoundedText(request, maxBytes);
    if (!bounded.ok) return bounded;

    try {
        return { ok: true, data: JSON.parse(bounded.text) as T };
    } catch {
        return {
            ok: false,
            response: Response.json(
                { error: 'Invalid JSON request body.' },
                { status: 400 }
            ),
        };
    }
}

/**
 * Enforces a maximum length on optional string inputs in demo mode.
 * Checks raw length to prevent whitespace-padding bypasses.
 */
export function validateMaxStringLength(
    value: unknown,
    maxLength: number = DEMO_ENTITY_LIMITS.maxStringLength
): boolean {
    if (value === undefined || value === null) return true;
    if (typeof value !== 'string') return false;
    return value.length <= maxLength;
}

