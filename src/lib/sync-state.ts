import { getMarketConfig } from './market-hours.ts';

export interface ThrottlerStatusSnapshot {
    isRateLimited: boolean;
    resetTime: string | null;
    queueLength: number;
    activeCount: number;
}

export interface SyncStatsSnapshot {
    total: number;
    success: number;
    failed: number;
    skipped?: number;
}

export interface SyncRunLogSnapshot {
    runType: 'full' | 'incremental';
    startedAt: string;
    finishedAt: string | null;
    status: 'running' | 'completed' | 'failed';
    stats: SyncStatsSnapshot | null;
    error: string | null;
    lines: string[];
    truncated: boolean;
}

export const MAX_SYNC_RUN_LOG_LINES = 5_000;
export const MAX_SYNC_LOG_LINE_LENGTH = 2_000;

export type BackgroundPriceRunner = (symbols: string[]) => Promise<number>;

export interface GlobalSyncState {
    isIncrementalRunning: boolean;
    isFullSyncRunning: boolean;
    lastIncrementalSyncAt: Date | null;
    lastFullSyncAt: Date | null;
    lastSyncError: string | null;
    lastIncrementalStats: SyncStatsSnapshot | null;
    lastFullSyncStats: SyncStatsSnapshot | null;
    lastFullSyncLog: SyncRunLogSnapshot | null;
    incrementalScopeCooldowns: Map<string, { syncedAt: Date; stats: SyncStatsSnapshot }>;
    throttlerStatus: ThrottlerStatusSnapshot;
    pendingBackgroundSymbols: Set<string>;
    backgroundBatchTimer: ReturnType<typeof setTimeout> | null;
    backgroundRunner: BackgroundPriceRunner | null;
    backgroundInFlightPromise: Promise<void> | null;
}

interface GlobalSyncContainer {
    __ascendSyncState?: GlobalSyncState;
}

const BACKGROUND_COALESCE_WINDOW_MS = 50;

export function getSyncState(): GlobalSyncState {
    const g = globalThis as unknown as GlobalSyncContainer;
    if (!g.__ascendSyncState) {
        g.__ascendSyncState = {
            isIncrementalRunning: false,
            isFullSyncRunning: false,
            lastIncrementalSyncAt: null,
            lastFullSyncAt: null,
            lastSyncError: null,
            lastIncrementalStats: null,
            lastFullSyncStats: null,
            lastFullSyncLog: null,
            incrementalScopeCooldowns: new Map(),
            throttlerStatus: {
                isRateLimited: false,
                resetTime: null,
                queueLength: 0,
                activeCount: 0,
            },
            pendingBackgroundSymbols: new Set<string>(),
            backgroundBatchTimer: null,
            backgroundRunner: null,
            backgroundInFlightPromise: null,
        };
    }
    return g.__ascendSyncState;
}

export function isSyncActive(): boolean {
    const state = getSyncState();
    return (
        state.isIncrementalRunning ||
        state.isFullSyncRunning ||
        state.pendingBackgroundSymbols.size > 0 ||
        state.backgroundInFlightPromise !== null
    );
}

export function setThrottlerSnapshot(status: ThrottlerStatusSnapshot): void {
    const state = getSyncState();
    state.throttlerStatus = { ...status };
}

export function getThrottlerSnapshot(): ThrottlerStatusSnapshot {
    return { ...getSyncState().throttlerStatus };
}

export function registerBackgroundPriceRunner(runner: BackgroundPriceRunner): void {
    getSyncState().backgroundRunner = runner;
}

/**
 * Drains queued background symbols in chunked batches through the registered price runner.
 * Overlapping flushes chain onto the active promise so identical requests coalesce cleanly.
 */
export async function flushBackgroundPriceSync(): Promise<void> {
    const state = getSyncState();

    if (state.backgroundBatchTimer) {
        clearTimeout(state.backgroundBatchTimer);
        state.backgroundBatchTimer = null;
    }

    if (state.backgroundInFlightPromise) {
        await state.backgroundInFlightPromise;
        if (state.pendingBackgroundSymbols.size === 0) {
            return;
        }
    }

    const drainLoop = async () => {
        const config = getMarketConfig();
        const batchSize = Math.max(1, config.incrementalBatchSize);
        let anyError = false;

        while (state.pendingBackgroundSymbols.size > 0) {
            const runner = state.backgroundRunner;
            if (!runner) {
                state.pendingBackgroundSymbols.clear();
                return;
            }

            const symbols = Array.from(state.pendingBackgroundSymbols);
            state.pendingBackgroundSymbols.clear();

            for (let i = 0; i < symbols.length; i += batchSize) {
                const chunk = symbols.slice(i, i + batchSize);
                try {
                    await runner(chunk);
                } catch (err) {
                    anyError = true;
                    const msg = err instanceof Error ? err.message : String(err || 'Background sync failed');
                    state.lastSyncError = msg;
                }
            }
        }

        if (!anyError) {
            state.lastSyncError = null;
        }
    };

    const run = drainLoop().finally(() => {
        if (state.backgroundInFlightPromise === run) {
            state.backgroundInFlightPromise = null;
        }
    });

    state.backgroundInFlightPromise = run;
    await run;
}

/**
 * Schedules symbols for coalesced non-blocking background price refresh.
 * Multiple concurrent callers (e.g. mobile + laptop dashboard opens) collapse into a single bulk batch.
 */
