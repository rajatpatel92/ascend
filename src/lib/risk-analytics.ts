export interface DrawdownPoint {
    date: string;
    portfolioDdPct: number;
    benchmarkDdPct: number;
}

export interface DrawdownMeta {
    maxDrawdownPct: number;
    peakDate: string | null;
    troughDate: string | null;
    recoveryDate: string | null;
    recoveryDays: number | null;
    currentDrawdownPct: number;
}

export interface RiskMetrics {
    riskFreeRatePct: number;
    observations: number;
    annualizedReturnPct: number | null;
    benchmarkAnnualizedReturnPct: number | null;
    volatilityPct: number | null;
    benchmarkVolatilityPct: number | null;
    sharpeRatio: number | null;
    benchmarkSharpeRatio: number | null;
    sortinoRatio: number | null;
    benchmarkSortinoRatio: number | null;
    beta: number | null;
    jensensAlphaPct: number | null;
    calmarRatio: number | null;
    benchmarkCalmarRatio: number | null;
    upCapturePct: number | null;
    downCapturePct: number | null;
    portfolioDrawdown: DrawdownMeta;
    benchmarkDrawdown: DrawdownMeta;
}

export interface RiskAnalyticsResult {
    metrics: RiskMetrics;
    drawdownSeries: DrawdownPoint[];
}

interface AlignedPoint {
    date: string;
    nav: number;
    bench: number;
}

const EPS = 1e-12;

function roundOrNull(val: number | null, digits = 2): number | null {
    if (val === null || !Number.isFinite(val)) return null;
    const factor = 10 ** digits;
    return Math.round(val * factor) / factor;
}

function parseUtcDate(isoDate: string): Date {
    const clean = isoDate.slice(0, 10);
    return new Date(`${clean}T00:00:00.000Z`);
}

function countWeekdaysBetween(startIso: string, endIso: string): number {
    const start = parseUtcDate(startIso);
    const end = parseUtcDate(endIso);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
        return 0;
    }
    let count = 0;
    const cur = new Date(start.getTime());
    cur.setUTCDate(cur.getUTCDate() + 1);
    while (cur <= end) {
        const day = cur.getUTCDay();
        if (day !== 0 && day !== 6) count += 1;
        cur.setUTCDate(cur.getUTCDate() + 1);
    }
    return count;
}

function elapsedCalendarDays(startIso: string, endIso: string): number {
    const start = parseUtcDate(startIso);
    const end = parseUtcDate(endIso);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 0;
    return Math.max(0, (end.getTime() - start.getTime()) / 86_400_000);
}

function mean(values: number[]): number {
    if (values.length === 0) return 0;
    let sum = 0;
    for (const v of values) sum += v;
    return sum / values.length;
}

function sampleVariance(values: number[], avg?: number): number {
    if (values.length < 2) return 0;
    const m = avg ?? mean(values);
    let sq = 0;
    for (const v of values) {
        const d = v - m;
        sq += d * d;
    }
    return sq / (values.length - 1);
}

function sampleCovariance(a: number[], b: number[], meanA: number, meanB: number): number {
    const n = Math.min(a.length, b.length);
    if (n < 2) return 0;
    let sum = 0;
    for (let i = 0; i < n; i += 1) {
        sum += (a[i] - meanA) * (b[i] - meanB);
    }
    return sum / (n - 1);
}

function emptyDrawdownMeta(): DrawdownMeta {
    return {
        maxDrawdownPct: 0,
        peakDate: null,
        troughDate: null,
        recoveryDate: null,
        recoveryDays: null,
        currentDrawdownPct: 0,
    };
}

