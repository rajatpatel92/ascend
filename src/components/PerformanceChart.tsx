'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { ClientCache } from '@/lib/client-cache';
import {
    AreaChart,
    Area,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer
} from 'recharts';
import styles from './PortfolioChart.module.css';
import { useCurrency } from '@/context/CurrencyContext';
import { useDate } from '@/context/DateContext';
import { useTheme } from '@/context/ThemeContext';
import { CHART_ANIMATION_DURATION } from '@/lib/motion';
import { SlidingIndicator } from './MotionPrimitives';
import Skeleton from './Skeleton';
import DateInput from './DateInput';
import { computePerformanceChartMetrics, HistoryPointInput } from '@/lib/performance-chart';
import {
    buildPortfolioHistoryCacheKey,
    clearPortfolioHistoryInFlight,
    fetchPortfolioHistoryShared,
} from '@/lib/portfolio-history-client';
import { useLiveSync } from '@/hooks/useLiveSync';

type HistoryPoint = HistoryPointInput;

interface PerformanceChartProps {
    range: string;
    setRange: (range: string) => void;
    customStart: string;
    setCustomStart: (date: string) => void;
    customEnd: string;
    setCustomEnd: (date: string) => void;
    overrideChange?: number;
    overrideChangePercent?: number;
    filterInvestmentTypes?: string[];
    filterAccountTypes?: string[];
}

type ChartMode = 'value' | 'return';

const RANGES = ['1D', '1W', '1M', '3M', '6M', 'YTD', '1Y', '2Y', '3Y', '5Y', '10Y', 'ALL'];

function getRangeLabel(r: string): string {
    switch (r) {
        case '1D': return '1-day';
        case '1W': return '1-week';
        case '1M': return '1-month';
        case '3M': return '3-months';
        case '6M': return '6-months';
        case 'YTD': return 'YTD';
        case '1Y': return '1-year';
        case '2Y': return '2-years';
        case '3Y': return '3-years';
        case '5Y': return '5-years';
        case '10Y': return '10-years';
        case 'ALL': return 'All-time';
        case 'CUSTOM': return 'Custom';
        default: return '';
    }
}

