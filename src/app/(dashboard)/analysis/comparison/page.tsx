'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import {
    ResponsiveContainer,
    AreaChart,
    Area,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ReferenceLine
} from 'recharts';
import { ClientCache } from '@/lib/client-cache';
import { parseLocalDate } from '@/lib/date-utils';
import ReportFilters, { FilterOptions } from '@/components/ReportFilters';
import Skeleton from '@/components/Skeleton';
import { FadeInContent, SlidingIndicator } from '@/components/MotionPrimitives';
import usePersistentState from '@/hooks/usePersistentState';
import { useLiveSync } from '@/hooks/useLiveSync';
import { useCurrency } from '@/context/CurrencyContext';
import { useDate } from '@/context/DateContext';
import { useTheme } from '@/context/ThemeContext';
import { CHART_ANIMATION_DURATION } from '@/lib/motion';
import type { DrawdownPoint, RiskMetrics } from '@/lib/risk-analytics';
import type { BrinsonAttributionPayload, BrinsonAttributionRow } from '@/lib/brinson-attribution';
import styles from './page.module.css';

interface PortfolioPoint {
    date: string;
    nav: number;
    marketValue?: number;
    netFlow?: number;
}

interface BenchmarkPoint {
    date: string;
    value: number;
    normalized: number;
}

interface PerformerItem {
    symbol: string;
    contribution?: number;
    assetReturn?: number;
    profit?: number;
    isExited?: boolean;
    return: number;
}

interface BenchmarkComponent {
    symbol: string;
    weight: number;
}

interface BenchmarkOption {
    symbol: string;
    name: string;
    components?: BenchmarkComponent[] | null;
}

interface ComparisonApiResponse {
    portfolio?: PortfolioPoint[];
    benchmark?: BenchmarkPoint[];
    summary?: { portfolioReturn: number; benchmarkReturn: number };
    performers?: { top: PerformerItem[]; bottom: PerformerItem[] };
    riskMetrics?: RiskMetrics;
    drawdownSeries?: DrawdownPoint[];
    brinsonAttribution?: BrinsonAttributionPayload;
    riskFreeRate?: { ratePct: number; source: string };
}

type ChartMode = 'cumulative' | 'growth10k' | 'spread' | 'drawdown';
type AttributionTab = 'top' | 'bottom';
type BrinsonMode = 'sector' | 'geography';
type RfMode = 'irx' | 'boc' | 'custom';
type BrinsonSortKey = 'bucket' | 'portfolioWeightPct' | 'benchmarkWeightPct' | 'activeWeightPct' | 'allocationPct' | 'selectionPct' | 'fxEffectPct' | 'totalEffectBps';

const RANGES = ['1M', '6M', 'YTD', '1Y', '2Y', '3Y', '5Y', 'ALL'];
const ANALYTICS_CACHE_TTL_MS = 60 * 60 * 1000;

const CHART_TABS: { id: ChartMode; label: string }[] = [
    { id: 'cumulative', label: 'Cumulative Return (%)' },
    { id: 'growth10k', label: 'Growth of 10,000' },
    { id: 'spread', label: 'Alpha Spread (%)' },
    { id: 'drawdown', label: 'Underwater Drawdown' }
];

const ATTRIBUTION_TABS: { id: AttributionTab; label: string }[] = [
    { id: 'top', label: 'Top Leaders' },
    { id: 'bottom', label: 'Bottom Laggards' }
];

const BLEND_PRESETS: Array<{ name: string; components: Array<{ symbol: string; weight: string }> }> = [
    {
        name: '60/40 Global Blend',
        components: [
            { symbol: '^GSPC', weight: '60' },
            { symbol: 'AGG', weight: '40' }
        ]
    },
    {
        name: 'Canadian Couch Potato',
        components: [
            { symbol: '^GSPTSE', weight: '30' },
            { symbol: '^GSPC', weight: '50' },
            { symbol: 'XBB.TO', weight: '20' }
        ]
    },
    {
        name: 'NA + India Growth',
        components: [
            { symbol: '^GSPC', weight: '55' },
            { symbol: '^GSPTSE', weight: '25' },
            { symbol: '^NSEI', weight: '20' }
        ]
    }
];

const RISK_HELP_COPY: Record<string, string> = {
    sharpe: 'Sharpe Ratio: Extra return earned per unit of total volatility above the risk-free rate. Above 1.0 is generally strong.',
    sortino: 'Sortino Ratio: Like Sharpe, but only penalizes harmful downside swings — upside rallies never lower your score.',
    volatility: 'Volatility (σ): Annualized standard deviation of daily returns (weekends excluded). Lower means a smoother ride.',
    beta: 'Beta (β): Sensitivity to benchmark swings. 0.85 means when the benchmark falls 10%, your portfolio typically moves ~8.5%.',
    alpha: "Jensen's Alpha: Extra annualized return earned above what your portfolio's Beta and the benchmark alone would predict.",
    calmar: 'Calmar Ratio: Annualized return (CAGR) divided by the worst peak-to-trough drop. Measures reward per unit of worst-case pain.'
};

function parseDateLocalNoon(dateStr: string): number {
    return parseLocalDate(dateStr).getTime();
}

function computeMaxDrawdown(values: number[]): number {
    let peak = -Infinity;
    let maxDd = 0;
    for (const val of values) {
        if (!Number.isFinite(val) || val < 0) continue;
        if (val === 0 && peak <= 0) continue;
        if (val > peak) peak = val;
        if (peak > 0) {
            const dd = ((val - peak) / peak) * 100;
            if (dd < maxDd) maxDd = dd;
        }
    }
    return maxDd;
}

function fmtMetric(val: number | null | undefined, digits = 2, suffix = ''): string {
    if (val === null || val === undefined || !Number.isFinite(val)) return '—';
    return `${val.toFixed(digits)}${suffix}`;
}

function fmtSignedPct(val: number | null | undefined, digits = 2): string {
    if (val === null || val === undefined || !Number.isFinite(val)) return '—';
    return `${val > 0 ? '+' : ''}${val.toFixed(digits)}%`;
}

