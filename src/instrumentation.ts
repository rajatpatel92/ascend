export async function register() {
    console.log(`[Instrumentation] Registering. Runtime: ${process.env.NEXT_RUNTIME}`);

    if (process.env.NEXT_RUNTIME === 'nodejs' || !process.env.NEXT_RUNTIME) {
        const g = globalThis as { __ascendCronInitialized?: boolean };
        if (g.__ascendCronInitialized) {
            return;
        }
        g.__ascendCronInitialized = true;

        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const cron = require('node-cron');
        const { getDemoResetIntervalHours, isDemoMode } = await import('@/lib/demo-mode');

        if (isDemoMode()) {
            const { resetDemoDatabase } = await import('@/lib/demo-reset');
            const intervalHours = getDemoResetIntervalHours();
            const schedule = intervalHours === 1 ? '0 * * * *' : `0 */${intervalHours} * * *`;

            console.log(
                `[Instrumentation] DEMO_MODE=true: external market sync disabled; scheduling DB reset (${schedule}).`
            );

            cron.schedule(
                schedule,
                async () => {
                    console.log('[Cron:DemoReset] Triggering scheduled demo database reset...');
                    try {
                        await resetDemoDatabase({ onlyIfEmpty: false });
                    } catch (e) {
                        console.error('[Cron:DemoReset] Failed scheduled demo reset:', e);
                    }
                },
                { timezone: 'UTC' }
            );

            // Warm reset status & ensure DB is populated if container started against an empty DB
            const demoWarmupTimer = setTimeout(async () => {
                try {
                    await resetDemoDatabase({ onlyIfEmpty: true });
                } catch (e) {
                    console.error('[Startup:Demo] Demo database warm-up failed:', e);
                }
            }, 2000);
            if (typeof demoWarmupTimer.unref === 'function') demoWarmupTimer.unref();
            return;
        }

        const { runIncrementalSync, runFullMarketSync } = await import('@/lib/market-sync');

        console.log('[Instrumentation] Initializing in-process market sync schedules...');

        // 1. Every 2 minutes: fast incremental price/FX sync (respects market hours cadence)
        cron.schedule('*/2 * * * *', async () => {
            try {
                const res = await runIncrementalSync({
                    respectMarketHours: true,
                    reason: 'cron',
                });
                if (res.ran) {
                    console.log(`[Cron:Incremental] Done. ${res.stats.success}/${res.stats.total} updated.`);
                }
            } catch (e) {
                console.error('[Cron] Failed incremental price refresh:', e);
            }
        });

        // 2. Every 6 hours: metadata, dividend, and 20Y chart hydration (skips fresh entries)
        cron.schedule('0 */6 * * *', async () => {
            console.log('[Cron] Triggering scheduled metadata & history sync...');
            try {
                await runFullMarketSync({ force: false });
            } catch (e) {
                console.error('[Cron] Failed metadata/history refresh:', e);
            }
        });

        // 2b. Daily at 05:00: optional free direct IBKR Flex auto-sync (non-demo only)
        cron.schedule('0 5 * * *', async () => {
            try {
                const { prisma } = await import('@/lib/prisma');
                const { syncIbkrFlexConfig } = await import('@/lib/ibkr-flex-sync');
                const { invalidatePortfolioMutationCaches } = await import('@/lib/cache-invalidation');
                const configs = await prisma.ibkrFlexConfig.findMany({
                    where: { autoSyncEnabled: true },
                    select: { id: true },
                });
                for (const cfg of configs) {
                    try {
                        const res = await syncIbkrFlexConfig(cfg.id, {
                            prisma,
                            invalidateCaches: invalidatePortfolioMutationCaches,
                        });
                        console.log(`[Cron:IBKRFlex] Config ${cfg.id}: inserted=${res.insertedCount}, skipped=${res.skippedDuplicates}`);
                    } catch (err) {
                        console.error(`[Cron:IBKRFlex] Sync failed for ${cfg.id}:`, err instanceof Error ? err.message : err);
                    }
                }
            } catch (e) {
                console.error('[Cron:IBKRFlex] Failed daily IBKR Flex sync:', e);
            }
        });

        // 2c. Daily at 08:30: Proactive Portfolio Sentinel alert evaluation (non-demo only)
        cron.schedule('30 8 * * *', async () => {
            try {
                const { prisma } = await import('@/lib/prisma');
                const { runSentinelEvaluation } = await import('@/lib/sentinel-engine');
                const res = await runSentinelEvaluation(prisma, {
                    ruleTypes: [
                        'DRIFT_BREACH',
                        'WASH_CLEARED',
                        'CONTRIBUTION_DEADLINE',
                        'EX_DIVIDEND',
                        'MATURITY',
                        'OPTION_EXPIRY',
                        'RSU_VEST',
                    ],
                });
                console.log(`[Cron:Sentinel] Evaluated=${res.evaluated} dispatched=${res.dispatched} deduped=${res.skippedDuplicates}`);
            } catch (e) {
                console.error('[Cron:Sentinel] Failed daily alert evaluation:', e);
            }
        });

        // 2d. Sundays at 09:00: Weekly Executive Digest (non-demo only)
        cron.schedule('0 9 * * 0', async () => {
            try {
                const { prisma } = await import('@/lib/prisma');
                const { runSentinelEvaluation } = await import('@/lib/sentinel-engine');
                const res = await runSentinelEvaluation(prisma, { ruleTypes: ['WEEKLY_DIGEST'] });
                console.log(`[Cron:SentinelDigest] Dispatched=${res.dispatched} deduped=${res.skippedDuplicates}`);
            } catch (e) {
                console.error('[Cron:SentinelDigest] Failed weekly digest evaluation:', e);
            }
        });

        // 3. Startup fast price warm-up (+5s)
        const startupFastTimer = setTimeout(async () => {
            console.log('[Startup] Running initial fast price sync...');
            try {
                await runIncrementalSync({ force: true, reason: 'startup' });
            } catch (e) {
                console.error('[Startup] Initial fast sync failed:', e);
            }
        }, 5000);
        if (typeof startupFastTimer.unref === 'function') startupFastTimer.unref();

        // 4. Startup stale metadata/history hydration (+25s, decoupled from fast price sync)
        const startupFullTimer = setTimeout(async () => {
            console.log('[Startup] Running initial stale metadata/history hydration...');
            try {
                await runFullMarketSync({ force: false, onlyStaleMetadata: true });
            } catch (e) {
                console.error('[Startup] Initial metadata hydration failed:', e);
            }
        }, 25000);
        if (typeof startupFullTimer.unref === 'function') startupFullTimer.unref();
    }
}
