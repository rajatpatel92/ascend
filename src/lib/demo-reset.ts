import { prisma } from './prisma';
import { invalidateMarketCaches, invalidatePortfolioMutationCaches } from './cache-invalidation';
import { getDemoCredentials, getDemoResetIntervalHours } from './demo-mode';
import { resetDemoDatabaseCore, type ResetDemoResult } from '../../prisma/demo-seed';
import { DEMO_LAST_RESET_KEY, DEMO_NEXT_RESET_KEY, computeNextDemoResetAt } from '../../prisma/demo-seed-data';

export interface DemoResetStatus {
    lastResetAt: string | null;
    nextResetAt: string | null;
    resetIntervalHours: number;
}

type GlobalDemoResetState = typeof globalThis & {
    __ascendDemoResetInFlight?: Promise<ResetDemoResult> | null;
    __ascendDemoResetInFlightFull?: boolean;
    __ascendDemoResetState?: {
        lastResetAt: string | null;
        nextResetAt: string | null;
    };
};

function getGlobalDemoState(): GlobalDemoResetState {
    return globalThis as GlobalDemoResetState;
}

function isFutureIsoTimestamp(value: string | null | undefined, nowMs: number): boolean {
    if (!value) return false;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && parsed > nowMs;
}

/**
 * Runs an atomic, mutex-protected demo database reset and immediately invalidates
 * all in-memory portfolio, snapshot, intraday, and unadjusted replay caches.
 */
export async function resetDemoDatabase(options: { onlyIfEmpty?: boolean } = {}): Promise<ResetDemoResult> {
    const g = getGlobalDemoState();
    const wantsFullReset = !options.onlyIfEmpty;

    if (g.__ascendDemoResetInFlight) {
        const wasFullReset = Boolean(g.__ascendDemoResetInFlightFull);
        const currentResult = await g.__ascendDemoResetInFlight;
        // If a scheduled full reset arrived during a startup onlyIfEmpty check, execute the full reset afterward
        if (wantsFullReset && !wasFullReset) {
            return await resetDemoDatabase({ onlyIfEmpty: false });
        }
        return currentResult;
    }

    const { username, password } = getDemoCredentials();
    const resetIntervalHours = getDemoResetIntervalHours();

    g.__ascendDemoResetInFlightFull = wantsFullReset;
    const promise = (async () => {
        try {
            const result = await resetDemoDatabaseCore(prisma, {
                onlyIfEmpty: options.onlyIfEmpty,
                resetIntervalHours,
                demoUsername: username,
                demoPassword: password,
            });

            g.__ascendDemoResetState = {
                lastResetAt: result.lastResetAt,
                nextResetAt: result.nextResetAt,
            };

            if (result.resetPerformed) {
                invalidatePortfolioMutationCaches();
                invalidateMarketCaches({
                    clearIntraday: true,
                    clearDailyUnadjusted: true,
                });
            }

            return result;
        } finally {
            g.__ascendDemoResetInFlight = null;
            g.__ascendDemoResetInFlightFull = false;
        }
    })();

    g.__ascendDemoResetInFlight = promise;
    return await promise;
}

/**
 * Returns the last and next scheduled reset timestamps for the in-app demo banner.
 */
export async function getDemoResetStatus(): Promise<DemoResetStatus> {
    const resetIntervalHours = getDemoResetIntervalHours();
    const now = new Date();
    const nowMs = now.getTime();
    const g = getGlobalDemoState();

    if (
        g.__ascendDemoResetState?.lastResetAt &&
        isFutureIsoTimestamp(g.__ascendDemoResetState.nextResetAt, nowMs)
    ) {
        return {
            lastResetAt: g.__ascendDemoResetState.lastResetAt,
            nextResetAt: g.__ascendDemoResetState.nextResetAt,
            resetIntervalHours,
        };
    }

    try {
        const rows = await prisma.systemSetting.findMany({
            where: { key: { in: [DEMO_LAST_RESET_KEY, DEMO_NEXT_RESET_KEY] } },
            select: { key: true, value: true },
        });
        const map = new Map(rows.map((r) => [r.key, r.value]));
        const lastResetAt = map.get(DEMO_LAST_RESET_KEY) ?? null;
        const dbNextResetAt = map.get(DEMO_NEXT_RESET_KEY) ?? null;
        const nextResetAt = isFutureIsoTimestamp(dbNextResetAt, nowMs)
            ? dbNextResetAt
            : computeNextDemoResetAt(now, resetIntervalHours).toISOString();

        if (lastResetAt || dbNextResetAt) {
            g.__ascendDemoResetState = {
                lastResetAt,
                nextResetAt: isFutureIsoTimestamp(dbNextResetAt, nowMs) ? dbNextResetAt : null,
            };
        }

        return { lastResetAt, nextResetAt, resetIntervalHours };
    } catch (err) {
        console.warn('[DemoReset] Failed to read reset timestamps:', err);
        return {
            lastResetAt: null,
            nextResetAt: computeNextDemoResetAt(now, resetIntervalHours).toISOString(),
            resetIntervalHours,
        };
    }
}