export function enqueueBackgroundPriceSync(symbols: string[]): void {
    const state = getSyncState();
    let added = false;

    for (const raw of symbols) {
        const sym = typeof raw === 'string' ? raw.trim() : '';
        if (sym) {
            state.pendingBackgroundSymbols.add(sym);
            added = true;
        }
    }

    if (!added || state.backgroundBatchTimer) return;

    const timer = setTimeout(() => {
        state.backgroundBatchTimer = null;
        void flushBackgroundPriceSync();
    }, BACKGROUND_COALESCE_WINDOW_MS);

    if (typeof timer.unref === 'function') {
        timer.unref();
    }
    state.backgroundBatchTimer = timer;
}

export function beginFullSyncRunLog(
    startedAt: Date = new Date(),
    options: { publishImmediately?: boolean } = {}
): SyncRunLogSnapshot {
    const state = getSyncState();
    const run: SyncRunLogSnapshot = {
        runType: 'full',
        startedAt: startedAt.toISOString(),
        finishedAt: null,
        status: 'running',
        stats: null,
        error: null,
        lines: [],
        truncated: false,
    };
    if (options.publishImmediately !== false) {
        state.lastFullSyncLog = run;
    }
    return run;
}

export function publishFullSyncRunLog(run: SyncRunLogSnapshot): void {
    getSyncState().lastFullSyncLog = run;
}

export function appendFullSyncRunLogLine(run: SyncRunLogSnapshot, message: string, now: Date = new Date()): void {
    if (run.lines.length >= MAX_SYNC_RUN_LOG_LINES) {
        run.truncated = true;
        return;
    }
    let clean = typeof message === 'string' ? message.replace(/[\r\n]+/g, ' ').trim() : String(message);
    if (!clean) return;
    if (clean.length > MAX_SYNC_LOG_LINE_LENGTH) {
        clean = `${clean.slice(0, MAX_SYNC_LOG_LINE_LENGTH)}... [truncated]`;
    }
    run.lines.push(`[${now.toISOString()}] ${clean}`);
}

export function finishFullSyncRunLog(
    run: SyncRunLogSnapshot,
    outcome: {
        status: 'completed' | 'failed';
        stats?: SyncStatsSnapshot | null;
        error?: string | null;
        finishedAt?: Date;
    }
): void {
    run.status = outcome.status;
    run.finishedAt = (outcome.finishedAt ?? new Date()).toISOString();
    if (outcome.stats !== undefined) {
        run.stats = outcome.stats ? { ...outcome.stats } : null;
    }
    if (outcome.error !== undefined) {
        run.error = outcome.error
            ? outcome.error.replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_SYNC_LOG_LINE_LENGTH)
            : null;
    }
}

export function getLastFullSyncLogSnapshot(): SyncRunLogSnapshot | null {
    const log = getSyncState().lastFullSyncLog;
    if (!log) return null;
    return {
        ...log,
        stats: log.stats ? { ...log.stats } : null,
        lines: [...log.lines],
    };
}

export function formatSyncRunLogText(snapshot: SyncRunLogSnapshot): string {
    const statsSummary = snapshot.stats
        ? `total=${snapshot.stats.total}, success=${snapshot.stats.success}, failed=${snapshot.stats.failed}${
              typeof snapshot.stats.skipped === 'number' ? `, skipped=${snapshot.stats.skipped}` : ''
          }`
        : 'n/a';
    const sanitizedError = snapshot.error
        ? snapshot.error.replace(/[\r\n]+/g, ' ').trim()
        : null;
    const headerLines = [
        '=== Ascend Market Data Sync Log ===',
        `Run Type: ${snapshot.runType}`,
        `Status: ${snapshot.status}`,
        `Started At: ${snapshot.startedAt}`,
        `Finished At: ${snapshot.finishedAt ?? '(in progress)'}`,
        `Summary: ${statsSummary}`,
        ...(sanitizedError ? [`Last Error: ${sanitizedError}`] : []),
        `Log Lines: ${snapshot.lines.length}${snapshot.truncated ? ` (truncated at ${MAX_SYNC_RUN_LOG_LINES})` : ''}`,
        '===================================',
        '',
    ];
    return `${headerLines.join('\n')}${snapshot.lines.join('\n')}\n`;
}

export function resetSyncStateForTests(): void {
    const state = getSyncState();
    if (state.backgroundBatchTimer) {
        clearTimeout(state.backgroundBatchTimer);
        state.backgroundBatchTimer = null;
    }
    state.isIncrementalRunning = false;
    state.isFullSyncRunning = false;
    state.lastIncrementalSyncAt = null;
    state.lastFullSyncAt = null;
    state.lastSyncError = null;
    state.lastIncrementalStats = null;
    state.lastFullSyncStats = null;
    state.lastFullSyncLog = null;
    if (state.incrementalScopeCooldowns instanceof Map) {
        state.incrementalScopeCooldowns.clear();
    } else {
        state.incrementalScopeCooldowns = new Map();
    }
    state.pendingBackgroundSymbols.clear();
    state.backgroundInFlightPromise = null;
    state.throttlerStatus = {
        isRateLimited: false,
        resetTime: null,
        queueLength: 0,
        activeCount: 0,
    };
}