export default function ComparePage() {
    const { resolvedMotion } = useTheme();
    const chartAnimationActive = resolvedMotion !== 'reduced';
    const { data: session } = useSession();
    const role = (session?.user as { role?: string } | undefined)?.role || 'VIEWER';
    const canManageBenchmarks = role === 'ADMIN' || role === 'EDITOR';

    const [isLoading, setIsLoading] = useState(false);
    const [fetchError, setFetchError] = useState<string | null>(null);
    const [portfolioData, setPortfolioData] = useState<PortfolioPoint[]>([]);
    const [benchmarkData, setBenchmarkData] = useState<BenchmarkPoint[]>([]);

    const [summary, setSummary] = useState({ portfolioReturn: 0, benchmarkReturn: 0 });
    const [performers, setPerformers] = useState<{ top: PerformerItem[]; bottom: PerformerItem[] }>({
        top: [],
        bottom: []
    });
    const [riskMetrics, setRiskMetrics] = useState<RiskMetrics | null>(null);
    const [drawdownSeries, setDrawdownSeries] = useState<DrawdownPoint[]>([]);
    const [brinson, setBrinson] = useState<BrinsonAttributionPayload | null>(null);
    const [rfInfo, setRfInfo] = useState<{ ratePct: number; source: string } | null>(null);
    const [availableBenchmarks, setAvailableBenchmarks] = useState<BenchmarkOption[]>([]);

    const [timeRange, setTimeRange] = usePersistentState('comparison_range', '1Y');
    const [benchmark, setBenchmark] = usePersistentState('comparison_benchmark', '^GSPC');
    const [filters, setFilters, isFiltersLoaded] = usePersistentState<FilterOptions | null>('comparison_filters', null);
    const [syncTick, setSyncTick] = useState(0);
    const loadedViewKeyRef = useRef<string | null>(null);

    const [rfMode, setRfMode] = useState<RfMode>('irx');
    const [customRfInput, setCustomRfInput] = useState('4.00');
    const [activeHelpKey, setActiveHelpKey] = useState<string | null>(null);

    const [chartMode, setChartMode] = useState<ChartMode>('cumulative');
    const [attributionTab, setAttributionTab] = useState<AttributionTab>('top');
    const [brinsonMode, setBrinsonMode] = useState<BrinsonMode>('sector');
    const [brinsonSort, setBrinsonSort] = useState<{ key: BrinsonSortKey; dir: 'asc' | 'desc' }>({
        key: 'totalEffectBps',
        dir: 'desc'
    });

    const [showBlendModal, setShowBlendModal] = useState(false);
    const [blendName, setBlendName] = useState('');
    const [blendRows, setBlendRows] = useState<Array<{ symbol: string; weight: string }>>([
        { symbol: '^GSPC', weight: '60' },
        { symbol: 'AGG', weight: '40' }
    ]);
    const [blendError, setBlendError] = useState<string | null>(null);
    const [blendSaving, setBlendSaving] = useState(false);

    const chartTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const attrTabRefs = useRef<Array<HTMLButtonElement | null>>([]);

    const { currency, format } = useCurrency();
    const { formatDate } = useDate();

    const effectiveRfOverride = useMemo<number | undefined>(() => {
        if (rfMode === 'boc') return 3.25;
        if (rfMode === 'custom') {
            const parsed = Number(customRfInput);
            if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 25) return parsed;
        }
        return undefined;
    }, [rfMode, customRfInput]);

    useLiveSync({
        enabled: isFiltersLoaded,
        onSync: () => setSyncTick((t) => t + 1),
    });

    useEffect(() => {
        const controller = new AbortController();
        fetch('/api/benchmarks', { signal: controller.signal, cache: 'no-store' })
            .then(res => (res.ok ? res.json() : []))
            .then(data => {
                if (!controller.signal.aborted && Array.isArray(data)) {
                    setAvailableBenchmarks(data);
                }
            })
            .catch(err => {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                console.error('Failed to load benchmarks', err);
            });
        return () => controller.abort();
    }, [syncTick]);

    useEffect(() => {
        if (!isFiltersLoaded) return;

        const controller = new AbortController();
        const safeFilters: FilterOptions = filters || { accountTypes: [], investmentTypes: [] };

        const fetchData = async () => {
            const filterHash = JSON.stringify({
                accountTypes: [...(safeFilters.accountTypes || [])].sort(),
                investmentTypes: [...(safeFilters.investmentTypes || [])].sort()
            });
            const rfKey = effectiveRfOverride !== undefined ? `rf${effectiveRfOverride.toFixed(2)}` : 'rfAuto';
            const cacheKey = `comparison-${timeRange}-${benchmark}-${currency}-${filterHash}-${rfKey}-v4`;
            const isBackground = loadedViewKeyRef.current === cacheKey;

            const cached = ClientCache.get<ComparisonApiResponse>(cacheKey, { ttlMs: ANALYTICS_CACHE_TTL_MS });
            if (cached && cached.portfolio) {
                setPortfolioData(cached.portfolio);
                setBenchmarkData(cached.benchmark || []);
                if (cached.summary) setSummary(cached.summary);
                if (cached.performers) setPerformers(cached.performers);
                if (cached.riskMetrics) setRiskMetrics(cached.riskMetrics);
                if (cached.drawdownSeries) setDrawdownSeries(cached.drawdownSeries);
                if (cached.brinsonAttribution) setBrinson(cached.brinsonAttribution);
                if (cached.riskFreeRate) setRfInfo(cached.riskFreeRate);
            }

            if (!isBackground) {
                setIsLoading(true);
            }
            setFetchError(null);
            try {
                const payload: Record<string, unknown> = {
                    timeRange,
                    benchmarkSymbol: benchmark,
                    currency,
                    filters: safeFilters
                };
                if (effectiveRfOverride !== undefined) {
                    payload.riskFreeRatePct = effectiveRfOverride;
                }

                const res = await fetch('/api/analytics/benchmark', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                    signal: controller.signal,
                    cache: 'no-store',
                });

                if (!res.ok) {
                    throw new Error(`HTTP ${res.status}`);
                }

                const data = (await res.json()) as ComparisonApiResponse;
                if (controller.signal.aborted) return;

                if (data.portfolio) {
                    loadedViewKeyRef.current = cacheKey;
                    setPortfolioData(data.portfolio);
                    setBenchmarkData(data.benchmark || []);
                    if (data.summary) setSummary(data.summary);
                    if (data.performers) setPerformers(data.performers);
                    setRiskMetrics(data.riskMetrics ?? null);
                    setDrawdownSeries(data.drawdownSeries ?? []);
                    setBrinson(data.brinsonAttribution ?? null);
                    setRfInfo(data.riskFreeRate ?? null);
                    ClientCache.set(cacheKey, data);
                }
            } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                console.error('Failed to fetch comparison analytics:', err);
                if (!isBackground) {
                    setFetchError('Unable to load comparison data for the selected criteria.');
                }
            } finally {
                if (!controller.signal.aborted) {
                    setIsLoading(false);
                }
            }
        };

        void fetchData();
        return () => controller.abort();
    }, [timeRange, benchmark, currency, filters, isFiltersLoaded, syncTick, effectiveRfOverride]);

    const blendedBenchmarks = useMemo(
        () => availableBenchmarks.filter((b) => Array.isArray(b.components) && b.components.length >= 2),
        [availableBenchmarks]
    );
    const singleBenchmarks = useMemo(
        () => availableBenchmarks.filter((b) => !Array.isArray(b.components) || b.components.length < 2),
        [availableBenchmarks]
    );

    const benchmarkName = useMemo(() => {
        return availableBenchmarks.find(b => b.symbol === benchmark)?.name || benchmark;
    }, [availableBenchmarks, benchmark]);

    const {
        chartData,
        netAlpha,
        alphaBps,
        winRatePct,
        portfolioMaxDrawdown,
        benchmarkMaxDrawdown,
        portfolioEnd10k,
        benchmarkEnd10k,
        spreadGradientOffset
    } = useMemo(() => {
        const startNav = portfolioData.length > 0 && portfolioData[0].nav > 0 ? portfolioData[0].nav : 1;
        const startBench = benchmarkData.length > 0 && benchmarkData[0].normalized > 0 ? benchmarkData[0].normalized : 1;

        const benchByDate = new Map<string, BenchmarkPoint>();
        benchmarkData.forEach(b => benchByDate.set(b.date, b));
        const ddByDate = new Map<string, DrawdownPoint>();
        drawdownSeries.forEach(dd => ddByDate.set(dd.date, dd));

        let lastBenchNorm = startBench;
        const aligned: Array<{
            date: string;
            dateNumber: number;
            portfolioPct: number;
            benchmarkPct: number;
            alphaSpread: number;
            portfolio10k: number;
            benchmark10k: number;
            portfolioDdPct: number;
            benchmarkDdPct: number;
        }> = [];
        for (const d of portfolioData) {
            const match = benchByDate.get(d.date);
            if (match && Number.isFinite(match.normalized) && match.normalized > 0) {
                lastBenchNorm = match.normalized;
            }
            const portfolioPct = ((d.nav - startNav) / startNav) * 100;
            const benchmarkPct = ((lastBenchNorm - startBench) / startBench) * 100;
            const alphaSpread = portfolioPct - benchmarkPct;
            const ddMatch = ddByDate.get(d.date);

            aligned.push({
                date: d.date,
                dateNumber: parseDateLocalNoon(d.date),
                portfolioPct,
                benchmarkPct,
                alphaSpread,
                portfolio10k: 10000 * (1 + portfolioPct / 100),
                benchmark10k: 10000 * (1 + benchmarkPct / 100),
                portfolioDdPct: ddMatch?.portfolioDdPct ?? 0,
                benchmarkDdPct: ddMatch?.benchmarkDdPct ?? 0
            });
        }

        const portRet = Number.isFinite(summary.portfolioReturn) ? summary.portfolioReturn : 0;
        const benchRet = Number.isFinite(summary.benchmarkReturn) ? summary.benchmarkReturn : 0;
        const alpha = portRet - benchRet;
        const bps = Math.round(alpha * 100);

        const trailingPoints = aligned.slice(1);
        const leadingCount = trailingPoints.filter(p => p.portfolioPct >= p.benchmarkPct).length;
        const winRate = trailingPoints.length > 0 ? (leadingCount / trailingPoints.length) * 100 : 0;

        const portDd = riskMetrics?.portfolioDrawdown?.maxDrawdownPct ?? computeMaxDrawdown(portfolioData.map(p => p.nav));
        const benchDd = riskMetrics?.benchmarkDrawdown?.maxDrawdownPct ?? computeMaxDrawdown(benchmarkData.map(b => b.normalized));

        const end10kPort = 10000 * (1 + portRet / 100);
        const end10kBench = 10000 * (1 + benchRet / 100);

        let spreadOff = 0.5;
        if (aligned.length > 0) {
            const spreads = aligned.map(p => p.alphaSpread);
            const maxS = Math.max(...spreads);
            const minS = Math.min(...spreads);
            if (minS >= 0) spreadOff = 1;
            else if (maxS <= 0) spreadOff = 0;
            else spreadOff = maxS / (maxS - minS);
        }

        return {
            chartData: aligned,
            netAlpha: alpha,
            alphaBps: bps,
            winRatePct: winRate,
            portfolioMaxDrawdown: portDd,
            benchmarkMaxDrawdown: benchDd,
            portfolioEnd10k: end10kPort,
            benchmarkEnd10k: end10kBench,
            spreadGradientOffset: spreadOff
        };
    }, [portfolioData, benchmarkData, drawdownSeries, summary, riskMetrics]);

    const formatPct = (val: number) => {
        if (!Number.isFinite(val)) return '0.00%';
        return `${val > 0 ? '+' : ''}${val.toFixed(2)}%`;
    };
    const safePortfolioReturn = Number.isFinite(summary.portfolioReturn) ? summary.portfolioReturn : 0;
    const safeBenchmarkReturn = Number.isFinite(summary.benchmarkReturn) ? summary.benchmarkReturn : 0;

    const handleTabKeyDown = <T extends string>(
        e: React.KeyboardEvent<HTMLDivElement>,
        tabs: { id: T }[],
        current: T,
        setTab: (val: T) => void,
        refs: React.MutableRefObject<Array<HTMLButtonElement | null>>
    ) => {
        const currentIndex = tabs.findIndex(t => t.id === current);
        if (currentIndex === -1) return;

        let nextIndex: number | null = null;
        if (e.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') nextIndex = 0;
        else if (e.key === 'End') nextIndex = tabs.length - 1;

        if (nextIndex !== null) {
            e.preventDefault();
            setTab(tabs[nextIndex].id);
            refs.current[nextIndex]?.focus();
        }
    };

    const resilienceDelta = Math.abs(benchmarkMaxDrawdown) - Math.abs(portfolioMaxDrawdown);
    const maxDrawdownScale = Math.max(Math.abs(portfolioMaxDrawdown), Math.abs(benchmarkMaxDrawdown), 1);
    const activePerformers = attributionTab === 'top' ? performers.top : performers.bottom;
    const maxAbsPerformer = Math.max(...activePerformers.map(p => Math.abs(p.contribution ?? p.return)), 0.01);

    const formatProfit = (val: number) => {
        if (!Number.isFinite(val)) return format(0, { maximumFractionDigits: 0 });
        const absFormatted = format(Math.abs(val), { maximumFractionDigits: 0 });
        if (val > 0.5) return `+${absFormatted}`;
        if (val < -0.5) return `-${absFormatted}`;
        return absFormatted;
    };

    const isOutperforming = netAlpha >= 0;

    const activeBrinson = brinson ? brinson[brinsonMode] : null;
    const sortedBrinsonRows = useMemo<BrinsonAttributionRow[]>(() => {
        if (!activeBrinson) return [];
        const rows = [...activeBrinson.rows];
        rows.sort((a, b) => {
            const k = brinsonSort.key;
            const mul = brinsonSort.dir === 'asc' ? 1 : -1;
            if (k === 'bucket') return a.bucket.localeCompare(b.bucket) * mul;
            return (a[k] - b[k]) * mul;
        });
        return rows;
    }, [activeBrinson, brinsonSort]);

    const toggleBrinsonSort = (key: BrinsonSortKey) => {
        setBrinsonSort((prev) =>
            prev.key === key
                ? { key, dir: prev.dir === 'desc' ? 'asc' : 'desc' }
                : { key, dir: key === 'bucket' ? 'asc' : 'desc' }
        );
    };

    const blendWeightTotal = blendRows.reduce((sum, r) => {
        const n = Number(r.weight);
        return sum + (Number.isFinite(n) ? n : 0);
    }, 0);

    const handleSaveBlend = async (e: React.FormEvent) => {
        e.preventDefault();
        setBlendError(null);
        const trimmedName = blendName.trim();
        if (!trimmedName) {
            setBlendError('Enter a name for the blended benchmark.');
            return;
        }
        if (blendRows.length < 2 || blendRows.length > 8) {
            setBlendError('A blended benchmark requires between 2 and 8 components.');
            return;
        }
        if (Math.abs(blendWeightTotal - 100) > 0.05) {
            setBlendError(`Weights must sum to 100% (currently ${blendWeightTotal.toFixed(1)}%).`);
            return;
        }

        const components = blendRows.map((r) => ({
            symbol: r.symbol.trim().toUpperCase(),
            weight: Number(r.weight)
        }));
        if (components.some((c) => !c.symbol || !Number.isFinite(c.weight) || c.weight <= 0)) {
            setBlendError('Every row needs a valid symbol and positive weight.');
            return;
        }

        setBlendSaving(true);
        try {
            const res = await fetch('/api/benchmarks', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: trimmedName, components })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setBlendError(data?.error || `Failed to save blend (HTTP ${res.status}).`);
                return;
            }
            const listRes = await fetch('/api/benchmarks', { cache: 'no-store' });
            if (listRes.ok) {
                const refreshed = await listRes.json();
                if (Array.isArray(refreshed)) setAvailableBenchmarks(refreshed);
            }
            if (data?.symbol) {
                setBenchmark(data.symbol);
            }
            setBlendName('');
            setShowBlendModal(false);
        } catch {
            setBlendError('Network error while saving blended benchmark.');
        } finally {
            setBlendSaving(false);
        }
    };

    const betaLabel =
        riskMetrics?.beta === null || riskMetrics?.beta === undefined
            ? 'Insufficient data'
            : riskMetrics.beta < 0.85
              ? 'Defensive tilt'
              : riskMetrics.beta > 1.15
                ? 'Aggressive tilt'
                : 'Market-like';

    const portDdMeta = riskMetrics?.portfolioDrawdown;
    const benchDdMeta = riskMetrics?.benchmarkDrawdown;

    return (
        <div className={styles.container}>
            {/* Header */}
            <header className={styles.header}>
                <div className={styles.headerLeft}>
                    <h1 className={styles.title}>Benchmark Comparison</h1>
                    <p className={styles.subtitle}>
                        Evaluate time-weighted portfolio performance, risk-adjusted ratios, drawdowns, and Brinson return attribution.
                    </p>
                </div>

                <div className={styles.controls}>
                    <div className={styles.selectWrap}>
                        <label htmlFor="benchmark-select" className={styles.srOnly}>
                            Select benchmark index
                        </label>
                        <select
                            id="benchmark-select"
                            className={styles.select}
                            value={benchmark}
                            onChange={(e) => setBenchmark(e.target.value)}
                        >
                            {availableBenchmarks.length === 0 && (
                                <option value={benchmark}>{benchmark}</option>
                            )}
                            {blendedBenchmarks.length > 0 && (
                                <optgroup label="Blended Benchmarks">
                                    {blendedBenchmarks.map((b) => (
                                        <option key={b.symbol} value={b.symbol}>{b.name}</option>
                                    ))}
                                </optgroup>
                            )}
                            {singleBenchmarks.length > 0 && (
                                <optgroup label="Market Indices & ETFs">
                                    {singleBenchmarks.map((b) => (
                                        <option key={b.symbol} value={b.symbol}>{b.name}</option>
                                    ))}
                                </optgroup>
                            )}
                        </select>
                    </div>

                    {canManageBenchmarks && (
                        <button
                            type="button"
                            className={styles.blendTriggerBtn}
                            onClick={() => {
                                setBlendError(null);
                                setShowBlendModal(true);
                            }}
                        >
                            + Custom Blend
                        </button>
                    )}

                    {isFiltersLoaded && (
                        <ReportFilters onChange={setFilters} initialFilters={filters || undefined} />
                    )}
                </div>
            </header>

            {fetchError && (
                <div role="alert" className={styles.errorBanner}>
                    {fetchError}
                </div>
            )}

            <div className={styles.pageGrid}>
                {/* Tier 1: Executive Alpha & Benchmark KPI Strip */}
                <section className={styles.kpiStrip} aria-label="Benchmark performance summary">
                    <div className={styles.heroCard}>
                        <div className={styles.heroTop}>
                            <span className={styles.heroLabel}>Net Alpha vs. {benchmarkName}</span>
                            <div className={styles.heroValue}>{formatPct(netAlpha)}</div>
                            <span className={styles.heroPill}>
                                <span aria-hidden="true">{isOutperforming ? '▲' : '▼'}</span>
                                <span>{isOutperforming ? 'Outperforming Index' : 'Trailing Index'}</span>
                            </span>
                        </div>
                        <div className={styles.heroFooter}>
                            <span>{timeRange} Spread: <strong>{alphaBps >= 0 ? '+' : ''}{alphaBps} bps</strong></span>
                            <span>Leading Index: <strong>{winRatePct.toFixed(0)}%</strong> of days</span>
                        </div>
                    </div>

                    <div className={styles.kpiCard}>
                        <div className={styles.kpiHeader}>
                            <span className={styles.kpiLabel}>Portfolio Return (TWR)</span>
                            <span className={styles.kpiTag}>My Portfolio</span>
                        </div>
                        <div className={`${styles.kpiValue} ${safePortfolioReturn >= 0 ? styles.positiveText : styles.negativeText}`}>
                            {formatPct(safePortfolioReturn)}
                        </div>
                        <div className={styles.kpiFooter}>
                            <span className={styles.kpiSubtext}>
                                Growth of {format(10000, { maximumFractionDigits: 0 })} &rarr; <strong>{format(portfolioEnd10k, { maximumFractionDigits: 0 })}</strong>
                            </span>
                        </div>
                    </div>

                    <div className={styles.kpiCard}>
                        <div className={styles.kpiHeader}>
                            <span className={styles.kpiLabel}>Benchmark Return</span>
                            <span className={styles.benchmarkBadge}>{benchmark}</span>
                        </div>
                        <div className={`${styles.kpiValue} ${styles.amberText}`}>
                            {formatPct(safeBenchmarkReturn)}
                        </div>
                        <div className={styles.kpiFooter}>
                            <span className={styles.kpiSubtext}>
                                Growth of {format(10000, { maximumFractionDigits: 0 })} &rarr; <strong>{format(benchmarkEnd10k, { maximumFractionDigits: 0 })}</strong>
                            </span>
                        </div>
                    </div>

                    <div className={styles.kpiCard}>
                        <div className={styles.kpiHeader}>
                            <span className={styles.kpiLabel}>Max Drawdown</span>
                            <span className={`${styles.statusBadge} ${resilienceDelta >= 0 ? styles.statusPos : styles.statusNeg}`}>
                                {resilienceDelta >= 0 ? 'Lower Risk' : 'Higher Volatility'}
                            </span>
                        </div>
                        <div className={styles.drawdownReadout}>
                            <span className={styles.drawdownPort}>{portfolioMaxDrawdown.toFixed(1)}%</span>
                            <span className={styles.drawdownVs}>vs</span>
                            <span className={styles.drawdownBench}>{benchmarkMaxDrawdown.toFixed(1)}%</span>
                        </div>
                        <div className={styles.drawdownBars} aria-hidden="true">
                            <div className={styles.ddBarRow}>
                                <span className={styles.ddBarLabel}>Port</span>
                                <div className={styles.ddTrack}>
                                    <div
                                        className={styles.ddFillPort}
                                        style={{ width: `${Math.min(100, (Math.abs(portfolioMaxDrawdown) / maxDrawdownScale) * 100)}%` }}
                                    />
                                </div>
                            </div>
                            <div className={styles.ddBarRow}>
                                <span className={styles.ddBarLabel}>Idx</span>
                                <div className={styles.ddTrack}>
                                    <div
                                        className={styles.ddFillBench}
                                        style={{ width: `${Math.min(100, (Math.abs(benchmarkMaxDrawdown) / maxDrawdownScale) * 100)}%` }}
                                    />
                                </div>
                            </div>
                        </div>
                        <div className={styles.kpiFooter}>
                            <span className={styles.kpiSubtext}>
                                {portDdMeta?.recoveryDays !== null && portDdMeta?.recoveryDays !== undefined
                                    ? `Recovered in ${portDdMeta.recoveryDays} trading days`
                                    : (portDdMeta?.currentDrawdownPct ?? 0) < -0.5
                                      ? `Active drawdown (${portDdMeta?.currentDrawdownPct.toFixed(1)}%)`
                                      : resilienceDelta >= 0
                                        ? `${resilienceDelta.toFixed(1)}% smaller peak-to-trough drop`
                                        : `${Math.abs(resilienceDelta).toFixed(1)}% deeper peak-to-trough drop`}
                            </span>
                        </div>
                    </div>
                </section>

                {/* Tier 1.5: Risk-Free Rate Selector + 6-Tile Institutional Risk Ribbon */}
                <section aria-label="Institutional risk ratios" style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                    <div className={styles.riskToolbar}>
                        <span className={styles.riskToolbarTitle}>
                            Institutional Risk Ratios {rfInfo ? `· Rf ${rfInfo.ratePct.toFixed(2)}%` : ''}
                        </span>
                        <div className={styles.rfControls} role="group" aria-label="Risk-free rate selection">
                            <span>Risk-free rate:</span>
                            <button
                                type="button"
                                className={`${styles.rfPill} ${rfMode === 'irx' ? styles.rfPillActive : ''}`}
                                onClick={() => setRfMode('irx')}
                            >
                                ^IRX Auto
                            </button>
                            <button
                                type="button"
                                className={`${styles.rfPill} ${rfMode === 'boc' ? styles.rfPillActive : ''}`}
                                onClick={() => setRfMode('boc')}
                            >
                                BoC 3.25%
                            </button>
                            <button
                                type="button"
                                className={`${styles.rfPill} ${rfMode === 'custom' ? styles.rfPillActive : ''}`}
                                onClick={() => setRfMode('custom')}
                            >
                                Custom %
                            </button>
                            {rfMode === 'custom' && (
                                <input
                                    type="number"
                                    min="0"
                                    max="25"
                                    step="0.05"
                                    aria-label="Custom risk-free rate percent"
                                    className={styles.rfCustomInput}
                                    value={customRfInput}
                                    onChange={(e) => setCustomRfInput(e.target.value)}
                                />
                            )}
                        </div>
                    </div>

                    <div className={styles.riskRibbon}>
                        {[
                            {
                                key: 'sharpe',
                                label: 'Sharpe Ratio',
                                value: fmtMetric(riskMetrics?.sharpeRatio),
                                sub: `Bench: ${fmtMetric(riskMetrics?.benchmarkSharpeRatio)}`
                            },
                            {
                                key: 'sortino',
                                label: 'Sortino Ratio',
                                value: fmtMetric(riskMetrics?.sortinoRatio),
                                sub: `Bench: ${fmtMetric(riskMetrics?.benchmarkSortinoRatio)}`
                            },
                            {
                                key: 'volatility',
                                label: 'Volatility (σ)',
                                value: fmtMetric(riskMetrics?.volatilityPct, 1, '%'),
                                sub: `Bench: ${fmtMetric(riskMetrics?.benchmarkVolatilityPct, 1, '%')}`
                            },
                            {
                                key: 'beta',
                                label: 'Beta (β)',
                                value: fmtMetric(riskMetrics?.beta),
                                sub: betaLabel
                            },
                            {
                                key: 'alpha',
                                label: "Jensen's Alpha",
                                value: fmtSignedPct(riskMetrics?.jensensAlphaPct),
                                sub: 'Risk-adjusted',
                                tone:
                                    riskMetrics?.jensensAlphaPct === null || riskMetrics?.jensensAlphaPct === undefined
                                        ? undefined
                                        : riskMetrics.jensensAlphaPct >= 0
                                          ? 'pos'
                                          : 'neg'
                            },
                            {
                                key: 'calmar',
                                label: 'Calmar Ratio',
                                value: fmtMetric(riskMetrics?.calmarRatio),
                                sub:
                                    riskMetrics?.upCapturePct !== null &&
                                    riskMetrics?.upCapturePct !== undefined &&
                                    riskMetrics?.downCapturePct !== null &&
                                    riskMetrics?.downCapturePct !== undefined
                                        ? `Up ${riskMetrics.upCapturePct.toFixed(0)}% / Dn ${riskMetrics.downCapturePct.toFixed(0)}%`
                                        : 'CAGR / |MaxDD|'
                            }
                        ].map((tile) => (
                            <div key={tile.key} className={styles.riskTile}>
                                <div className={styles.riskTileHead}>
                                    <span>{tile.label}</span>
                                    <button
                                        type="button"
                                        className={`${styles.helpBtn} ${activeHelpKey === tile.key ? styles.helpBtnActive : ''}`}
                                        aria-label={`Explain ${tile.label}`}
                                        aria-expanded={activeHelpKey === tile.key}
                                        onClick={() => setActiveHelpKey((prev) => (prev === tile.key ? null : tile.key))}
                                    >
                                        ?
                                    </button>
                                </div>
                                <div
                                    className={`${styles.riskTileValue} ${
                                        tile.tone === 'pos'
                                            ? styles.positiveText
                                            : tile.tone === 'neg'
                                              ? styles.negativeText
                                              : ''
                                    }`}
                                >
                                    {tile.value}
                                </div>
                                <div className={styles.riskTileSub}>{tile.sub}</div>
                            </div>
                        ))}
                    </div>

                    {activeHelpKey && RISK_HELP_COPY[activeHelpKey] && (
                        <div className={styles.helpCallout} role="status">
                            <span>{RISK_HELP_COPY[activeHelpKey]}</span>
                            <button
                                type="button"
                                className={styles.helpDismissBtn}
                                onClick={() => setActiveHelpKey(null)}
                            >
                                Dismiss
                            </button>
                        </div>
                    )}
                </section>

                {/* Tier 2: Main Comparison Workspace */}
                <section className={styles.workspaceGrid} aria-label="Comparison chart and asset attribution">
                    <div className={styles.chartCard}>
                        <div className={styles.chartHeader}>
                            <div className={styles.tablistWrap}>
                                <div
                                    role="tablist"
                                    aria-label="Comparison chart view"
                                    className={styles.tablist}
                                    onKeyDown={(e) => handleTabKeyDown(e, CHART_TABS, chartMode, setChartMode, chartTabRefs)}
                                >
                                    {CHART_TABS.map((tab, idx) => {
                                        const selected = chartMode === tab.id;
                                        return (
                                            <button
                                                key={tab.id}
                                                ref={el => { chartTabRefs.current[idx] = el; }}
                                                type="button"
                                                role="tab"
                                                id={`cmp-tab-${tab.id}`}
                                                aria-selected={selected}
                                                tabIndex={selected ? 0 : -1}
                                                className={styles.tabBtn}
                                                onClick={() => setChartMode(tab.id)}
                                            >
                                                {tab.label}
                                                {selected && (
                                                    <SlidingIndicator
                                                        layoutId="comparison-chart-tab"
                                                        className={styles.tabIndicator}
                                                    />
                                                )}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>

                            <div className={styles.rangeControls}>
                                <div className={styles.desktopRanges} role="group" aria-label="Comparison timeframe">
                                    {RANGES.map(r => (
                                        <button
                                            key={r}
                                            type="button"
                                            aria-pressed={timeRange === r}
                                            className={`${styles.rangeBtn} ${timeRange === r ? styles.rangeBtnActive : ''}`}
                                            onClick={() => setTimeRange(r)}
                                        >
                                            {timeRange === r && (
                                                <SlidingIndicator
                                                    layoutId="comparison-time-range"
                                                    className={styles.rangePillBg}
                                                />
                                            )}
                                            <span className={styles.pillLabel}>{r}</span>
                                        </button>
                                    ))}
                                </div>
                                <div className={styles.mobileRanges}>
                                    <select
                                        aria-label="Comparison timeframe"
                                        className={styles.mobileSelect}
                                        value={timeRange}
                                        onChange={(e) => setTimeRange(e.target.value)}
                                    >
                                        {RANGES.map(r => (
                                            <option key={r} value={r}>{r === 'ALL' ? 'All Time' : r}</option>
                                        ))}
                                    </select>
                                </div>
                            </div>
                        </div>

                        <div className={styles.legendStrip}>
                            {chartMode === 'spread' ? (
                                <span className={styles.legendItem}>
                                    <span className={styles.legendSwatchEmerald} aria-hidden="true" />
                                    Alpha Spread (Portfolio &minus; {benchmarkName}): <strong>{formatPct(netAlpha)}</strong>
                                </span>
                            ) : chartMode === 'drawdown' ? (
                                <>
                                    <span className={styles.legendItem}>
                                        <span className={styles.legendSwatchEmerald} aria-hidden="true" />
                                        My Portfolio DD (Max {portfolioMaxDrawdown.toFixed(1)}%)
                                    </span>
                                    <span className={styles.legendItem}>
                                        <span className={styles.legendSwatchAmber} aria-hidden="true" />
                                        {benchmarkName} DD (Max {benchmarkMaxDrawdown.toFixed(1)}%)
                                    </span>
                                </>
                            ) : (
                                <>
                                    <span className={styles.legendItem}>
                                        <span className={styles.legendSwatchEmerald} aria-hidden="true" />
                                        My Portfolio ({formatPct(safePortfolioReturn)})
                                    </span>
                                    <span className={styles.legendItem}>
                                        <span className={styles.legendSwatchAmber} aria-hidden="true" />
                                        {benchmarkName} ({formatPct(safeBenchmarkReturn)})
                                    </span>
                                </>
                            )}
                        </div>

                        <div
                            role="tabpanel"
                            aria-labelledby={`cmp-tab-${chartMode}`}
                            tabIndex={0}
                            className={styles.chartWrapper}
                        >
                            {isLoading && (
                                <div className={styles.loadingOverlay} role="status" aria-label="Calculating performance">
                                    <Skeleton variant="rect" width="100%" height="100%" />
                                </div>
                            )}
                            {!isLoading && chartData.length === 0 && (
                                <div className={styles.emptyChart}>No comparison data available for the selected range</div>
                            )}

                            <FadeInContent style={{ width: '100%', height: '100%' }}>
                                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                                {chartMode === 'drawdown' ? (
                                    <AreaChart data={chartData} margin={{ top: 10, right: 12, bottom: 0, left: 4 }}>
                                        <defs>
                                            <linearGradient id="portDrawdownFill" x1="0" y1="0" x2="0" y2="1">
                                                <stop offset="5%" stopColor="#10b981" stopOpacity={0.05} />
                                                <stop offset="95%" stopColor="#10b981" stopOpacity={0.28} />
                                            </linearGradient>
                                            <linearGradient id="benchDrawdownFill" x1="0" y1="0" x2="0" y2="1">
                                                <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.04} />
                                                <stop offset="95%" stopColor="#f59e0b" stopOpacity={0.18} />
                                            </linearGradient>
                                        </defs>
                                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--card-border)" strokeOpacity={0.7} />
                                        <XAxis
                                            dataKey="dateNumber"
                                            type="number"
                                            domain={['dataMin', 'dataMax']}
                                            tickFormatter={(ts) => formatDate(new Date(ts))}
                                            stroke="var(--text-secondary)"
                                            fontSize={11}
                                            minTickGap={38}
                                            tickLine={false}
                                            axisLine={false}
                                        />
                                        <YAxis
                                            domain={['dataMin', 0]}
                                            tickFormatter={(v) => `${Number(v).toFixed(0)}%`}
                                            stroke="var(--text-secondary)"
                                            fontSize={11}
                                            width={54}
                                            tickLine={false}
                                            axisLine={false}
                                        />
                                        <ReferenceLine y={0} stroke="var(--text-secondary)" strokeOpacity={0.6} />
                                        <Tooltip
                                            content={({ active, payload }) => {
                                                if (!active || !payload || !payload.length) return null;
                                                const pt = payload[0].payload;
                                                const spread = pt.portfolioDdPct - pt.benchmarkDdPct;
                                                return (
                                                    <div className={styles.tooltipBox}>
                                                        <div className={styles.tooltipDate}>{formatDate(pt.date)}</div>
                                                        <div className={styles.tooltipRow}>
                                                            <span>My Portfolio</span>
                                                            <strong className={styles.positiveText}>{pt.portfolioDdPct.toFixed(2)}%</strong>
                                                        </div>
                                                        <div className={styles.tooltipRow}>
                                                            <span>{benchmarkName}</span>
                                                            <strong className={styles.amberText}>{pt.benchmarkDdPct.toFixed(2)}%</strong>
                                                        </div>
                                                        <div className={`${styles.tooltipRow} ${styles.tooltipDivider}`}>
                                                            <span>DD Spread</span>
                                                            <strong className={spread >= 0 ? styles.positiveText : styles.negativeText}>
                                                                {spread > 0 ? '+' : ''}{spread.toFixed(2)}%
                                                            </strong>
                                                        </div>
                                                    </div>
                                                );
                                            }}
                                        />
                                        <Area
                                            type="monotone"
                                            dataKey="benchmarkDdPct"
                                            name={benchmarkName}
                                            stroke="#f59e0b"
                                            strokeWidth={2}
                                            strokeDasharray="5 4"
                                            fill="url(#benchDrawdownFill)"
                                            baseValue={0}
                                            dot={false}
                                            isAnimationActive={chartAnimationActive}
                                            animationDuration={CHART_ANIMATION_DURATION}
                                        />
                                        <Area
                                            type="monotone"
                                            dataKey="portfolioDdPct"
                                            name="My Portfolio"
                                            stroke="#10b981"
                                            strokeWidth={2.5}
                                            fill="url(#portDrawdownFill)"
                                            baseValue={0}
                                            dot={false}
                                            isAnimationActive={chartAnimationActive}
                                            animationDuration={CHART_ANIMATION_DURATION}
                                        />
                                    </AreaChart>
                                ) : chartMode === 'spread' ? (
                                    <AreaChart data={chartData} margin={{ top: 10, right: 12, bottom: 0, left: 4 }}>
                                        <defs>
                                            <linearGradient id="alphaSpreadStroke" x1="0" y1="0" x2="0" y2="1">
                                                <stop offset={spreadGradientOffset} stopColor="#10b981" stopOpacity={1} />
                                                <stop offset={spreadGradientOffset} stopColor="#ef4444" stopOpacity={1} />
                                            </linearGradient>
                                            <linearGradient id="alphaSpreadFill" x1="0" y1="0" x2="0" y2="1">
                                                <stop offset={spreadGradientOffset} stopColor="#10b981" stopOpacity={0.22} />
                                                <stop offset={spreadGradientOffset} stopColor="#ef4444" stopOpacity={0.22} />
                                            </linearGradient>
                                        </defs>
                                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--card-border)" strokeOpacity={0.7} />
                                        <XAxis
                                            dataKey="dateNumber"
                                            type="number"
                                            domain={['dataMin', 'dataMax']}
                                            tickFormatter={(ts) => formatDate(new Date(ts))}
                                            stroke="var(--text-secondary)"
                                            fontSize={11}
                                            minTickGap={38}
                                            tickLine={false}
                                            axisLine={false}
                                        />
                                        <YAxis
                                            tickFormatter={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`}
                                            stroke="var(--text-secondary)"
                                            fontSize={11}
                                            width={58}
                                            tickLine={false}
                                            axisLine={false}
                                        />
                                        <ReferenceLine y={0} stroke="var(--text-secondary)" strokeDasharray="4 4" strokeOpacity={0.6} />
                                        <Tooltip
                                            content={({ active, payload }) => {
                                                if (!active || !payload || !payload.length) return null;
                                                const pt = payload[0].payload;
                                                return (
                                                    <div className={styles.tooltipBox}>
                                                        <div className={styles.tooltipDate}>{formatDate(pt.date)}</div>
                                                        <div className={styles.tooltipRow}>
                                                            <span>My Portfolio</span>
                                                            <strong className={styles.positiveText}>{formatPct(pt.portfolioPct)}</strong>
                                                        </div>
                                                        <div className={styles.tooltipRow}>
                                                            <span>{benchmarkName}</span>
                                                            <strong className={styles.amberText}>{formatPct(pt.benchmarkPct)}</strong>
                                                        </div>
                                                        <div className={`${styles.tooltipRow} ${styles.tooltipDivider}`}>
                                                            <span>Alpha Spread</span>
                                                            <strong className={pt.alphaSpread >= 0 ? styles.positiveText : styles.negativeText}>
                                                                {formatPct(pt.alphaSpread)}
                                                            </strong>
                                                        </div>
                                                    </div>
                                                );
                                            }}
                                        />
                                        <Area
                                            type="monotone"
                                            dataKey="alphaSpread"
                                            name="Alpha Spread"
                                            stroke="url(#alphaSpreadStroke)"
                                            strokeWidth={2.25}
                                            fill="url(#alphaSpreadFill)"
                                            dot={false}
                                            isAnimationActive={chartAnimationActive}
                                            animationDuration={CHART_ANIMATION_DURATION}
                                        />
                                    </AreaChart>
                                ) : (
                                    <AreaChart data={chartData} margin={{ top: 10, right: 12, bottom: 0, left: 4 }}>
                                        <defs>
                                            <linearGradient id="portfolioCompareFill" x1="0" y1="0" x2="0" y2="1">
                                                <stop offset="5%" stopColor="#10b981" stopOpacity={0.22} />
                                                <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                                            </linearGradient>
                                        </defs>
                                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--card-border)" strokeOpacity={0.7} />
                                        <XAxis
                                            dataKey="dateNumber"
                                            type="number"
                                            domain={['dataMin', 'dataMax']}
                                            tickFormatter={(ts) => formatDate(new Date(ts))}
                                            stroke="var(--text-secondary)"
                                            fontSize={11}
                                            minTickGap={38}
                                            tickLine={false}
                                            axisLine={false}
                                        />
                                        <YAxis
                                            tickFormatter={(v) =>
                                                chartMode === 'growth10k'
                                                    ? format(v, { notation: 'compact', maximumFractionDigits: 1 })
                                                    : `${v > 0 ? '+' : ''}${v.toFixed(0)}%`
                                            }
                                            stroke="var(--text-secondary)"
                                            fontSize={11}
                                            width={62}
                                            tickLine={false}
                                            axisLine={false}
                                            domain={['auto', 'auto']}
                                        />
                                        {chartMode === 'cumulative' && (
                                            <ReferenceLine y={0} stroke="var(--text-secondary)" strokeDasharray="3 3" strokeOpacity={0.5} />
                                        )}
                                        <Tooltip
                                            content={({ active, payload }) => {
                                                if (!active || !payload || !payload.length) return null;
                                                const pt = payload[0].payload;
                                                return (
                                                    <div className={styles.tooltipBox}>
                                                        <div className={styles.tooltipDate}>{formatDate(pt.date)}</div>
                                                        <div className={styles.tooltipRow}>
                                                            <span>My Portfolio</span>
                                                            <strong className={styles.positiveText}>
                                                                {chartMode === 'growth10k'
                                                                    ? format(pt.portfolio10k, { maximumFractionDigits: 0 })
                                                                    : formatPct(pt.portfolioPct)}
                                                            </strong>
                                                        </div>
                                                        <div className={styles.tooltipRow}>
                                                            <span>{benchmarkName}</span>
                                                            <strong className={styles.amberText}>
                                                                {chartMode === 'growth10k'
                                                                    ? format(pt.benchmark10k, { maximumFractionDigits: 0 })
                                                                    : formatPct(pt.benchmarkPct)}
                                                            </strong>
                                                        </div>
                                                        <div className={`${styles.tooltipRow} ${styles.tooltipDivider}`}>
                                                            <span>Alpha Spread</span>
                                                            <strong className={pt.alphaSpread >= 0 ? styles.positiveText : styles.negativeText}>
                                                                {formatPct(pt.alphaSpread)}
                                                            </strong>
                                                        </div>
                                                    </div>
                                                );
                                            }}
                                        />
                                        <Area
                                            type="monotone"
                                            dataKey={chartMode === 'growth10k' ? 'portfolio10k' : 'portfolioPct'}
                                            name="My Portfolio"
                                            stroke="#10b981"
                                            strokeWidth={2.5}
                                            fill="url(#portfolioCompareFill)"
                                            dot={false}
                                            isAnimationActive={chartAnimationActive}
                                            animationDuration={CHART_ANIMATION_DURATION}
                                        />
                                        <Area
                                            type="monotone"
                                            dataKey={chartMode === 'growth10k' ? 'benchmark10k' : 'benchmarkPct'}
                                            name={benchmarkName}
                                            stroke="#f59e0b"
                                            strokeWidth={2}
                                            fill="transparent"
                                            dot={false}
                                            isAnimationActive={chartAnimationActive}
                                            animationDuration={CHART_ANIMATION_DURATION}
                                        />
                                    </AreaChart>
                                )}
                                </ResponsiveContainer>
                            </FadeInContent>
                        </div>

                        {chartMode === 'drawdown' && portDdMeta && (
                            <div className={styles.drawdownSummaryStrip}>
                                <div className={styles.drawdownSummaryCell}>
                                    Max DD Peak &rarr; Trough:
                                    <strong>
                                        {portDdMeta.peakDate && portDdMeta.troughDate
                                            ? `${formatDate(portDdMeta.peakDate)} → ${formatDate(portDdMeta.troughDate)} (${portDdMeta.maxDrawdownPct.toFixed(1)}%)`
                                            : 'None'}
                                    </strong>
                                </div>
                                <div className={styles.drawdownSummaryCell}>
                                    Recovery Time:
                                    <strong>
                                        {portDdMeta.recoveryDays !== null
                                            ? `${portDdMeta.recoveryDays}d${benchDdMeta?.recoveryDays !== null && benchDdMeta?.recoveryDays !== undefined ? ` (vs ${benchDdMeta.recoveryDays}d bench)` : ''}`
                                            : portDdMeta.maxDrawdownPct < -0.5
                                              ? 'Unrecovered'
                                              : '—'}
                                    </strong>
                                </div>
                                <div className={styles.drawdownSummaryCell}>
                                    Current Drawdown:
                                    <strong className={portDdMeta.currentDrawdownPct >= -1 ? styles.positiveText : styles.negativeText}>
                                        {portDdMeta.currentDrawdownPct.toFixed(1)}%
                                        {portDdMeta.currentDrawdownPct >= -0.5 ? ' (Near ATH)' : ''}
                                    </strong>
                                </div>
                            </div>
                        )}
                    </div>

                    <aside className={styles.attrCard} aria-label="Performance attribution">
                        <div className={styles.attrHeader}>
                            <h2 className={styles.attrTitle}>Performance Attribution</h2>
                            <div
                                role="tablist"
                                aria-label="Attribution ranking"
                                className={styles.attrTablist}
                                onKeyDown={(e) => handleTabKeyDown(e, ATTRIBUTION_TABS, attributionTab, setAttributionTab, attrTabRefs)}
                            >
                                {ATTRIBUTION_TABS.map((tab, idx) => {
                                    const selected = attributionTab === tab.id;
                                    return (
                                        <button
                                            key={tab.id}
                                            ref={el => { attrTabRefs.current[idx] = el; }}
                                            type="button"
                                            role="tab"
                                            id={`attr-tab-${tab.id}`}
                                            aria-selected={selected}
                                            tabIndex={selected ? 0 : -1}
                                            className={styles.tabBtn}
                                            onClick={() => setAttributionTab(tab.id)}
                                        >
                                            {tab.label}
                                            {selected && (
                                                <SlidingIndicator
                                                    layoutId="comparison-attr-tab"
                                                    className={styles.tabIndicator}
                                                />
                                            )}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        <div
                            role="tabpanel"
                            aria-labelledby={`attr-tab-${attributionTab}`}
                            tabIndex={activePerformers.length === 0 ? 0 : undefined}
                            className={styles.attrPanel}
                        >
                            {activePerformers.length === 0 ? (
                                <div className={styles.emptyAttr}>No holding attribution data for this timeframe</div>
                            ) : (
                                <ul className={styles.performerList}>
                                    {activePerformers.map(p => {
                                        const impact = p.contribution ?? p.return;
                                        const assetRet = p.assetReturn ?? p.return;
                                        const hasProfit = typeof p.profit === 'number' && Number.isFinite(p.profit);
                                        const isPos = impact >= 0;
                                        const barPct = Math.min(100, Math.max(6, (Math.abs(impact) / maxAbsPerformer) * 100));

                                        return (
                                            <li key={p.symbol} className={styles.performerLi}>
                                                <Link
                                                    href={`/analysis/${encodeURIComponent(p.symbol)}?from=comparison`}
                                                    className={styles.performerItem}
                                                >
                                                    <div className={styles.performerTop}>
                                                        <span className={styles.performerTitleGroup}>
                                                            <span className={styles.performerSymbol}>{p.symbol}</span>
                                                            {p.isExited && (
                                                                <span className={styles.exitedBadge}>Exited</span>
                                                            )}
                                                        </span>
                                                        <span
                                                            className={`${styles.returnPill} ${isPos ? styles.pillPos : styles.pillNeg}`}
                                                            title="Portfolio Return Impact"
                                                        >
                                                            {formatPct(impact)}
                                                        </span>
                                                    </div>
                                                    <div className={styles.perfBarTrack} aria-hidden="true">
                                                        <div
                                                            className={`${styles.perfBarFill} ${isPos ? styles.barPos : styles.barNeg}`}
                                                            style={{ width: `${barPct}%` }}
                                                        />
                                                    </div>
                                                    <div className={styles.performerMeta}>
                                                        <span>
                                                            Asset{' '}
                                                            <span className={assetRet >= 0 ? styles.positiveText : styles.negativeText}>
                                                                {formatPct(assetRet)}
                                                            </span>
                                                        </span>
                                                        {hasProfit ? (
                                                            <span className={(p.profit ?? 0) >= 0 ? styles.positiveText : styles.negativeText}>
                                                                {formatProfit(p.profit ?? 0)}
                                                            </span>
                                                        ) : (
                                                            <span className={assetRet - safeBenchmarkReturn >= 0 ? styles.positiveText : styles.negativeText}>
                                                                {formatPct(assetRet - safeBenchmarkReturn)}
                                                            </span>
                                                        )}
                                                    </div>
                                                </Link>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </div>
                    </aside>
                </section>

                {/* Tier 3: Brinson-Fachler Return Attribution Card */}
                <section className={styles.brinsonCard} aria-label="Brinson-Fachler return attribution">
                    <div className={styles.brinsonHeader}>
                        <div>
                            <h2 className={styles.brinsonTitle}>Brinson-Fachler Return Attribution</h2>
                            <p className={styles.brinsonSubtitle}>
                                Explains why your portfolio beat or trailed the benchmark. Benchmark weights use ETF look-through proxy:{' '}
                                <code className={styles.proxyCode}>
                                    {brinson?.benchmarkProxyLabel || benchmark}
                                </code>
                            </p>
                        </div>
                        <div className={styles.brinsonToggle} role="group" aria-label="Attribution grouping">
                            <button
                                type="button"
                                className={`${styles.brinsonToggleBtn} ${brinsonMode === 'sector' ? styles.brinsonToggleBtnActive : ''}`}
                                onClick={() => setBrinsonMode('sector')}
                            >
                                By Sector
                            </button>
                            <button
                                type="button"
                                className={`${styles.brinsonToggleBtn} ${brinsonMode === 'geography' ? styles.brinsonToggleBtnActive : ''}`}
                                onClick={() => setBrinsonMode('geography')}
                            >
                                By Geography
                            </button>
                        </div>
                    </div>

                    <details className={styles.plainEnglishDetails}>
                        <summary>How to read Allocation, Selection &amp; FX Effect</summary>
                        <div className={styles.plainEnglishBody}>
                            <strong>Allocation Effect</strong> measures whether overweighting or underweighting a sector/region helped or hurt.{' '}
                            <strong>Selection Effect</strong> (including interaction) measures how well your specific stocks/funds performed relative to the benchmark inside each bucket.{' '}
                            <strong>FX Effect</strong> isolates currency gains or losses when holdings are traded in a different currency from your display currency ({currency}).{' '}
                            When individual sector sub-indices are not tracked separately, benchmark bucket returns are inferred from blended benchmark components and held-sleeve returns so Allocation and Selection stay reconciled to total active return.
                        </div>
                    </details>

                    {activeBrinson && activeBrinson.rows.length > 0 ? (
                        <>
                            <div className={styles.waterfallGrid}>
                                <div className={styles.waterfallStep}>
                                    <span className={styles.waterfallLabel}>1. Allocation Effect</span>
                                    <span className={`${styles.waterfallVal} ${activeBrinson.totals.allocationPct >= 0 ? styles.positiveText : styles.negativeText}`}>
                                        {fmtSignedPct(activeBrinson.totals.allocationPct)}
                                    </span>
                                    <span className={styles.waterfallMeta}>Sector / region tilts</span>
                                </div>
                                <div className={styles.waterfallStep}>
                                    <span className={styles.waterfallLabel}>2. Selection Effect</span>
                                    <span className={`${styles.waterfallVal} ${activeBrinson.totals.selectionPct >= 0 ? styles.positiveText : styles.negativeText}`}>
                                        {fmtSignedPct(activeBrinson.totals.selectionPct)}
                                    </span>
                                    <span className={styles.waterfallMeta}>Security picks + interaction</span>
                                </div>
                                <div className={styles.waterfallStep}>
                                    <span className={styles.waterfallLabel}>3. FX / Currency Effect</span>
                                    <span className={`${styles.waterfallVal} ${activeBrinson.totals.fxEffectPct >= 0 ? styles.positiveText : styles.negativeText}`}>
                                        {fmtSignedPct(activeBrinson.totals.fxEffectPct)}
                                    </span>
                                    <span className={styles.waterfallMeta}>Base currency: {currency}</span>
                                </div>
                                <div className={`${styles.waterfallStep} ${styles.waterfallStepTotal}`}>
                                    <span className={styles.waterfallLabel}>= Total Active Return</span>
                                    <span className={`${styles.waterfallVal} ${activeBrinson.totals.totalEffectPct >= 0 ? styles.positiveText : styles.negativeText}`}>
                                        {fmtSignedPct(activeBrinson.totals.totalEffectPct)}
                                    </span>
                                    <span className={styles.waterfallMeta}>
                                        {activeBrinson.totals.totalEffectBps >= 0 ? '+' : ''}
                                        {activeBrinson.totals.totalEffectBps} bps vs. benchmark
                                    </span>
                                </div>
                            </div>

                            <div className={styles.brinsonTableWrap}>
                                <table className={styles.brinsonTable}>
                                    <thead>
                                        <tr>
                                            <th>
                                                <button type="button" className={styles.sortThBtn} onClick={() => toggleBrinsonSort('bucket')}>
                                                    {brinsonMode === 'sector' ? 'Sector' : 'Geography'}
                                                </button>
                                            </th>
                                            <th className={styles.numCell}>
                                                <button type="button" className={styles.sortThBtn} onClick={() => toggleBrinsonSort('portfolioWeightPct')}>
                                                    Port Wt
                                                </button>
                                            </th>
                                            <th className={styles.numCell}>
                                                <button type="button" className={styles.sortThBtn} onClick={() => toggleBrinsonSort('benchmarkWeightPct')}>
                                                    Bench Wt
                                                </button>
                                            </th>
                                            <th className={styles.numCell}>
                                                <button type="button" className={styles.sortThBtn} onClick={() => toggleBrinsonSort('activeWeightPct')}>
                                                    Active Wt
                                                </button>
                                            </th>
                                            <th className={styles.numCell}>
                                                <button type="button" className={styles.sortThBtn} onClick={() => toggleBrinsonSort('allocationPct')}>
                                                    Allocation
                                                </button>
                                            </th>
                                            <th className={styles.numCell}>
                                                <button type="button" className={styles.sortThBtn} onClick={() => toggleBrinsonSort('selectionPct')}>
                                                    Selection
                                                </button>
                                            </th>
                                            <th className={styles.numCell}>
                                                <button type="button" className={styles.sortThBtn} onClick={() => toggleBrinsonSort('fxEffectPct')}>
                                                    FX Effect
                                                </button>
                                            </th>
                                            <th className={styles.numCell}>
                                                <button type="button" className={styles.sortThBtn} onClick={() => toggleBrinsonSort('totalEffectBps')}>
                                                    Total (bps)
                                                </button>
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {sortedBrinsonRows.map((row) => (
                                            <tr key={row.bucket}>
                                                <td><strong>{row.bucket}</strong></td>
                                                <td className={styles.numCell}>{row.portfolioWeightPct.toFixed(1)}%</td>
                                                <td className={styles.numCell}>{row.benchmarkWeightPct.toFixed(1)}%</td>
                                                <td className={`${styles.numCell} ${row.activeWeightPct >= 0 ? styles.positiveText : styles.negativeText}`}>
                                                    {row.activeWeightPct > 0 ? '+' : ''}{row.activeWeightPct.toFixed(1)}%
                                                </td>
                                                <td className={`${styles.numCell} ${row.allocationPct >= 0 ? styles.positiveText : styles.negativeText}`}>
                                                    {fmtSignedPct(row.allocationPct)}
                                                </td>
                                                <td
                                                    className={`${styles.numCell} ${row.selectionPct >= 0 ? styles.positiveText : styles.negativeText}`}
                                                    title={`Pure selection: ${fmtSignedPct(row.selectionOnlyPct)} · Interaction: ${fmtSignedPct(row.interactionPct)}`}
                                                >
                                                    {fmtSignedPct(row.selectionPct)}
                                                </td>
                                                <td className={`${styles.numCell} ${row.fxEffectPct >= 0 ? styles.positiveText : styles.negativeText}`}>
                                                    {fmtSignedPct(row.fxEffectPct)}
                                                </td>
                                                <td className={`${styles.numCell} ${row.totalEffectBps >= 0 ? styles.positiveText : styles.negativeText}`}>
                                                    <strong>{row.totalEffectBps > 0 ? '+' : ''}{row.totalEffectBps}</strong>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </>
                    ) : (
                        <div className={styles.emptyAttr}>
                            {isLoading ? 'Computing Brinson attribution...' : 'No look-through attribution buckets available for this selection.'}
                        </div>
                    )}
                </section>
            </div>

            {showBlendModal && (
                <div className={styles.modalBackdrop} onClick={() => setShowBlendModal(false)}>
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="blend-modal-title"
                        className={styles.modalDialog}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className={styles.modalHeader}>
                            <h3 id="blend-modal-title" className={styles.modalTitle}>Build Custom Blended Benchmark</h3>
                            <button
                                type="button"
                                className={styles.helpDismissBtn}
                                onClick={() => setShowBlendModal(false)}
                            >
                                Close
                            </button>
                        </div>

                        <div className={styles.presetRow}>
                            {BLEND_PRESETS.map((p) => (
                                <button
                                    key={p.name}
                                    type="button"
                                    className={styles.rfPill}
                                    onClick={() => {
                                        setBlendName(p.name);
                                        setBlendRows(p.components.map((c) => ({ ...c })));
                                        setBlendError(null);
                                    }}
                                >
                                    {p.name}
                                </button>
                            ))}
                        </div>

                        <form onSubmit={handleSaveBlend} className={styles.blendFormRows}>
                            <div>
                                <label htmlFor="blend-name-input" className={styles.modalLabel}>Blend Name</label>
                                <input
                                    id="blend-name-input"
                                    type="text"
                                    className={styles.modalInput}
                                    style={{ width: '100%' }}
                                    placeholder="e.g., 55/25/20 NA + India"
                                    value={blendName}
                                    onChange={(e) => setBlendName(e.target.value)}
                                    required
                                />
                            </div>

                            {blendRows.map((row, idx) => (
                                <div key={idx} className={styles.blendCompRow}>
                                    <input
                                        type="text"
                                        aria-label={`Component ${idx + 1} symbol`}
                                        placeholder="Ticker (e.g., ^GSPC, XBB.TO)"
                                        className={styles.modalInput}
                                        value={row.symbol}
                                        onChange={(e) =>
                                            setBlendRows((prev) =>
                                                prev.map((item, i) =>
                                                    i === idx ? { ...item, symbol: e.target.value.toUpperCase() } : item
                                                )
                                            )
                                        }
                                        required
                                    />
                                    <input
                                        type="number"
                                        min="0.1"
                                        max="100"
                                        step="0.1"
                                        aria-label={`Component ${idx + 1} weight percent`}
                                        className={styles.modalInput}
                                        style={{ textAlign: 'right' }}
                                        value={row.weight}
                                        onChange={(e) =>
                                            setBlendRows((prev) =>
                                                prev.map((item, i) =>
                                                    i === idx ? { ...item, weight: e.target.value } : item
                                                )
                                            )
                                        }
                                        required
                                    />
                                    <button
                                        type="button"
                                        className={styles.iconRemoveBtn}
                                        aria-label={`Remove component ${idx + 1}`}
                                        disabled={blendRows.length <= 2}
                                        onClick={() =>
                                            setBlendRows((prev) => prev.filter((_, i) => i !== idx))
                                        }
                                    >
                                        &times;
                                    </button>
                                </div>
                            ))}

                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.78rem' }}>
                                <button
                                    type="button"
                                    className={styles.rfPill}
                                    disabled={blendRows.length >= 8}
                                    onClick={() => setBlendRows((prev) => [...prev, { symbol: '', weight: '' }])}
                                >
                                    + Add Component
                                </button>
                                <strong
                                    className={Math.abs(blendWeightTotal - 100) <= 0.05 ? styles.positiveText : styles.negativeText}
                                >
                                    Total: {blendWeightTotal.toFixed(1)}%
                                </strong>
                            </div>

                            {blendError && (
                                <div role="alert" className={styles.errorBanner} style={{ margin: 0 }}>
                                    {blendError}
                                </div>
                            )}

                            <div className={styles.modalFooter}>
                                <button
                                    type="button"
                                    className={styles.rfPill}
                                    onClick={() => setShowBlendModal(false)}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className={styles.primaryModalBtn}
                                    disabled={blendSaving}
                                >
                                    {blendSaving ? 'Saving...' : 'Save & Apply'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}