function computeDrawdownMeta(series: Array<{ date: string; value: number }>): {
    meta: DrawdownMeta;
    ddByDate: number[];
} {
    if (series.length === 0) {
        return { meta: emptyDrawdownMeta(), ddByDate: [] };
    }

    let runningPeak = -Infinity;
    let runningPeakDate: string | null = null;
    let maxDdPct = 0;
    let maxPeakDate: string | null = null;
    let maxTroughDate: string | null = null;
    let maxTroughIdx = -1;
    const ddByDate: number[] = [];

    for (let i = 0; i < series.length; i += 1) {
        const pt = series[i];
        if (!Number.isFinite(pt.value) || pt.value <= 0) {
            ddByDate.push(0);
            continue;
        }
        if (pt.value > runningPeak) {
            runningPeak = pt.value;
            runningPeakDate = pt.date;
        }
        const ddPct = runningPeak > 0 ? ((pt.value - runningPeak) / runningPeak) * 100 : 0;
        const clamped = ddPct > 0 ? 0 : ddPct;
        ddByDate.push(clamped);

        if (clamped < maxDdPct) {
            maxDdPct = clamped;
            maxPeakDate = runningPeakDate;
            maxTroughDate = pt.date;
            maxTroughIdx = i;
        }
    }

    let recoveryDate: string | null = null;
    let recoveryDays: number | null = null;
    if (maxTroughIdx >= 0 && maxDdPct < -1e-6 && maxTroughDate) {
        for (let i = maxTroughIdx + 1; i < ddByDate.length; i += 1) {
            if (ddByDate[i] >= -1e-6) {
                recoveryDate = series[i].date;
                recoveryDays = countWeekdaysBetween(maxTroughDate, recoveryDate);
                break;
            }
        }
    }

    const currentDrawdownPct = ddByDate.length > 0 ? ddByDate[ddByDate.length - 1] : 0;

    return {
        meta: {
            maxDrawdownPct: Math.round(maxDdPct * 100) / 100,
            peakDate: maxDdPct < -1e-6 ? maxPeakDate : null,
            troughDate: maxDdPct < -1e-6 ? maxTroughDate : null,
            recoveryDate,
            recoveryDays,
            currentDrawdownPct: Math.round(currentDrawdownPct * 100) / 100,
        },
        ddByDate,
    };
}

function computeReturnMetrics(
    returns: number[],
    rfDaily: number,
    tradingDaysPerYear: number
): {
    volatilityPct: number | null;
    sharpeRatio: number | null;
    sortinoRatio: number | null;
} {
    if (returns.length < 2) {
        return { volatilityPct: null, sharpeRatio: null, sortinoRatio: null };
    }

    const avgR = mean(returns);
    const varR = sampleVariance(returns, avgR);
    const stdR = Math.sqrt(Math.max(0, varR));
    const volatilityPct = stdR * Math.sqrt(tradingDaysPerYear) * 100;

    const excess = returns.map((r) => r - rfDaily);
    const avgExcess = mean(excess);
    const stdExcess = Math.sqrt(Math.max(0, sampleVariance(excess, avgExcess)));
    const sharpeRatio = stdExcess > EPS ? (avgExcess / stdExcess) * Math.sqrt(tradingDaysPerYear) : null;

    let downsideSqSum = 0;
    for (const e of excess) {
        if (e < 0) downsideSqSum += e * e;
    }
    const downsideDev = Math.sqrt(downsideSqSum / excess.length);
    const sortinoRatio =
        downsideDev > EPS ? (avgExcess / downsideDev) * Math.sqrt(tradingDaysPerYear) : null;

    return {
        volatilityPct: roundOrNull(volatilityPct, 2),
        sharpeRatio: roundOrNull(sharpeRatio, 2),
        sortinoRatio: roundOrNull(sortinoRatio, 2),
    };
}

function computeCaptureRatio(
    rp: number[],
    rb: number[],
    mode: 'up' | 'down'
): number | null {
    let portCompound = 1;
    let benchCompound = 1;
    let count = 0;

    for (let i = 0; i < rb.length; i += 1) {
        const b = rb[i];
        if (mode === 'up' ? b > 1e-9 : b < -1e-9) {
            portCompound *= 1 + rp[i];
            benchCompound *= 1 + b;
            count += 1;
        }
    }

    if (count === 0) return null;
    const benchCum = benchCompound - 1;
    if (Math.abs(benchCum) < EPS) return null;
    const portCum = portCompound - 1;
    return roundOrNull((portCum / benchCum) * 100, 1);
}