export default function PerformanceChart({
    range,
    setRange,
    customStart,
    setCustomStart,
    customEnd,
    setCustomEnd,
    overrideChange,
    overrideChangePercent,
    filterInvestmentTypes,
    filterAccountTypes
}: PerformanceChartProps) {
    const [data, setData] = useState<HistoryPoint[]>([]);
    const [loading, setLoading] = useState(false);
    const [chartMode, setChartMode] = useState<ChartMode>('value');
    const [syncTick, setSyncTick] = useState(0);
    const loadedViewKeyRef = useRef<string | null>(null);
    const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const { format, currency } = useCurrency();
    const { formatDate } = useDate();
    const { resolvedTokens, resolvedMotion } = useTheme();
    const chartAnimationActive = resolvedMotion !== 'reduced';

    useLiveSync({
        onSync: (_reason, event) => {
            clearPortfolioHistoryInFlight(event?.id);
            setSyncTick((t) => t + 1);
        },
    });

    const modeTabs = useMemo<{ id: ChartMode; label: string }[]>(() => [
        { id: 'value', label: `Value vs. Invested (${currency})` },
        { id: 'return', label: 'Time-Weighted Return (%)' }
    ], [currency]);

    useEffect(() => {
        if (range === 'CUSTOM' && (!customStart || !customEnd)) {
            let cancelled = false;
            void Promise.resolve().then(() => {
                if (cancelled) return;
                loadedViewKeyRef.current = null;
                setData([]);
                setLoading(false);
            });
            return () => {
                cancelled = true;
            };
        }

        let cancelled = false;

        const fetchData = async () => {
            await Promise.resolve();
            if (cancelled) return;

            const queryParams = {
                range,
                currency,
                customStart,
                customEnd,
                investmentTypes: filterInvestmentTypes,
                accountTypes: filterAccountTypes,
            };
            const cacheKey = buildPortfolioHistoryCacheKey(queryParams);

            const rawCached = ClientCache.getWithMeta<HistoryPoint[]>(cacheKey, { allowStale: true });
            const validCached =
                rawCached && Array.isArray(rawCached.data) && rawCached.data.length > 0
                    ? rawCached
                    : null;
            const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

            if (validCached && !validCached.isStale) {
                if (loadedViewKeyRef.current !== cacheKey) {
                    loadedViewKeyRef.current = null;
                }
                setData(validCached.data);
                setLoading(false);
            }

            if (isOffline) {
                if (validCached) {
                    if (loadedViewKeyRef.current !== cacheKey) {
                        loadedViewKeyRef.current = null;
                    }
                    setData(validCached.data);
                } else if (loadedViewKeyRef.current !== cacheKey) {
                    loadedViewKeyRef.current = null;
                    setData([]);
                }
                setLoading(false);
                return;
            }

            const isBackground = loadedViewKeyRef.current === cacheKey || Boolean(validCached && !validCached.isStale);
            if (!isBackground) {
                setLoading(true);
            }
            try {
                const json = await fetchPortfolioHistoryShared(queryParams);
                if (!cancelled) {
                    loadedViewKeyRef.current = cacheKey;
                    setData(json);
                }
            } catch (error) {
                if (cancelled) return;
                console.error('Failed to fetch history', error);
                if (validCached && loadedViewKeyRef.current !== cacheKey) {
                    loadedViewKeyRef.current = null;
                    setData(validCached.data);
                } else if (
                    !(validCached && !validCached.isStale) &&
                    loadedViewKeyRef.current !== cacheKey
                ) {
                    loadedViewKeyRef.current = null;
                    setData([]);
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                }
            }
        };

        void fetchData();
        return () => {
            cancelled = true;
        };
    }, [range, customStart, customEnd, currency, filterInvestmentTypes, filterAccountTypes, syncTick]);

    const {
        chartData,
        returnChange,
        valueChange,
        totalContribution,
        avgContribution,
        periodMonths,
        minMarketValue,
        maxMarketValue,
        maxAbsReturn
    } = useMemo(
        () => computePerformanceChartMetrics({ data, range, overrideChange, overrideChangePercent }),
        [data, range, overrideChange, overrideChangePercent]
    );

    const isPositive = returnChange >= 0;
    const marketRangeSpan = maxMarketValue - minMarketValue;

    const off = useMemo(() => {
        if (chartData.length === 0) return 0.5;
        let dataMax = -Infinity;
        let dataMin = Infinity;
        for (const item of chartData) {
            if (item.value > dataMax) dataMax = item.value;
            if (item.value < dataMin) dataMin = item.value;
        }
        if (dataMin >= 0) return 1;
        if (dataMax <= 0) return 0;
        return dataMax / (dataMax - dataMin);
    }, [chartData]);

    const formatReturnTick = (val: number) => {
        if (maxAbsReturn < 0.1) return `${val.toFixed(3)}%`;
        if (maxAbsReturn < 1) return `${val.toFixed(2)}%`;
        if (maxAbsReturn < 10) return `${val.toFixed(1)}%`;
        return `${val.toFixed(0)}%`;
    };

    const formatValueTick = (value: number) => {
        if (marketRangeSpan < 10) {
            if (Math.abs(value) >= 1000000) return `${(value / 1000000).toFixed(4)}M`;
            if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(3)}K`;
            return value.toFixed(2);
        }
        if (marketRangeSpan < 100) {
            if (Math.abs(value) >= 1000000) return `${(value / 1000000).toFixed(3)}M`;
            if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(2)}K`;
            return value.toFixed(1);
        }
        if (marketRangeSpan < 1000) {
            if (Math.abs(value) >= 1000000) return `${(value / 1000000).toFixed(2)}M`;
            if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(1)}K`;
            return value.toFixed(0);
        }
        if (Math.abs(value) >= 1000000) return `${(value / 1000000).toFixed(1)}M`;
        if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(0)}K`;
        return String(Math.round(value));
    };

    const formatReturnTooltip = (val: number) => {
        if (maxAbsReturn < 0.01) return [`${val.toFixed(4)}%`, 'Time-Weighted Return'];
        if (maxAbsReturn < 0.1) return [`${val.toFixed(3)}%`, 'Time-Weighted Return'];
        return [`${val.toFixed(2)}%`, 'Time-Weighted Return'];
    };

    const formatValueTooltip = (val: number, name: string) => {
        const label = name === 'invested' ? 'Invested Principal' : 'Portfolio Value';
        return [format(val), label];
    };

    const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const currentIndex = modeTabs.findIndex(t => t.id === chartMode);
        if (currentIndex === -1) return;

        let nextIndex: number | null = null;
        if (e.key === 'ArrowRight') nextIndex = (currentIndex + 1) % modeTabs.length;
        else if (e.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + modeTabs.length) % modeTabs.length;
        else if (e.key === 'Home') nextIndex = 0;
        else if (e.key === 'End') nextIndex = modeTabs.length - 1;

        if (nextIndex !== null) {
            e.preventDefault();
            setChartMode(modeTabs[nextIndex].id);
            tabRefs.current[nextIndex]?.focus();
        }
    };

    return (
        <div className={styles.unifiedContainer}>
            <div className={styles.unifiedHeader}>
                <div className={styles.headerTopRow}>
                    <div className={styles.headerTitleArea}>
                        <div
                            role="tablist"
                            aria-label="Portfolio chart view"
                            className={styles.modeTablist}
                            onKeyDown={handleTabKeyDown}
                        >
                            {modeTabs.map((tab, idx) => {
                                const selected = chartMode === tab.id;
                                return (
                                    <button
                                        key={tab.id}
                                        ref={el => { tabRefs.current[idx] = el; }}
                                        type="button"
                                        role="tab"
                                        id={`perf-tab-${tab.id}`}
                                        aria-selected={selected}
                                        tabIndex={selected ? 0 : -1}
                                        className={styles.modeTab}
                                        onClick={() => setChartMode(tab.id)}
                                    >
                                        {tab.label}
                                        {selected && (
                                            <SlidingIndicator
                                                layoutId="perf-chart-mode-tab"
                                                className={styles.modeTabIndicator}
                                            />
                                        )}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <div className={styles.controls}>
                        <div className={styles.desktopControls}>
                            <div className={styles.ranges}>
                                {RANGES.map(r => (
                                    <button
                                        key={r}
                                        type="button"
                                        aria-pressed={range === r}
                                        className={`${styles.rangeButton} ${range === r ? styles.active : ''}`}
                                        onClick={() => setRange(r)}
                                    >
                                        {range === r && (
                                            <SlidingIndicator
                                                layoutId="perf-chart-range-pill"
                                                className={styles.rangePillBg}
                                            />
                                        )}
                                        <span className={styles.rangeLabel}>{r}</span>
                                    </button>
                                ))}
                                <button
                                    type="button"
                                    aria-pressed={range === 'CUSTOM'}
                                    className={`${styles.rangeButton} ${range === 'CUSTOM' ? styles.active : ''}`}
                                    onClick={() => setRange('CUSTOM')}
                                >
                                    {range === 'CUSTOM' && (
                                        <SlidingIndicator
                                            layoutId="perf-chart-range-pill"
                                            className={styles.rangePillBg}
                                        />
                                    )}
                                    <span className={styles.rangeLabel}>Custom</span>
                                </button>
                            </div>
                        </div>

                        <div className={styles.mobileControls}>
                            <select
                                aria-label="Chart timeframe"
                                className={styles.mobileSelect}
                                value={range}
                                onChange={(e) => setRange(e.target.value)}
                            >
                                {RANGES.map(r => (
                                    <option key={r} value={r}>{r === 'ALL' ? 'All Time' : r}</option>
                                ))}
                                <option value="CUSTOM">Custom Range</option>
                            </select>
                        </div>

                        {range === 'CUSTOM' && (
                            <div className={styles.dateInputs}>
                                <DateInput
                                    value={customStart}
                                    onChange={setCustomStart}
                                    ariaLabel="Custom start date"
                                    className={styles.dateInput}
                                />
                                <span className={styles.separator}>to</span>
                                <DateInput
                                    value={customEnd}
                                    onChange={setCustomEnd}
                                    ariaLabel="Custom end date"
                                    className={styles.dateInput}
                                />
                            </div>
                        )}
                    </div>
                </div>

                {chartData.length > 0 && (
                    <div className={styles.periodMetricsStrip}>
                        <div className={styles.metricGroup}>
                            <div className={styles.metricChip}>
                                <span className={styles.metricChipLabel}>Period P&amp;L</span>
                                <span className={styles.metricChipValue}>
                                    {valueChange > 0 ? '+' : ''}{format(valueChange)}
                                </span>
                                <span className={`${styles.metricPill} ${isPositive ? styles.metricPillPos : styles.metricPillNeg}`}>
                                    {returnChange > 0 ? '+' : ''}{returnChange.toFixed(2)}% {range === '1D' ? '' : 'TWR '}({getRangeLabel(range)})
                                </span>
                            </div>

                            {range !== '1D' && (
                                <div className={styles.metricChip}>
                                    <span className={styles.metricChipLabel}>Net Contributions</span>
                                    <span className={styles.metricChipValue}>
                                        {totalContribution > 0 ? '+' : ''}{format(totalContribution)}
                                    </span>
                                    {periodMonths >= 1 && (
                                        <span className={styles.metricChipSub}>
                                            ({format(avgContribution)}/mo)
                                        </span>
                                    )}
                                </div>
                            )}

                            <div className={styles.metricChip}>
                                <span className={styles.metricChipLabel}>Range Low / High</span>
                                <span className={styles.metricChipValue}>
                                    {format(minMarketValue)} – {format(maxMarketValue)}
                                </span>
                            </div>
                        </div>

                        {chartMode === 'value' && (
                            <div className={styles.chartLegend}>
                                <span className={styles.legendItem}>
                                    <span className={styles.legendLinePrimary} />
                                    Portfolio Value
                                </span>
                                {range !== '1D' && (
                                    <span className={styles.legendItem}>
                                        <span className={styles.legendLineDashed} />
                                        Invested Principal
                                    </span>
                                )}
                            </div>
                        )}
                    </div>
                )}
            </div>

            <div
                role="tabpanel"
                aria-labelledby={`perf-tab-${chartMode}`}
                tabIndex={0}
                className={styles.chartWrapper}
                style={{ position: 'relative' }}
            >
                {loading && (
                    <div className={styles.loading} role="status" aria-label="Loading chart data">
                        <Skeleton variant="rect" width="100%" height="100%" />
                    </div>
                )}
                {!loading && chartData.length === 0 && (
                    <div className={styles.emptyOverlay}>
                        Please add activity to see performance history
                    </div>
                )}
                <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: 4 }}>
                        <defs>
                            <linearGradient id="colorValueUnified" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor={resolvedTokens.chartPrimary} stopOpacity={0.22} />
                                <stop offset="95%" stopColor={resolvedTokens.chartPrimary} stopOpacity={0} />
                            </linearGradient>
                            <linearGradient id="splitColor" x1="0" y1="0" x2="0" y2="1">
                                <stop offset={off} stopColor={resolvedTokens.positive} stopOpacity={1} />
                                <stop offset={off} stopColor={resolvedTokens.negative} stopOpacity={1} />
                            </linearGradient>
                            <linearGradient id="splitColorFill" x1="0" y1="0" x2="0" y2="1">
                                <stop offset={off} stopColor={resolvedTokens.positive} stopOpacity={0.14} />
                                <stop offset={off} stopColor={resolvedTokens.negative} stopOpacity={0.14} />
                            </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--card-border)" strokeOpacity={0.7} />
                        <XAxis
                            dataKey="dateNumber"
                            type="number"
                            domain={['dataMin', 'dataMax']}
                            tickFormatter={(unixTime) => {
                                const date = new Date(unixTime);
                                if (range === '1D') {
                                    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                                }
                                return range === '1W' || range === '1M'
                                    ? formatDate(date).split(',')[0]
                                    : formatDate(date);
                            }}
                            stroke="var(--text-secondary)"
                            fontSize={11}
                            tickMargin={6}
                            minTickGap={34}
                            tickLine={false}
                            axisLine={false}
                        />
                        <YAxis
                            tickFormatter={chartMode === 'value' ? formatValueTick : formatReturnTick}
                            stroke="var(--text-secondary)"
                            fontSize={11}
                            tickMargin={6}
                            domain={['auto', 'auto']}
                            width={52}
                            tickCount={5}
                            tickLine={false}
                            axisLine={false}
                        />
                        <Tooltip
                            formatter={chartMode === 'value' ? formatValueTooltip : formatReturnTooltip}
                            labelFormatter={(label) => {
                                if (range === '1D') {
                                    return new Date(label).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
                                }
                                return formatDate(label);
                            }}
                            contentStyle={{
                                backgroundColor: 'var(--card-bg)',
                                border: '1px solid var(--card-border)',
                                borderRadius: '0.5rem',
                                boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.12)',
                                color: 'var(--text-primary)',
                                fontSize: '0.8125rem',
                                padding: '0.55rem 0.75rem'
                            }}
                            itemStyle={{ color: 'var(--text-primary)' }}
                            labelStyle={{ color: 'var(--text-secondary)', marginBottom: '0.25rem' }}
                        />
                        {chartMode === 'value' ? (
                            <>
                                <Area
                                    type="monotone"
                                    dataKey="marketValue"
                                    name="marketValue"
                                    stroke={resolvedTokens.chartPrimary}
                                    strokeWidth={2}
                                    fillOpacity={1}
                                    fill="url(#colorValueUnified)"
                                    isAnimationActive={chartAnimationActive}
                                    animationDuration={CHART_ANIMATION_DURATION}
                                />
                                {range !== '1D' && (
                                    <Area
                                        type="monotone"
                                        dataKey="invested"
                                        name="invested"
                                        stroke={resolvedTokens.textTertiary}
                                        strokeWidth={1.5}
                                        strokeDasharray="5 5"
                                        fill="none"
                                        isAnimationActive={chartAnimationActive}
                                        animationDuration={CHART_ANIMATION_DURATION}
                                    />
                                )}
                            </>
                        ) : (
                            <Area
                                type="monotone"
                                dataKey="value"
                                name="Time-Weighted Return"
                                stroke="url(#splitColor)"
                                strokeWidth={2}
                                fillOpacity={1}
                                fill="url(#splitColorFill)"
                                isAnimationActive={chartAnimationActive}
                                animationDuration={CHART_ANIMATION_DURATION}
                            />
                        )}
                    </AreaChart>
                </ResponsiveContainer>
            </div>
        </div>
    );
}