/**
 * Computes institutional risk-adjusted ratios and underwater drawdown series
 * from aligned portfolio NAV and normalized benchmark curves.
 *
 * Flat Saturday/Sunday calendar entries emitted by the TWR replay engine are
 * filtered out prior to computing daily return statistics so annualized
 * volatility is never diluted by sqrt(5/7).
 */
export function calculateRiskAnalytics(
    portfolio: Array<{ date: string; nav: number }>,
    benchmark: Array<{ date: string; normalized: number }>,
    riskFreeRatePct = 4.25,
    tradingDaysPerYear = 252
): RiskAnalyticsResult {
    const safeRfPct = Number.isFinite(riskFreeRatePct) ? riskFreeRatePct : 4.25;
    const safeTdy = Number.isFinite(tradingDaysPerYear) && tradingDaysPerYear > 0 ? tradingDaysPerYear : 252;

    const benchByDate = new Map<string, number>();
    for (const pt of benchmark) {
        if (pt?.date && Number.isFinite(pt.normalized) && pt.normalized > 0) {
            benchByDate.set(pt.date.slice(0, 10), pt.normalized);
        }
    }

    let firstBench = 0;
    for (const pt of benchmark) {
        if (Number.isFinite(pt?.normalized) && pt.normalized > 0) {
            firstBench = pt.normalized;
            break;
        }
    }

    const aligned: AlignedPoint[] = [];
    let lastBench = firstBench;
    for (const pt of portfolio) {
        if (!pt?.date || !Number.isFinite(pt.nav) || pt.nav <= 0) continue;
        const d = pt.date.slice(0, 10);
        const match = benchByDate.get(d);
        if (match !== undefined && match > 0) {
            lastBench = match;
        }
        aligned.push({
            date: d,
            nav: pt.nav,
            bench: lastBench > 0 ? lastBench : 100,
        });
    }

    if (aligned.length === 0) {
        return {
            metrics: {
                riskFreeRatePct: Math.round(safeRfPct * 100) / 100,
                observations: 0,
                annualizedReturnPct: null,
                benchmarkAnnualizedReturnPct: null,
                volatilityPct: null,
                benchmarkVolatilityPct: null,
                sharpeRatio: null,
                benchmarkSharpeRatio: null,
                sortinoRatio: null,
                benchmarkSortinoRatio: null,
                beta: null,
                jensensAlphaPct: null,
                calmarRatio: null,
                benchmarkCalmarRatio: null,
                upCapturePct: null,
                downCapturePct: null,
                portfolioDrawdown: emptyDrawdownMeta(),
                benchmarkDrawdown: emptyDrawdownMeta(),
            },
            drawdownSeries: [],
        };
    }

    // Drawdown series stays 1:1 with aligned calendar dates
    const portDd = computeDrawdownMeta(aligned.map((a) => ({ date: a.date, value: a.nav })));
    const benchDd = computeDrawdownMeta(aligned.map((a) => ({ date: a.date, value: a.bench })));
    const drawdownSeries: DrawdownPoint[] = aligned.map((pt, idx) => ({
        date: pt.date,
        portfolioDdPct: Math.round(portDd.ddByDate[idx] * 100) / 100,
        benchmarkDdPct: Math.round(benchDd.ddByDate[idx] * 100) / 100,
    }));

    // Filter flat weekend padding before computing daily return stats
    const tradingPoints: AlignedPoint[] = [aligned[0]];
    for (let i = 1; i < aligned.length; i += 1) {
        const prev = aligned[i - 1];
        const cur = aligned[i];
        const utcDay = parseUtcDate(cur.date).getUTCDay();
        const isWeekend = utcDay === 0 || utcDay === 6;
        const isFlat =
            Math.abs(cur.nav - prev.nav) < EPS && Math.abs(cur.bench - prev.bench) < EPS;
        if (isWeekend && isFlat) continue;
        tradingPoints.push(cur);
    }

    const rp: number[] = [];
    const rb: number[] = [];
    for (let i = 1; i < tradingPoints.length; i += 1) {
        const prev = tradingPoints[i - 1];
        const cur = tradingPoints[i];
        if (prev.nav > 0 && prev.bench > 0) {
            rp.push(cur.nav / prev.nav - 1);
            rb.push(cur.bench / prev.bench - 1);
        }
    }

    const rfDaily = safeRfPct / 100 / safeTdy;
    const portStats = computeReturnMetrics(rp, rfDaily, safeTdy);
    const benchStats = computeReturnMetrics(rb, rfDaily, safeTdy);

    let beta: number | null = null;
    let jensensAlphaPct: number | null = null;
    if (rp.length >= 2 && rb.length >= 2) {
        const meanP = mean(rp);
        const meanB = mean(rb);
        const varB = sampleVariance(rb, meanB);
        if (varB > EPS) {
            const rawBeta = sampleCovariance(rp, rb, meanP, meanB) / varB;
            beta = roundOrNull(rawBeta, 2);
            const rawAlpha = (meanP - rfDaily - rawBeta * (meanB - rfDaily)) * safeTdy * 100;
            jensensAlphaPct = roundOrNull(rawAlpha, 2);
        }
    }

    const elapsedDays = elapsedCalendarDays(aligned[0].date, aligned[aligned.length - 1].date);
    let annualizedReturnPct: number | null = null;
    let benchmarkAnnualizedReturnPct: number | null = null;
    let calmarRatio: number | null = null;
    let benchmarkCalmarRatio: number | null = null;

    if (elapsedDays >= 14) {
        const startNav = aligned[0].nav;
        const endNav = aligned[aligned.length - 1].nav;
        if (startNav > 0 && endNav > 0) {
            const cagrP = Math.pow(endNav / startNav, 365.25 / elapsedDays) - 1;
            annualizedReturnPct = roundOrNull(cagrP * 100, 2);
            const absMaxDdP = Math.abs(portDd.meta.maxDrawdownPct) / 100;
            if (absMaxDdP > EPS) {
                calmarRatio = roundOrNull(cagrP / absMaxDdP, 2);
            }
        }

        const startBench = aligned[0].bench;
        const endBench = aligned[aligned.length - 1].bench;
        if (startBench > 0 && endBench > 0) {
            const cagrB = Math.pow(endBench / startBench, 365.25 / elapsedDays) - 1;
            benchmarkAnnualizedReturnPct = roundOrNull(cagrB * 100, 2);
            const absMaxDdB = Math.abs(benchDd.meta.maxDrawdownPct) / 100;
            if (absMaxDdB > EPS) {
                benchmarkCalmarRatio = roundOrNull(cagrB / absMaxDdB, 2);
            }
        }
    }

    const upCapturePct = computeCaptureRatio(rp, rb, 'up');
    const downCapturePct = computeCaptureRatio(rp, rb, 'down');

    return {
        metrics: {
            riskFreeRatePct: Math.round(safeRfPct * 100) / 100,
            observations: rp.length,
            annualizedReturnPct,
            benchmarkAnnualizedReturnPct,
            volatilityPct: portStats.volatilityPct,
            benchmarkVolatilityPct: benchStats.volatilityPct,
            sharpeRatio: portStats.sharpeRatio,
            benchmarkSharpeRatio: benchStats.sharpeRatio,
            sortinoRatio: portStats.sortinoRatio,
            benchmarkSortinoRatio: benchStats.sortinoRatio,
            beta,
            jensensAlphaPct,
            calmarRatio,
            benchmarkCalmarRatio,
            upCapturePct,
            downCapturePct,
            portfolioDrawdown: portDd.meta,
            benchmarkDrawdown: benchDd.meta,
        },
        drawdownSeries,
    };
}
