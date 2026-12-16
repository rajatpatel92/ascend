'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    CartesianGrid,
    Line,
    LineChart,
    ReferenceDot,
    ReferenceLine,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from 'recharts';
import { ChevronDown, Table2, TrendingUp } from 'lucide-react';
import { useCurrency } from '@/context/CurrencyContext';
import { useTheme } from '@/context/ThemeContext';
import { CHART_ANIMATION_DURATION } from '@/lib/motion';
import { pickContrastingText } from '@/lib/themes';
import {
    AVERAGE_SERIES_KEY,
    computeNiceYAxisDomain,
    computeTableSummaries,
    resolveBadgeCollisions,
    selectBadgesWithinBudget,
    type BadgeLayoutInput,
    type SeasonalAverageSeries,
    type SeasonalChartRow,
    type SeasonalMetric,
    type SeasonalPoint,
    type SeasonalRange,
    type SeasonalSeries,
    type SeasonalTableColumn,
} from '@/lib/seasonals';
import {
    AVERAGE_MARKET_SERIES_KEY,
    AVERAGE_YOURS_SERIES_KEY,
    MARKET_SERIES_PREFIX,
    YOURS_SERIES_PREFIX,
    buildPairedChartRows,
    buildSymbolSeasonalComparison,
    computeActivityImpactSummary,
    getPeriodsForMode,
    getSymbolDefaultSliderRange,
    normalizeSymbolSeasonalMetric,
    type SymbolComparisonMode,
    type SymbolPositionPoint,
    type SymbolSeasonalMetric,
    type SymbolSeasonalPeriod,
} from '@/lib/symbol-seasonals';
import { SlidingIndicator } from './MotionPrimitives';
import Skeleton from './Skeleton';
import styles from './SymbolSeasonalsChart.module.css';

export type SeasonalViewMode = 'chart' | 'table';

export interface SymbolSeasonalsChartProps {
    historicalPrices: Record<string, number>;
    positionHistory?: SymbolPositionPoint[];
    assetCurrency: string;
    symbol?: string;
    range: SeasonalRange;
    loading?: boolean;
}

const Y_AXIS_PADDING = { top: 0, bottom: 0 } as const;
const X_AXIS_HEIGHT = 26;
const MARGIN_TOP = 14;
const MARGIN_BOTTOM = 8;
const MARGIN_LEFT = 4;
const TOOLTIP_WRAPPER_STYLE: React.CSSProperties = {
    pointerEvents: 'none',
    zIndex: 30,
};

function formatSignedPercent(value: number | null | undefined, digits = 1): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    const abs = Math.abs(value);
    const effectiveDigits = abs >= 100 ? 0 : digits;
    const rounded = Number(value.toFixed(effectiveDigits));
    const safeVal = Math.abs(rounded) < 1e-9 ? 0 : rounded;
    const sign = safeVal > 0 ? '+' : safeVal < 0 ? '-' : '';
    return `${sign}${Math.abs(safeVal).toFixed(effectiveDigits)}%`;
}

function formatCompactBadgePct(value: number | null | undefined): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    const digits = Math.abs(value) >= 10 ? 0 : 1;
    return formatSignedPercent(value, digits);
}

function formatPairedBadgeVal(
    yoursVal: number | null | undefined,
    marketVal: number | null | undefined,
    compact: boolean
): string {
    const yText = formatCompactBadgePct(yoursVal);
    const mText = formatCompactBadgePct(marketVal);
    if (compact) return yText !== '—' ? yText : mText;
    return `${yText} / ${mText}`;
}

function getHeatmapCellStyle(
    value: number | null | undefined,
    maxAbs: number,
    isDark: boolean
): React.CSSProperties | undefined {
    if (value === null || value === undefined || !Number.isFinite(value) || maxAbs <= 0) {
        return undefined;
    }
    if (Math.abs(value) < 1e-9) return undefined;
    const intensity = Math.min(1, Math.abs(value) / maxAbs);
    const alpha = Math.max(0.05, intensity * 0.22);
    if (value > 0) {
        return {
            backgroundColor: isDark
                ? `rgba(16, 185, 129, ${alpha.toFixed(3)})`
                : `rgba(5, 150, 105, ${alpha.toFixed(3)})`,
        };
    }
    return {
        backgroundColor: isDark
            ? `rgba(239, 68, 68, ${alpha.toFixed(3)})`
            : `rgba(220, 38, 38, ${alpha.toFixed(3)})`,
    };
}

interface TooltipContentProps {
    active?: boolean;
    label?: number | string;
    payload?: readonly {
        payload?: SeasonalChartRow;
    }[];
    datasetMode: SymbolComparisonMode;
    datasetMetric: SymbolSeasonalMetric;
    visiblePeriods: SymbolSeasonalPeriod[];
    hoveredKey: string | null;
    averageYours: SeasonalAverageSeries | null;
    averageMarket: SeasonalAverageSeries | null;
    singleAverage: SeasonalAverageSeries | null;
    formatSlot: (slot: number) => string;
    formatMetricVal: (val: number | null | undefined) => string;
    isDark: boolean;
}

function SymbolSeasonalTooltip({
    active,
    label,
    payload,
    datasetMode,
    datasetMetric,
    visiblePeriods,
    hoveredKey,
    averageYours,
    averageMarket,
    singleAverage,
    formatSlot,
    formatMetricVal,
    isDark,
}: TooltipContentProps) {
    if (!active || !payload || payload.length === 0) return null;
    const row = payload[0]?.payload;
    if (!row) return null;

    const slotNum = typeof row.slot === 'number' ? row.slot : Number(label);
    const titleLabel =
        typeof row.slotLabel === 'string' && row.slotLabel.trim()
            ? row.slotLabel
            : Number.isFinite(slotNum)
                ? formatSlot(slotNum)
                : String(label ?? '');

    if (datasetMode === 'compare' && datasetMetric === 'return_pct') {
        const items = visiblePeriods
            .map((p) => {
                const yKey = `${YOURS_SERIES_PREFIX}${p.key}`;
                const mKey = `${MARKET_SERIES_PREFIX}${p.key}`;
                const rawY = row[yKey];
                const rawM = row[mKey];
                const yVal = typeof rawY === 'number' && Number.isFinite(rawY) ? rawY : null;
                const mVal = typeof rawM === 'number' && Number.isFinite(rawM) ? rawM : null;
                if (yVal === null && mVal === null) return null;
                const delta = yVal !== null && mVal !== null ? yVal - mVal : null;
                return { p, yVal, mVal, delta };
            })
            .filter((item): item is NonNullable<typeof item> => item !== null)
            .sort((a, b) => {
                if (a.p.key === hoveredKey) return -1;
                if (b.p.key === hoveredKey) return 1;
                return (b.yVal ?? b.mVal ?? -Infinity) - (a.yVal ?? a.mVal ?? -Infinity);
            });

        const avgY =
            typeof row[AVERAGE_YOURS_SERIES_KEY] === 'number'
                ? (row[AVERAGE_YOURS_SERIES_KEY] as number)
                : null;
        const avgM =
            typeof row[AVERAGE_MARKET_SERIES_KEY] === 'number'
                ? (row[AVERAGE_MARKET_SERIES_KEY] as number)
                : null;

        if (items.length === 0 && avgY === null && avgM === null) return null;

        return (
            <div className={styles.tooltipBox}>
                <div className={styles.tooltipTitle}>{titleLabel}</div>
                <div className={styles.tooltipGrid4}>
                    <span className={`${styles.tooltipColHead} ${styles.tooltipColHeadLeft}`}>
                        Period
                    </span>
                    <span className={styles.tooltipColHead}>Yours</span>
                    <span className={styles.tooltipColHead}>Market</span>
                    <span className={styles.tooltipColHead}>Δ Timing</span>

                    {items.map(({ p, yVal, mVal, delta }) => {
                        const yCls =
                            yVal === null
                                ? styles.neutralText
                                : yVal > 1e-6
                                    ? styles.positiveText
                                    : yVal < -1e-6
                                        ? styles.negativeText
                                        : styles.neutralText;
                        const dCls =
                            delta === null
                                ? styles.neutralText
                                : delta > 1e-6
                                    ? styles.positiveText
                                    : delta < -1e-6
                                        ? styles.negativeText
                                        : styles.neutralText;
                        return (
                            <React.Fragment key={p.key}>
                                <span className={styles.tooltipRowLabel}>
                                    <span
                                        className={styles.tooltipDot}
                                        style={{ backgroundColor: p.color }}
                                    />
                                    <span>{p.label}</span>
                                </span>
                                <span className={`${styles.tooltipNum} ${yCls}`}>
                                    {formatSignedPercent(yVal)}
                                </span>
                                <span className={`${styles.tooltipNum} ${styles.neutralText}`}>
                                    {formatSignedPercent(mVal)}
                                </span>
                                <span className={`${styles.tooltipNum} ${dCls}`}>
                                    {formatSignedPercent(delta)}
                                </span>
                            </React.Fragment>
                        );
                    })}

                    {(avgY !== null || avgM !== null) && (
                        <>
                            <span className={styles.tooltipRowLabel}>
                                <span
                                    className={styles.tooltipDot}
                                    style={{
                                        backgroundColor: isDark ? '#cbd5e1' : '#475569',
                                    }}
                                />
                                <span>{averageYours?.label ?? averageMarket?.label ?? 'Avg'}</span>
                            </span>
                            <span className={styles.tooltipNum}>{formatSignedPercent(avgY)}</span>
                            <span className={`${styles.tooltipNum} ${styles.neutralText}`}>
                                {formatSignedPercent(avgM)}
                            </span>
                            <span className={`${styles.tooltipNum} ${styles.neutralText}`}>
                                {avgY !== null && avgM !== null
                                    ? formatSignedPercent(avgY - avgM)
                                    : '—'}
                            </span>
                        </>
                    )}
                </div>
            </div>
        );
    }

    // Compare timing_alpha / Market / Yours single-curve view
    const singleItems = visiblePeriods
        .map((p) => {
            const raw = row[p.key];
            const val = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
            if (val === null) return null;
            return { p, val };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null)
        .sort((a, b) => {
            if (a.p.key === hoveredKey) return -1;
            if (b.p.key === hoveredKey) return 1;
            return b.val - a.val;
        });

    const avgVal =
        typeof row[AVERAGE_SERIES_KEY] === 'number'
            ? (row[AVERAGE_SERIES_KEY] as number)
            : null;

    if (singleItems.length === 0 && avgVal === null) return null;

    return (
        <div className={styles.tooltipBox}>
            <div className={styles.tooltipTitle}>{titleLabel}</div>
            <div className={styles.tooltipGrid2}>
                <span className={`${styles.tooltipColHead} ${styles.tooltipColHeadLeft}`}>
                    Period
                </span>
                <span className={styles.tooltipColHead}>
                    {datasetMetric === 'timing_alpha' ? 'Timing Alpha' : 'Value'}
                </span>

                {singleItems.map(({ p, val }) => (
                    <React.Fragment key={p.key}>
                        <span className={styles.tooltipRowLabel}>
                            <span
                                className={styles.tooltipDot}
                                style={{ backgroundColor: p.color }}
                            />
                            <span>{p.label}</span>
                        </span>
                        <span
                            className={`${styles.tooltipNum} ${
                                val > 0
                                    ? styles.positiveText
                                    : val < 0
                                        ? styles.negativeText
                                        : styles.neutralText
                            }`}
                        >
                            {formatMetricVal(val)}
                        </span>
                    </React.Fragment>
                ))}

                {avgVal !== null && singleAverage && (
                    <>
                        <span className={styles.tooltipRowLabel}>
                            <span
                                className={styles.tooltipDot}
                                style={{
                                    backgroundColor: isDark ? '#cbd5e1' : '#475569',
                                }}
                            />
                            <span>{singleAverage.label}</span>
                        </span>
                        <span className={styles.tooltipNum}>{formatMetricVal(avgVal)}</span>
                    </>
                )}
            </div>
        </div>
    );
}

export default function SymbolSeasonalsChart({
    historicalPrices,
    positionHistory,
    assetCurrency,
    symbol,
    range,
    loading = false,
}: SymbolSeasonalsChartProps) {
    const { currency: displayCurrency, convert, format } = useCurrency();
    const { theme: polarity, resolvedTokens, resolvedMotion } = useTheme();
    const isDark = polarity === 'dark';
    const chartAnimationActive = resolvedMotion !== 'reduced';

    const [requestedMode, setRequestedMode] = useState<SymbolComparisonMode>('compare');
    const [requestedMetric, setRequestedMetric] = useState<SymbolSeasonalMetric>('return_pct');
    const [viewMode, setViewMode] = useState<SeasonalViewMode>('chart');
    const [showAverage, setShowAverage] = useState<boolean>(true);
    const [hoveredKey, setHoveredKey] = useState<string | null>(null);

    const chartContainerRef = useRef<HTMLDivElement | null>(null);
    const [chartSize, setChartSize] = useState<{ width: number; height: number }>({
        width: 0,
        height: 360,
    });

    const dataset = useMemo(() => {
        const primary = buildSymbolSeasonalComparison({
            historicalPrices,
            positionHistory,
            range,
            mode: requestedMode,
            metric: requestedMetric,
            theme: polarity,
            accentColor: resolvedTokens.chartPrimary,
        });
        if (!primary.hasAnyPosition && requestedMode !== 'market') {
            return buildSymbolSeasonalComparison({
                historicalPrices,
                positionHistory,
                range,
                mode: 'market',
                metric: normalizeSymbolSeasonalMetric('market', requestedMetric),
                theme: polarity,
                accentColor: resolvedTokens.chartPrimary,
            });
        }
        return primary;
    }, [
        historicalPrices,
        positionHistory,
        range,
        requestedMode,
        requestedMetric,
        polarity,
        resolvedTokens.chartPrimary,
    ]);

    const effectiveMode = dataset.mode;
    const effectiveMetric = dataset.metric;
    const isMonetaryMetric =
        effectiveMetric === 'pl' ||
        effectiveMetric === 'net_value' ||
        effectiveMetric === 'price_change';

    const scaleMonetary = useCallback(
        (rawVal: number): number => {
            if (!isMonetaryMetric) return rawVal;
            const converted = convert(rawVal, assetCurrency);
            return Number.isFinite(converted) ? converted : rawVal;
        },
        [isMonetaryMetric, convert, assetCurrency]
    );

    const displayDataset = useMemo(() => {
        if (!isMonetaryMetric) return dataset;

        const scaleSeries = (ser: SeasonalSeries | null): SeasonalSeries | null => {
            if (!ser) return null;
            const scaledPoints: SeasonalPoint[] = ser.points.map((pt) => ({
                ...pt,
                val: scaleMonetary(pt.val),
            }));
            const scaledPointMap = new Map<number, SeasonalPoint>();
            for (const p of scaledPoints) scaledPointMap.set(p.slot, p);
            const scaledSubReturns: Record<number, number | null> = {};
            for (const [colIdx, val] of Object.entries(ser.subReturns)) {
                scaledSubReturns[Number(colIdx)] =
                    val !== null && Number.isFinite(val) ? scaleMonetary(val) : null;
            }
            return {
                ...ser,
                points: scaledPoints,
                pointMap: scaledPointMap,
                finalVal: scaleMonetary(ser.finalVal),
                subReturns: scaledSubReturns,
            };
        };

        const scaleArray = (arr: (number | null)[]) =>
            arr.map((v) => (v !== null && Number.isFinite(v) ? scaleMonetary(v) : null));

        const scaledPeriods: SymbolSeasonalPeriod[] = dataset.periods.map((p) => ({
            ...p,
            marketSeries: scaleSeries(p.marketSeries),
            yoursSeries: scaleSeries(p.yoursSeries),
            marketFinalVal: p.marketFinalVal !== null ? scaleMonetary(p.marketFinalVal) : null,
            yoursFinalVal: p.yoursFinalVal !== null ? scaleMonetary(p.yoursFinalVal) : null,
            marketSubPeriodValues: scaleArray(p.marketSubPeriodValues),
            yoursSubPeriodValues: scaleArray(p.yoursSubPeriodValues),
        }));

        return {
            ...dataset,
            periods: scaledPeriods,
            marketSeriesList: scaledPeriods
                .map((p) => p.marketSeries)
                .filter((s): s is SeasonalSeries => s !== null),
            yoursSeriesList: scaledPeriods
                .map((p) => p.yoursSeries)
                .filter((s): s is SeasonalSeries => s !== null),
        };
    }, [dataset, isMonetaryMetric, scaleMonetary]);

    useEffect(() => {
        const el = chartContainerRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return;
        const updateSize = () => {
            const rect = el.getBoundingClientRect();
            const isSmall = rect.width > 0 && rect.width <= 640;
            setChartSize({
                width: Math.round(rect.width),
                height: isSmall ? 290 : 360,
            });
        };
        updateSize();
        const ro = new ResizeObserver(() => updateSize());
        ro.observe(el);
        return () => ro.disconnect();
    }, [viewMode, loading, displayDataset.periods.length]);

    const modePeriods = useMemo(
        () => getPeriodsForMode(displayDataset.periods, effectiveMode),
        [displayDataset.periods, effectiveMode]
    );

    // Derive slider & legend pin bounds cleanly with automatic scope resets (no setState-in-effect)
    const sliderScopeKey = `${range}|${effectiveMode}|${modePeriods.length}`;
    const defaultSliderBounds = useMemo(
        () => getSymbolDefaultSliderRange(modePeriods.length, range, effectiveMode),
        [modePeriods.length, range, effectiveMode]
    );
    const [sliderState, setSliderState] = useState<{
        scopeKey: string;
        bounds: [number, number];
    }>({ scopeKey: sliderScopeKey, bounds: defaultSliderBounds });

    const [rawStart, rawEnd] =
        sliderState.scopeKey === sliderScopeKey ? sliderState.bounds : defaultSliderBounds;
    const maxIdx = Math.max(0, modePeriods.length - 1);
    const startIdx = Math.max(0, Math.min(rawStart, maxIdx));
    const endIdx = Math.max(startIdx, Math.min(rawEnd, maxIdx));

    const visiblePeriods = useMemo(
        () => modePeriods.slice(startIdx, endIdx + 1),
        [modePeriods, startIdx, endIdx]
    );

    const [selectedState, setSelectedState] = useState<{
        scopeKey: string;
        key: string | null;
    }>({ scopeKey: sliderScopeKey, key: null });

    const rawSelectedKey =
        selectedState.scopeKey === sliderScopeKey ? selectedState.key : null;
    const selectedKey = useMemo(() => {
        if (!rawSelectedKey) return null;
        return visiblePeriods.some((p) => p.key === rawSelectedKey) ? rawSelectedKey : null;
    }, [rawSelectedKey, visiblePeriods]);

    const selectedSet = useMemo(
        () => (selectedKey ? new Set([selectedKey]) : null),
        [selectedKey]
    );

    const pairedChartData = useMemo(
        () =>
            buildPairedChartRows(visiblePeriods, {
                dataset: displayDataset,
                includeAverage: showAverage && visiblePeriods.length >= 2 && !selectedKey,
                onlySelectedKeys: selectedSet,
            }),
        [visiblePeriods, displayDataset, showAverage, selectedKey, selectedSet]
    );

    const impactSummary = useMemo(
        () => computeActivityImpactSummary(visiblePeriods),
        [visiblePeriods]
    );

    // Formatters
    const formatMonetarySigned = useCallback(
        (val: number | null | undefined, compact = false): string => {
            if (val === null || val === undefined || !Number.isFinite(val)) return '—';
            const abs = Math.abs(val);
            if (abs < 1e-6) return format(0);
            const sign = val > 0 ? '+' : '-';
            if (compact && abs >= 100000) {
                return `${sign}${format(abs, {
                    notation: 'compact',
                    maximumFractionDigits: 1,
                })}`;
            }
            return `${sign}${format(abs, {
                maximumFractionDigits: abs >= 100 ? 0 : 2,
            })}`;
        },
        [format]
    );

    const formatMetricValue = useCallback(
        (val: number | null | undefined, compact = false): string => {
            if (val === null || val === undefined || !Number.isFinite(val)) return '—';
            if (isMonetaryMetric) {
                return formatMonetarySigned(val, compact);
            }
            return formatSignedPercent(val, 1);
        },
        [isMonetaryMetric, formatMonetarySigned]
    );

    // Compute zero-anchored nice Y domain including all visible lines & averages
    const yAxisDomain = useMemo(() => {
        const allSeriesForDomain: SeasonalSeries[] = [...pairedChartData.chartSeries];
        const pushSyntheticAvg = (avg: SeasonalAverageSeries | null) => {
            if (!avg) return;
            const pts = avg.points.map((p) => ({ slot: p.slot, val: p.val, date: '' }));
            const ptMap = new Map<number, SeasonalPoint>();
            for (const pt of pts) ptMap.set(pt.slot, pt);
            allSeriesForDomain.push({
                key: avg.key,
                label: avg.label,
                isCurrent: false,
                points: pts,
                pointMap: ptMap,
                firstSlot: avg.firstSlot,
                finalSlot: avg.finalSlot,
                finalVal: avg.finalVal,
                subReturns: {},
            });
        };
        pushSyntheticAvg(pairedChartData.singleAverage);
        pushSyntheticAvg(pairedChartData.averageYours);
        pushSyntheticAvg(pairedChartData.averageMarket);

        let minVal = Infinity;
        let maxVal = -Infinity;
        for (const s of allSeriesForDomain) {
            for (const pt of s.points) {
                if (Number.isFinite(pt.val)) {
                    if (pt.val < minVal) minVal = pt.val;
                    if (pt.val > maxVal) maxVal = pt.val;
                }
            }
        }
        const rawSpan = Number.isFinite(minVal) && Number.isFinite(maxVal) ? maxVal - minVal : 0;
        const metricHint: SeasonalMetric = isMonetaryMetric ? 'valueDelta' : 'twr';
        return computeNiceYAxisDomain(allSeriesForDomain, null, metricHint, {
            minSpan: isMonetaryMetric ? (rawSpan > 0 ? Math.min(1, rawSpan * 0.25) : 1) : 2,
        });
    }, [pairedChartData, isMonetaryMetric]);

    const hasFractionalYTick = useMemo(
        () => yAxisDomain.ticks.some((t) => Math.abs(t - Math.round(t)) > 1e-6),
        [yAxisDomain.ticks]
    );

    const xAxisDomain = useMemo<[number, number]>(
        () => [0, Math.max(1, displayDataset.maxSlot)],
        [displayDataset.maxSlot]
    );
    const xAxisTicks = useMemo(
        () => displayDataset.xTicks.map((t) => t.slot),
        [displayDataset.xTicks]
    );
    const tickLabelMap = useMemo(() => {
        const map = new Map<number, string>();
        for (const t of displayDataset.xTicks) {
            map.set(t.slot, t.label);
        }
        return map;
    }, [displayDataset.xTicks]);

    const datasetFormatSlot = displayDataset.formatSlot;
    const xAxisTickFormatter = useCallback(
        (slot: number) => tickLabelMap.get(slot) ?? datasetFormatSlot(slot),
        [tickLabelMap, datasetFormatSlot]
    );

    const yAxisDomainTuple = useMemo<[number, number]>(
        () => [yAxisDomain.yMin, yAxisDomain.yMax],
        [yAxisDomain.yMin, yAxisDomain.yMax]
    );

    const yAxisTickFormatter = useCallback(
        (val: number) => {
            if (!Number.isFinite(val)) return '';
            if (isMonetaryMetric) {
                const abs = Math.abs(val);
                if (abs < 1e-6) return format(0, { maximumFractionDigits: 0 });
                const sign = val > 0 ? '+' : '-';
                if (abs >= 10000) {
                    return `${sign}${format(abs, {
                        notation: 'compact',
                        maximumFractionDigits: 1,
                    })}`;
                }
                const maxDigits = abs < 5 ? 2 : hasFractionalYTick && abs < 100 ? 1 : 0;
                return `${sign}${format(abs, {
                    maximumFractionDigits: maxDigits,
                })}`;
            }
            const digits = hasFractionalYTick ? 1 : 0;
            const rounded = Number(val.toFixed(digits));
            const safeVal = Math.abs(rounded) < 1e-9 ? 0 : rounded;
            const sign = safeVal > 0 ? '+' : safeVal < 0 ? '-' : '';
            return `${sign}${Math.abs(safeVal).toFixed(digits)}%`;
        },
        [isMonetaryMetric, format, hasFractionalYTick]
    );

    // Pre-memoized activeDot & chart styling props keyed cleanly outside JSX render callbacks
    const activeDotDefault = useMemo(
        () => ({
            r: 4.5,
            strokeWidth: 2,
            stroke: resolvedTokens.cardBg,
        }),
        [resolvedTokens.cardBg]
    );

    const focusKey = hoveredKey ?? selectedKey;
    const orderedVisiblePeriods = useMemo(() => {
        const filtered = selectedSet
            ? visiblePeriods.filter((p) => selectedSet.has(p.key))
            : visiblePeriods;
        const rank = (p: SymbolSeasonalPeriod) =>
            p.key === focusKey ? 2 : p.isCurrent ? 1 : 0;
        return [...filtered].sort((a, b) => rank(a) - rank(b));
    }, [visiblePeriods, selectedSet, focusKey]);

    // Layout geometry for synchronized right-axis collision-free badges
    const isMobile = chartSize.width > 0 && chartSize.width <= 640;
    const rightMargin = isMobile ? 114 : 172;
    const yAxisWidth = isMobile ? 52 : 66;
    const chartHeight = isMobile ? 290 : 360;
    const plotTop = MARGIN_TOP;
    const plotBottom = chartHeight - MARGIN_BOTTOM - X_AXIS_HEIGHT;
    const plotLeft = MARGIN_LEFT + yAxisWidth;
    const plotRight = Math.max(plotLeft + 40, chartSize.width - rightMargin);

    const chartMargin = useMemo(
        () => ({
            top: MARGIN_TOP,
            right: rightMargin,
            left: MARGIN_LEFT,
            bottom: MARGIN_BOTTOM,
        }),
        [rightMargin]
    );

    const xAxisTickStyle = useMemo(
        () => ({
            fill: resolvedTokens.textSecondary,
            fontSize: 11,
        }),
        [resolvedTokens.textSecondary]
    );

    const xAxisLineStyle = useMemo(
        () => ({ stroke: resolvedTokens.cardBorder }),
        [resolvedTokens.cardBorder]
    );

    const yAxisTickStyle = useMemo(
        () => ({
            fill: resolvedTokens.textSecondary,
            fontSize: 11,
        }),
        [resolvedTokens.textSecondary]
    );

    const tooltipCursor = useMemo(
        () => ({
            stroke: resolvedTokens.textSecondary,
            strokeWidth: 1,
            strokeDasharray: '4 4',
        }),
        [resolvedTokens.textSecondary]
    );

    const badgeLayout = useMemo(() => {
        if (chartSize.width <= 0 || viewMode !== 'chart') {
            return { items: [], hiddenCount: 0 };
        }
        const rangeSpan = yAxisDomain.yMax - yAxisDomain.yMin;
        if (!(rangeSpan > 0)) return { items: [], hiddenCount: 0 };

        const valueToY = (v: number): number =>
            plotBottom - ((v - yAxisDomain.yMin) / rangeSpan) * (plotBottom - plotTop);

        const activePeriodsForBadges = selectedSet
            ? visiblePeriods.filter((p) => selectedSet.has(p.key))
            : visiblePeriods;

        const candidates: BadgeLayoutInput[] = [];
        for (const p of activePeriodsForBadges) {
            if (effectiveMode === 'compare' && effectiveMetric === 'return_pct') {
                const anchorVal = p.yoursFinalVal ?? p.marketFinalVal;
                if (anchorVal === null || !Number.isFinite(anchorVal)) continue;
                candidates.push({
                    key: p.key,
                    label: p.label,
                    valText: formatPairedBadgeVal(p.yoursFinalVal, p.marketFinalVal, isMobile),
                    color: p.color,
                    rawY: valueToY(anchorVal),
                    isCurrent: p.isCurrent,
                });
            } else {
                const activeSer =
                    effectiveMode === 'compare' && effectiveMetric === 'timing_alpha'
                        ? p.alphaSeries
                        : effectiveMode === 'market'
                            ? p.marketSeries
                            : p.yoursSeries;
                if (!activeSer || !Number.isFinite(activeSer.finalVal)) continue;
                candidates.push({
                    key: p.key,
                    label: p.label,
                    valText: formatMetricValue(activeSer.finalVal, true),
                    color: p.color,
                    rawY: valueToY(activeSer.finalVal),
                    isCurrent: p.isCurrent,
                });
            }
        }

        const avgColor = isDark ? '#cbd5e1' : '#475569';
        if (effectiveMode === 'compare' && effectiveMetric === 'return_pct') {
            if (pairedChartData.averageYours && showAverage && !selectedKey) {
                const ay = pairedChartData.averageYours;
                const am = pairedChartData.averageMarket;
                candidates.push({
                    key: AVERAGE_YOURS_SERIES_KEY,
                    label: 'Avg',
                    valText: am
                        ? formatPairedBadgeVal(ay.finalVal, am.finalVal, isMobile)
                        : formatPairedBadgeVal(ay.finalVal, null, true),
                    color: avgColor,
                    rawY: valueToY(ay.finalVal),
                    isCurrent: false,
                });
            }
        } else if (pairedChartData.singleAverage && showAverage && !selectedKey) {
            const avg = pairedChartData.singleAverage;
            candidates.push({
                key: AVERAGE_SERIES_KEY,
                label: 'Avg',
                valText: formatMetricValue(avg.finalVal, true),
                color: avgColor,
                rawY: valueToY(avg.finalVal),
                isCurrent: false,
            });
        }

        const badgeHeight = 20;
        const maxBudget = Math.max(2, Math.floor((plotBottom - plotTop) / (badgeHeight + 2)));
        const budgeted = selectBadgesWithinBudget(candidates, maxBudget, hoveredKey);
        const placed = resolveBadgeCollisions(
            budgeted.items,
            plotTop + 10,
            plotBottom - 10,
            badgeHeight
        );
        return { items: placed, hiddenCount: budgeted.hiddenCount };
    }, [
        chartSize.width,
        viewMode,
        yAxisDomain.yMin,
        yAxisDomain.yMax,
        plotBottom,
        plotTop,
        selectedSet,
        visiblePeriods,
        effectiveMode,
        effectiveMetric,
        isMobile,
        isDark,
        pairedChartData,
        showAverage,
        selectedKey,
        hoveredKey,
        formatMetricValue,
    ]);

    // Map period key -> endpoint slot for ReferenceDot and badge connector lines
    const periodEndpoints = useMemo(() => {
        const list: Array<{
            key: string;
            seriesKey: string;
            slot: number;
            val: number;
            color: string;
            isDashed: boolean;
            isCurrent: boolean;
        }> = [];
        const active = selectedSet
            ? visiblePeriods.filter((p) => selectedSet.has(p.key))
            : visiblePeriods;

        for (const p of active) {
            if (effectiveMode === 'compare' && effectiveMetric === 'return_pct') {
                if (p.yoursSeries) {
                    list.push({
                        key: p.key,
                        seriesKey: p.yoursSeries.key,
                        slot: p.yoursSeries.finalSlot,
                        val: p.yoursSeries.finalVal,
                        color: p.color,
                        isDashed: false,
                        isCurrent: p.isCurrent,
                    });
                }
                if (p.marketSeries) {
                    list.push({
                        key: p.key,
                        seriesKey: p.marketSeries.key,
                        slot: p.marketSeries.finalSlot,
                        val: p.marketSeries.finalVal,
                        color: p.color,
                        isDashed: true,
                        isCurrent: p.isCurrent,
                    });
                }
            } else {
                const ser =
                    effectiveMode === 'compare' && effectiveMetric === 'timing_alpha'
                        ? p.alphaSeries
                        : effectiveMode === 'market'
                            ? p.marketSeries
                            : p.yoursSeries;
                if (ser) {
                    list.push({
                        key: p.key,
                        seriesKey: ser.key,
                        slot: ser.finalSlot,
                        val: ser.finalVal,
                        color: p.color,
                        isDashed: false,
                        isCurrent: p.isCurrent,
                    });
                }
            }
        }
        return list;
    }, [visiblePeriods, selectedSet, effectiveMode, effectiveMetric]);

    const endpointSlotByKey = useMemo(() => {
        const map = new Map<string, number>();
        for (const ep of periodEndpoints) {
            if (!ep.isDashed || !map.has(ep.key)) {
                map.set(ep.key, ep.slot);
            }
        }
        if (pairedChartData.averageYours) {
            map.set(AVERAGE_YOURS_SERIES_KEY, pairedChartData.averageYours.finalSlot);
        }
        if (pairedChartData.singleAverage) {
            map.set(AVERAGE_SERIES_KEY, pairedChartData.singleAverage.finalSlot);
        }
        return map;
    }, [periodEndpoints, pairedChartData]);

    // Heatmap table summary computations
    const tableAnalytics = useMemo(() => {
        const cols: SeasonalTableColumn[] = displayDataset.tableCols;

        if (effectiveMode === 'compare' && effectiveMetric === 'return_pct') {
            const yoursSeries = visiblePeriods
                .map((p) => p.yoursSeries)
                .filter((s): s is SeasonalSeries => s !== null);
            const marketSeries = visiblePeriods
                .map((p) => p.marketSeries)
                .filter((s): s is SeasonalSeries => s !== null);
            const alphaSeries = visiblePeriods
                .map((p) => p.alphaSeries)
                .filter((s): s is SeasonalSeries => s !== null);

            const yoursSummary = computeTableSummaries(yoursSeries, cols);
            const marketSummary = computeTableSummaries(marketSeries, cols);
            const alphaSummary = computeTableSummaries(alphaSeries, cols);

            let maxAbs = 0;
            for (const p of visiblePeriods) {
                for (const v of p.yoursSubPeriodValues) {
                    if (v !== null && Number.isFinite(v)) maxAbs = Math.max(maxAbs, Math.abs(v));
                }
                if (p.yoursReturnPct !== null) maxAbs = Math.max(maxAbs, Math.abs(p.yoursReturnPct));
            }

            return {
                mode: 'paired' as const,
                cols,
                yoursSummary,
                marketSummary,
                alphaSummary,
                singleSummary: null,
                maxAbs,
            };
        }

        const activeSeries =
            effectiveMode === 'compare' && effectiveMetric === 'timing_alpha'
                ? visiblePeriods
                      .map((p) => p.alphaSeries)
                      .filter((s): s is SeasonalSeries => s !== null)
                : effectiveMode === 'market'
                    ? visiblePeriods
                          .map((p) => p.marketSeries)
                          .filter((s): s is SeasonalSeries => s !== null)
                    : visiblePeriods
                          .map((p) => p.yoursSeries)
                          .filter((s): s is SeasonalSeries => s !== null);

        const singleSummary = computeTableSummaries(activeSeries, cols);
        let maxAbs = 0;
        for (const s of activeSeries) {
            for (const val of Object.values(s.subReturns)) {
                if (val !== null && Number.isFinite(val)) maxAbs = Math.max(maxAbs, Math.abs(val));
            }
            if (Number.isFinite(s.finalVal)) maxAbs = Math.max(maxAbs, Math.abs(s.finalVal));
        }

        return {
            mode: 'single' as const,
            cols,
            yoursSummary: null,
            marketSummary: null,
            alphaSummary: null,
            singleSummary,
            maxAbs,
        };
    }, [displayDataset.tableCols, effectiveMode, effectiveMetric, visiblePeriods]);

    const handleModeSwitch = (nextMode: SymbolComparisonMode) => {
        if (!dataset.hasAnyPosition && nextMode !== 'market') return;
        setRequestedMode(nextMode);
        setRequestedMetric((prev) => normalizeSymbolSeasonalMetric(nextMode, prev));
        setHoveredKey(null);
    };

    const handleStartSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const nextStart = Math.min(Number(e.target.value), endIdx);
        setSliderState({
            scopeKey: sliderScopeKey,
            bounds: [Math.max(0, nextStart), endIdx],
        });
    };

    const handleEndSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const nextEnd = Math.max(Number(e.target.value), startIdx);
        setSliderState({
            scopeKey: sliderScopeKey,
            bounds: [startIdx, Math.min(maxIdx, nextEnd)],
        });
    };

    if (loading) {
        return <Skeleton height={380} />;
    }

    if (displayDataset.periods.length === 0) {
        return (
            <div className={styles.emptyState}>
                <p>No historical price data available for {symbol || 'this symbol'}.</p>
            </div>
        );
    }

    const canShowAverage = visiblePeriods.length >= 2 && !selectedKey;
    const isTableMode = viewMode === 'table';
    const avgBtnDisabled = isTableMode || !canShowAverage;

    const sliderStartPct = maxIdx > 0 ? (startIdx / maxIdx) * 100 : 0;
    const sliderEndPct = maxIdx > 0 ? (endIdx / maxIdx) * 100 : 100;

    return (
        <div
            className={`${styles.root} ${isDark ? styles.darkMode : styles.lightMode}`}
            data-testid="symbol-seasonals-chart"
        >
            {/* 1. Controls Toolbar */}
            <div className={styles.toolbar}>
                <div className={styles.toolbarLeft}>
                    <span className={styles.cycleBadge}>{displayDataset.cycleLabel}</span>

                    <div
                        className={styles.segmentedGroup}
                        role="group"
                        aria-label="Comparison perspective"
                    >
                        {(['compare', 'market', 'yours'] as const).map((m) => {
                            const isActive = effectiveMode === m;
                            const isDisabled = !dataset.hasAnyPosition && m !== 'market';
                            const labelText =
                                m === 'compare'
                                    ? 'Compare'
                                    : m === 'market'
                                        ? 'Market'
                                        : 'Yours';
                            const titleText = isDisabled
                                ? 'No portfolio activities recorded for this symbol'
                                : m === 'compare'
                                    ? 'Compare your portfolio position across all accounts vs. absolute symbol market return'
                                    : m === 'market'
                                        ? 'Absolute symbol market history (up to 20 years)'
                                        : 'Your symbol position performance across all accounts';
                            return (
                                <button
                                    key={m}
                                    type="button"
                                    aria-pressed={isActive}
                                    disabled={isDisabled}
                                    title={titleText}
                                    className={`${styles.segmentedBtn} ${
                                        isActive ? styles.segmentedBtnActive : ''
                                    }`}
                                    onClick={() => handleModeSwitch(m)}
                                >
                                    {isActive && (
                                        <SlidingIndicator
                                            layoutId="symbol-seasonals-mode"
                                            className={styles.segmentedPillBg}
                                        />
                                    )}
                                    <span className={styles.btnContent}>{labelText}</span>
                                </button>
                            );
                        })}
                    </div>

                    {effectiveMode === 'compare' && effectiveMetric === 'return_pct' && (
                        <div className={styles.keyStrip} aria-label="Line style key">
                            <span className={styles.keyItem}>
                                <span className={styles.keySolidLine} aria-hidden="true" />
                                <span>Yours (Solid)</span>
                            </span>
                            <span className={styles.keyItem}>
                                <span className={styles.keyDashedLine} aria-hidden="true" />
                                <span>Market (Dashed)</span>
                            </span>
                        </div>
                    )}
                </div>

                <div className={styles.toolbarRight}>
                    <div className={styles.selectWrap}>
                        <select
                            aria-label="Seasonal metric"
                            className={styles.metricSelect}
                            value={effectiveMetric}
                            onChange={(e) =>
                                setRequestedMetric(
                                    normalizeSymbolSeasonalMetric(
                                        effectiveMode,
                                        e.target.value
                                    )
                                )
                            }
                        >
                            {effectiveMode === 'compare' && (
                                <>
                                    <option value="return_pct">Return % (Paired)</option>
                                    <option value="timing_alpha">Timing Alpha Δ (%)</option>
                                </>
                            )}
                            {effectiveMode === 'market' && (
                                <>
                                    <option value="return_pct">Price Return %</option>
                                    <option value="price_change">
                                        Price Change ({displayCurrency})
                                    </option>
                                </>
                            )}
                            {effectiveMode === 'yours' && (
                                <>
                                    <option value="return_pct">Position Return %</option>
                                    <option value="pl">
                                        Profit / Loss ({displayCurrency})
                                    </option>
                                    <option value="net_value">
                                        Value Change ({displayCurrency})
                                    </option>
                                </>
                            )}
                        </select>
                        <ChevronDown
                            size={14}
                            className={styles.selectChevron}
                            aria-hidden="true"
                        />
                    </div>

                    <button
                        type="button"
                        aria-pressed={showAverage && !avgBtnDisabled}
                        disabled={avgBtnDisabled}
                        title={
                            isTableMode
                                ? 'Average row is shown in the table footer'
                                : canShowAverage
                                    ? 'Toggle historical average curve'
                                    : 'Select at least 2 unpinned periods to display an average'
                        }
                        className={styles.avgToggleBtn}
                        onClick={() => setShowAverage((prev) => !prev)}
                    >
                        <span className={styles.avgSwatch} aria-hidden="true" />
                        <span>Average</span>
                    </button>

                    <div
                        className={styles.segmentedGroup}
                        role="group"
                        aria-label="Visualization format"
                    >
                        <button
                            type="button"
                            aria-pressed={viewMode === 'chart'}
                            className={`${styles.segmentedBtn} ${
                                viewMode === 'chart' ? styles.segmentedBtnActive : ''
                            }`}
                            onClick={() => setViewMode('chart')}
                        >
                            {viewMode === 'chart' && (
                                <SlidingIndicator
                                    layoutId="symbol-seasonals-view"
                                    className={styles.segmentedPillBg}
                                />
                            )}
                            <span className={styles.btnContent}>
                                <TrendingUp size={14} aria-hidden="true" />
                                <span>Chart</span>
                            </span>
                        </button>
                        <button
                            type="button"
                            aria-pressed={viewMode === 'table'}
                            className={`${styles.segmentedBtn} ${
                                viewMode === 'table' ? styles.segmentedBtnActive : ''
                            }`}
                            onClick={() => setViewMode('table')}
                        >
                            {viewMode === 'table' && (
                                <SlidingIndicator
                                    layoutId="symbol-seasonals-view"
                                    className={styles.segmentedPillBg}
                                />
                            )}
                            <span className={styles.btnContent}>
                                <Table2 size={14} aria-hidden="true" />
                                <span>Table</span>
                            </span>
                        </button>
                    </div>
                </div>
            </div>

            {!dataset.hasAnyPosition && (
                <div className={styles.infoBanner}>
                    <span>
                        Showing absolute <strong>{symbol || 'symbol'}</strong> market history.
                        Add transactions to unlock Yours vs. Market timing impact comparisons.
                    </span>
                </div>
            )}

            {/* 2. Activity Impact Summary Strip */}
            {dataset.hasAnyPosition && effectiveMode !== 'market' && (
                <div className={styles.impactGrid} aria-label="Buy and sell activity impact summary">
                    <div className={styles.impactCard}>
                        <span className={styles.impactLabel}>
                            <span className={styles.keyDashedLine} aria-hidden="true" />
                            <span>Absolute Symbol Avg</span>
                        </span>
                        <span
                            className={`${styles.impactValue} ${
                                (impactSummary.avgMarketReturn ?? 0) > 0
                                    ? styles.positiveText
                                    : (impactSummary.avgMarketReturn ?? 0) < 0
                                        ? styles.negativeText
                                        : styles.neutralText
                            }`}
                        >
                            {formatSignedPercent(impactSummary.avgMarketReturn)}
                        </span>
                        <span className={styles.impactSub}>
                            Across {impactSummary.comparablePeriodCount}{' '}
                            {impactSummary.comparablePeriodCount === 1 ? 'period' : 'periods'}
                        </span>
                    </div>

                    <div className={styles.impactCard}>
                        <span className={styles.impactLabel}>
                            <span className={styles.keySolidLine} aria-hidden="true" />
                            <span>Your Position Avg (All Accounts)</span>
                        </span>
                        <span
                            className={`${styles.impactValue} ${
                                (impactSummary.avgYoursReturn ?? 0) > 0
                                    ? styles.positiveText
                                    : (impactSummary.avgYoursReturn ?? 0) < 0
                                        ? styles.negativeText
                                        : styles.neutralText
                            }`}
                        >
                            {formatSignedPercent(impactSummary.avgYoursReturn)}
                        </span>
                        <span className={styles.impactSub}>
                            Mean return per period (peak-capital basis)
                        </span>
                    </div>

                    <div className={styles.impactCard}>
                        <span className={styles.impactLabel}>
                            <span>Buy/Sell Timing Impact</span>
                        </span>
                        <span
                            className={`${styles.impactValue} ${
                                (impactSummary.avgTimingAlpha ?? 0) > 0
                                    ? styles.positiveText
                                    : (impactSummary.avgTimingAlpha ?? 0) < 0
                                        ? styles.negativeText
                                        : styles.neutralText
                            }`}
                        >
                            {formatSignedPercent(impactSummary.avgTimingAlpha)}
                        </span>
                        <span className={styles.impactSub}>
                            {impactSummary.comparablePeriodCount > 0
                                ? `Beat market in ${impactSummary.positiveAlphaCount} of ${impactSummary.comparablePeriodCount}`
                                : 'No comparable periods'}
                        </span>
                    </div>

                    <div className={styles.impactCard}>
                        <span className={styles.impactLabel}>
                            <span>Window Total P/L</span>
                        </span>
                        <span
                            className={`${styles.impactValue} ${
                                impactSummary.netPeriodPL > 0
                                    ? styles.positiveText
                                    : impactSummary.netPeriodPL < 0
                                        ? styles.negativeText
                                        : styles.neutralText
                            }`}
                        >
                            {formatMonetarySigned(
                                convert(impactSummary.netPeriodPL, assetCurrency)
                            )}
                        </span>
                        <span className={styles.impactSub}>
                            {impactSummary.totalDividends > 0
                                ? `Includes ${format(
                                      convert(impactSummary.totalDividends, assetCurrency)
                                  )} dividends`
                                : 'Realized + unrealized + dividends'}
                        </span>
                    </div>
                </div>
            )}

            {/* 3. Dual-Thumb Period Range Slider */}
            {modePeriods.length > 1 && (
                <div className={styles.sliderSection}>
                    <div className={styles.sliderHeader}>
                        <span>
                            {effectiveMode === 'market' ? 'Market Window' : 'Held Window'}
                        </span>
                        <span className={styles.sliderWindowLabel}>
                            {visiblePeriods[0]?.label} –{' '}
                            {visiblePeriods[visiblePeriods.length - 1]?.label} ({visiblePeriods.length}{' '}
                            of {modePeriods.length})
                        </span>
                    </div>
                    <div className={styles.dualSliderContainer}>
                        <div className={styles.sliderTrackBg} />
                        <div
                            className={styles.sliderRangeActive}
                            style={{
                                left: `${sliderStartPct}%`,
                                width: `${Math.max(0, sliderEndPct - sliderStartPct)}%`,
                            }}
                        />
                        <input
                            type="range"
                            min={0}
                            max={maxIdx}
                            step={1}
                            value={startIdx}
                            aria-label="Start seasonal period"
                            aria-valuetext={modePeriods[startIdx]?.label ?? ''}
                            className={styles.thumbInput}
                            style={{ zIndex: startIdx === endIdx && startIdx > 0 ? 4 : 3 }}
                            onChange={handleStartSliderChange}
                        />
                        <input
                            type="range"
                            min={0}
                            max={maxIdx}
                            step={1}
                            value={endIdx}
                            aria-label="End seasonal period"
                            aria-valuetext={modePeriods[endIdx]?.label ?? ''}
                            className={styles.thumbInput}
                            style={{ zIndex: 3 }}
                            onChange={handleEndSliderChange}
                        />
                    </div>
                </div>
            )}

            {/* 4. Main Chart or Table */}
            {viewMode === 'chart' ? (
                <div className={styles.chartWrap} ref={chartContainerRef}>
                    <ResponsiveContainer width="100%" height={chartHeight}>
                        <LineChart
                            data={pairedChartData.rows}
                            margin={chartMargin}
                        >
                            <CartesianGrid
                                strokeDasharray="3 3"
                                vertical={false}
                                stroke={resolvedTokens.cardBorder}
                                strokeOpacity={0.45}
                            />

                            {displayDataset.xDividers.map((divSlot) => (
                                <ReferenceLine
                                    key={`div-${divSlot}`}
                                    x={divSlot}
                                    stroke={resolvedTokens.cardBorder}
                                    strokeDasharray="2 3"
                                    strokeOpacity={0.5}
                                />
                            ))}

                            <ReferenceLine
                                y={0}
                                stroke={resolvedTokens.textSecondary}
                                strokeOpacity={0.6}
                                strokeWidth={1}
                            />

                            <XAxis
                                dataKey="slot"
                                type="number"
                                domain={xAxisDomain}
                                ticks={xAxisTicks}
                                tickFormatter={xAxisTickFormatter}
                                height={X_AXIS_HEIGHT}
                                tick={xAxisTickStyle}
                                axisLine={xAxisLineStyle}
                                tickLine={false}
                                allowDataOverflow={false}
                            />

                            <YAxis
                                width={yAxisWidth}
                                domain={yAxisDomainTuple}
                                ticks={yAxisDomain.ticks}
                                tickFormatter={yAxisTickFormatter}
                                padding={Y_AXIS_PADDING}
                                tick={yAxisTickStyle}
                                axisLine={false}
                                tickLine={false}
                            />

                            <Tooltip
                                content={
                                    <SymbolSeasonalTooltip
                                        datasetMode={effectiveMode}
                                        datasetMetric={effectiveMetric}
                                        visiblePeriods={visiblePeriods}
                                        hoveredKey={hoveredKey}
                                        averageYours={pairedChartData.averageYours}
                                        averageMarket={pairedChartData.averageMarket}
                                        singleAverage={pairedChartData.singleAverage}
                                        formatSlot={displayDataset.formatSlot}
                                        formatMetricVal={formatMetricValue}
                                        isDark={isDark}
                                    />
                                }
                                wrapperStyle={TOOLTIP_WRAPPER_STYLE}
                                cursor={tooltipCursor}
                            />

                            {/* Market & Single Series Lines (non-focused -> current -> focused) */}
                            {orderedVisiblePeriods.map((p) => {
                                const isFocused = focusKey === p.key;
                                const isDimmed = Boolean(focusKey && focusKey !== p.key);

                                if (
                                    effectiveMode === 'compare' &&
                                    effectiveMetric === 'return_pct'
                                ) {
                                    return (
                                        <React.Fragment key={p.key}>
                                            {p.marketSeries && (
                                                <Line
                                                    type="monotone"
                                                    dataKey={p.marketSeries.key}
                                                    name={`${p.label} Market`}
                                                    stroke={p.color}
                                                    strokeWidth={
                                                        isFocused
                                                            ? 2.2
                                                            : p.isCurrent
                                                                ? 1.9
                                                                : 1.4
                                                    }
                                                    strokeDasharray="5 4"
                                                    strokeOpacity={
                                                        isDimmed
                                                            ? 0.16
                                                            : isFocused
                                                                ? 0.95
                                                                : 0.72
                                                    }
                                                    dot={false}
                                                    activeDot={isDimmed ? false : activeDotDefault}
                                                    connectNulls={false}
                                                    isAnimationActive={chartAnimationActive}
                                                    animationDuration={CHART_ANIMATION_DURATION}
                                                />
                                            )}
                                            {p.yoursSeries && (
                                                <Line
                                                    type="monotone"
                                                    dataKey={p.yoursSeries.key}
                                                    name={`${p.label} Yours`}
                                                    stroke={p.color}
                                                    strokeWidth={
                                                        isFocused
                                                            ? 3
                                                            : p.isCurrent
                                                                ? 2.6
                                                                : 1.9
                                                    }
                                                    strokeOpacity={isDimmed ? 0.18 : 1}
                                                    dot={false}
                                                    activeDot={isDimmed ? false : activeDotDefault}
                                                    connectNulls={false}
                                                    isAnimationActive={chartAnimationActive}
                                                    animationDuration={CHART_ANIMATION_DURATION}
                                                />
                                            )}
                                        </React.Fragment>
                                    );
                                }

                                const ser =
                                    effectiveMode === 'compare' &&
                                    effectiveMetric === 'timing_alpha'
                                        ? p.alphaSeries
                                        : effectiveMode === 'market'
                                            ? p.marketSeries
                                            : p.yoursSeries;
                                if (!ser) return null;

                                return (
                                    <Line
                                        key={ser.key}
                                        type="monotone"
                                        dataKey={ser.key}
                                        name={p.label}
                                        stroke={p.color}
                                        strokeWidth={
                                            isFocused ? 3 : p.isCurrent ? 2.5 : 1.75
                                        }
                                        strokeOpacity={isDimmed ? 0.18 : 1}
                                        dot={false}
                                        activeDot={isDimmed ? false : activeDotDefault}
                                        connectNulls={false}
                                        isAnimationActive={chartAnimationActive}
                                        animationDuration={CHART_ANIMATION_DURATION}
                                    />
                                );
                            })}

                            {/* Average Curves */}
                            {pairedChartData.averageMarket && showAverage && !selectedKey && (
                                <Line
                                    type="monotone"
                                    dataKey={AVERAGE_MARKET_SERIES_KEY}
                                    name="Avg Market"
                                    stroke={isDark ? '#94a3b8' : '#64748b'}
                                    strokeWidth={1.6}
                                    strokeDasharray="4 4"
                                    strokeOpacity={hoveredKey ? 0.35 : 0.85}
                                    dot={false}
                                    activeDot={activeDotDefault}
                                    connectNulls={false}
                                    isAnimationActive={false}
                                />
                            )}
                            {pairedChartData.averageYours && showAverage && !selectedKey && (
                                <Line
                                    type="monotone"
                                    dataKey={AVERAGE_YOURS_SERIES_KEY}
                                    name="Avg Yours"
                                    stroke={isDark ? '#e2e8f0' : '#334155'}
                                    strokeWidth={2}
                                    strokeDasharray="6 3"
                                    strokeOpacity={hoveredKey ? 0.45 : 0.95}
                                    dot={false}
                                    activeDot={activeDotDefault}
                                    connectNulls={false}
                                    isAnimationActive={false}
                                />
                            )}
                            {pairedChartData.singleAverage && showAverage && !selectedKey && (
                                <Line
                                    type="monotone"
                                    dataKey={AVERAGE_SERIES_KEY}
                                    name={pairedChartData.singleAverage.label}
                                    stroke={isDark ? '#cbd5e1' : '#334155'}
                                    strokeWidth={2}
                                    strokeDasharray="6 3"
                                    strokeOpacity={hoveredKey ? 0.4 : 0.95}
                                    dot={false}
                                    activeDot={activeDotDefault}
                                    connectNulls={false}
                                    isAnimationActive={false}
                                />
                            )}

                            {/* Endpoint Markers (rendered via ReferenceDot so hover never resets Line animation) */}
                            {periodEndpoints.map((ep) => {
                                const isDimmed = Boolean(focusKey && focusKey !== ep.key);
                                return (
                                    <ReferenceDot
                                        key={`ep-${ep.seriesKey}`}
                                        x={ep.slot}
                                        y={ep.val}
                                        r={ep.isDashed ? 3 : ep.isCurrent ? 4.5 : 3.5}
                                        fill={
                                            ep.isDashed
                                                ? resolvedTokens.cardBg
                                                : ep.color
                                        }
                                        stroke={ep.color}
                                        strokeWidth={ep.isDashed ? 1.8 : 1.5}
                                        fillOpacity={isDimmed ? 0.2 : 1}
                                        strokeOpacity={isDimmed ? 0.2 : 1}
                                        ifOverflow="visible"
                                    />
                                );
                            })}
                        </LineChart>
                    </ResponsiveContainer>

                    {/* Right-Axis Connector Lines + Non-Overlapping HTML Badge Rail */}
                    {badgeLayout.items.length > 0 && chartSize.width > 0 && (
                        <>
                            <svg
                                className={styles.badgeOverlaySvg}
                                viewBox={`0 0 ${chartSize.width} ${chartHeight}`}
                                aria-hidden="true"
                            >
                                {badgeLayout.items.map((item) => {
                                    const isAvgBadge =
                                        item.key === AVERAGE_SERIES_KEY ||
                                        item.key === AVERAGE_YOURS_SERIES_KEY;
                                    const focusKey = hoveredKey ?? selectedKey;
                                    const isDimmed = Boolean(
                                        focusKey && !isAvgBadge && focusKey !== item.key
                                    );
                                    const endpointSlot =
                                        endpointSlotByKey.get(item.key) ?? displayDataset.maxSlot;
                                    const slotFrac =
                                        displayDataset.maxSlot > 0
                                            ? endpointSlot / displayDataset.maxSlot
                                            : 1;
                                    const endX = plotLeft + slotFrac * (plotRight - plotLeft);
                                    const lineEndX = plotRight + 6;

                                    return (
                                        <line
                                            key={`conn-${item.key}`}
                                            x1={endX}
                                            y1={item.rawY}
                                            x2={lineEndX}
                                            y2={item.y}
                                            stroke={item.color}
                                            strokeOpacity={isDimmed ? 0.14 : 0.55}
                                            strokeDasharray="2 2"
                                            strokeWidth={1}
                                        />
                                    );
                                })}
                            </svg>
                            <div
                                className={styles.badgeRail}
                                style={{ width: rightMargin }}
                                aria-hidden="true"
                            >
                                {badgeLayout.items.map((item) => {
                                    const isAvgBadge =
                                        item.key === AVERAGE_SERIES_KEY ||
                                        item.key === AVERAGE_YOURS_SERIES_KEY;
                                    const focusKey = hoveredKey ?? selectedKey;
                                    const isDimmed = Boolean(
                                        focusKey && !isAvgBadge && focusKey !== item.key
                                    );
                                    const textColor = pickContrastingText(item.color);
                                    const pillTitle = `${item.label}: ${item.valText}`;

                                    if (isAvgBadge) {
                                        return (
                                            <div
                                                key={`badge-${item.key}`}
                                                className={styles.badgePill}
                                                title={pillTitle}
                                                style={{
                                                    top: item.y - 10,
                                                    backgroundColor: item.color,
                                                    color: textColor,
                                                    fontWeight: 600,
                                                    opacity: isDimmed ? 0.65 : 1,
                                                    cursor: 'default',
                                                }}
                                            >
                                                <span className={styles.badgePillLabel}>
                                                    {item.label}
                                                </span>
                                                <span className={styles.badgePillVal}>
                                                    {item.valText}
                                                </span>
                                            </div>
                                        );
                                    }

                                    return (
                                        <button
                                            key={`badge-${item.key}`}
                                            type="button"
                                            tabIndex={-1}
                                            className={styles.badgePill}
                                            title={pillTitle}
                                            style={{
                                                top: item.y - 10,
                                                backgroundColor: item.color,
                                                color: textColor,
                                                fontWeight: item.isCurrent ? 700 : 600,
                                                opacity: isDimmed ? 0.55 : 1,
                                            }}
                                            onMouseEnter={() => setHoveredKey(item.key)}
                                            onMouseLeave={() => setHoveredKey(null)}
                                            onClick={() =>
                                                setSelectedState((prev) => ({
                                                    scopeKey: sliderScopeKey,
                                                    key:
                                                        prev.scopeKey === sliderScopeKey &&
                                                        prev.key === item.key
                                                            ? null
                                                            : item.key,
                                                }))
                                            }
                                        >
                                            <span className={styles.badgePillLabel}>
                                                {item.label}
                                            </span>
                                            <span className={styles.badgePillVal}>
                                                {item.valText}
                                            </span>
                                        </button>
                                    );
                                })}
                                {badgeLayout.hiddenCount > 0 && (
                                    <span
                                        className={styles.badgeMoreLabel}
                                        style={{ top: plotBottom + 2 }}
                                    >
                                        +{badgeLayout.hiddenCount} more
                                    </span>
                                )}
                            </div>
                        </>
                    )}
                </div>
            ) : (
                /* 5. Heatmap Table View */
                <div className={styles.tableWrapper}>
                    <div
                        className={styles.tableScroll}
                        tabIndex={0}
                        role="region"
                        aria-label={`${symbol || 'Symbol'} seasonal returns table`}
                    >
                        <table className={styles.table}>
                            <thead>
                                <tr>
                                    <th scope="col" className={styles.stickyCol}>Period</th>
                                    {tableAnalytics.cols.map((col) => (
                                        <th scope="col" key={col.id}>{col.label}</th>
                                    ))}
                                    <th scope="col" className={styles.totalCol}>
                                        {effectiveMode === 'compare' &&
                                        effectiveMetric === 'return_pct'
                                            ? 'Total (Y / M / Δ)'
                                            : 'Total'}
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {visiblePeriods.map((p) => {
                                    if (
                                        tableAnalytics.mode === 'paired' &&
                                        effectiveMode === 'compare' &&
                                        effectiveMetric === 'return_pct'
                                    ) {
                                        const yTotalCls =
                                            p.yoursReturnPct === null
                                                ? styles.neutralText
                                                : p.yoursReturnPct > 1e-6
                                                    ? styles.positiveText
                                                    : p.yoursReturnPct < -1e-6
                                                        ? styles.negativeText
                                                        : styles.neutralText;
                                        const alphaCls =
                                            p.timingAlphaPct === null
                                                ? styles.neutralText
                                                : p.timingAlphaPct > 1e-6
                                                    ? styles.positiveText
                                                    : p.timingAlphaPct < -1e-6
                                                        ? styles.negativeText
                                                        : styles.neutralText;
                                        return (
                                            <tr key={p.key}>
                                                <th scope="row" className={styles.stickyCol}>
                                                    <span
                                                        className={styles.tooltipRowLabel}
                                                    >
                                                        <span
                                                            className={styles.tooltipDot}
                                                            style={{
                                                                backgroundColor: p.color,
                                                            }}
                                                        />
                                                        <span>{p.label}</span>
                                                    </span>
                                                </th>
                                                {tableAnalytics.cols.map((col) => {
                                                    const ySub =
                                                        p.yoursSubPeriodValues[col.id] ?? null;
                                                    const mSub =
                                                        p.marketSubPeriodValues[col.id] ?? null;
                                                    const yCls =
                                                        ySub === null
                                                            ? styles.neutralText
                                                            : ySub > 0
                                                                ? styles.positiveText
                                                                : ySub < 0
                                                                    ? styles.negativeText
                                                                    : styles.neutralText;
                                                    return (
                                                        <td
                                                            key={col.id}
                                                            style={getHeatmapCellStyle(
                                                                ySub,
                                                                tableAnalytics.maxAbs,
                                                                isDark
                                                            )}
                                                        >
                                                            {ySub !== null || mSub !== null ? (
                                                                <div className={styles.pairedCell}>
                                                                    <span
                                                                        className={`${styles.pairedYours} ${yCls}`}
                                                                    >
                                                                        {formatSignedPercent(ySub)}
                                                                    </span>
                                                                    <span className={styles.pairedMkt}>
                                                                        M {formatSignedPercent(mSub)}
                                                                    </span>
                                                                </div>
                                                            ) : (
                                                                <span className={styles.neutralText}>
                                                                    —
                                                                </span>
                                                            )}
                                                        </td>
                                                    );
                                                })}
                                                <td
                                                    className={styles.totalCol}
                                                    style={getHeatmapCellStyle(
                                                        p.yoursReturnPct,
                                                        tableAnalytics.maxAbs,
                                                        isDark
                                                    )}
                                                >
                                                    <div className={styles.pairedCell}>
                                                        <span
                                                            className={`${styles.pairedYours} ${yTotalCls}`}
                                                        >
                                                            {formatSignedPercent(p.yoursReturnPct)}
                                                        </span>
                                                        <span className={styles.pairedMkt}>
                                                            M {formatSignedPercent(p.marketReturnPct)}
                                                        </span>
                                                        {p.timingAlphaPct !== null && (
                                                            <span
                                                                className={`${styles.alphaMiniPill} ${alphaCls}`}
                                                                style={{
                                                                    backgroundColor:
                                                                        p.timingAlphaPct > 1e-6
                                                                            ? 'var(--sym-positive-bg)'
                                                                            : p.timingAlphaPct < -1e-6
                                                                                ? 'var(--sym-negative-bg)'
                                                                                : 'rgba(148, 163, 184, 0.14)',
                                                                }}
                                                            >
                                                                Δ{' '}
                                                                {formatSignedPercent(
                                                                    p.timingAlphaPct
                                                                )}
                                                            </span>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    }

                                    const activeSer =
                                        effectiveMode === 'compare' &&
                                        effectiveMetric === 'timing_alpha'
                                            ? p.alphaSeries
                                            : effectiveMode === 'market'
                                                ? p.marketSeries
                                                : p.yoursSeries;
                                    if (!activeSer) return null;

                                    const totalCls =
                                        activeSer.finalVal > 0
                                            ? styles.positiveText
                                            : activeSer.finalVal < 0
                                                ? styles.negativeText
                                                : styles.neutralText;

                                    return (
                                        <tr key={p.key}>
                                            <th scope="row" className={styles.stickyCol}>
                                                <span className={styles.tooltipRowLabel}>
                                                    <span
                                                        className={styles.tooltipDot}
                                                        style={{ backgroundColor: p.color }}
                                                    />
                                                    <span>{p.label}</span>
                                                </span>
                                            </th>
                                            {tableAnalytics.cols.map((col) => {
                                                const v = activeSer.subReturns[col.id] ?? null;
                                                const cls =
                                                    v === null
                                                        ? styles.neutralText
                                                        : v > 0
                                                            ? styles.positiveText
                                                            : v < 0
                                                                ? styles.negativeText
                                                                : styles.neutralText;
                                                return (
                                                    <td
                                                        key={col.id}
                                                        className={cls}
                                                        style={getHeatmapCellStyle(
                                                            v,
                                                            tableAnalytics.maxAbs,
                                                            isDark
                                                        )}
                                                    >
                                                        {formatMetricValue(v, true)}
                                                    </td>
                                                );
                                            })}
                                            <td
                                                className={`${styles.totalCol} ${totalCls}`}
                                                style={getHeatmapCellStyle(
                                                    activeSer.finalVal,
                                                    tableAnalytics.maxAbs,
                                                    isDark
                                                )}
                                            >
                                                {formatMetricValue(activeSer.finalVal, true)}
                                            </td>
                                        </tr>
                                    );
                                })}

                                {/* Summary Footer Rows */}
                                {tableAnalytics.mode === 'paired' &&
                                tableAnalytics.yoursSummary &&
                                tableAnalytics.marketSummary &&
                                tableAnalytics.alphaSummary ? (
                                    <>
                                        <tr className={styles.summaryRow}>
                                            <th scope="row" className={styles.stickyCol}>Your Avg</th>
                                            {tableAnalytics.cols.map((col) => {
                                                const val =
                                                    tableAnalytics.yoursSummary!.byColumn[col.id]
                                                        ?.average ?? null;
                                                return (
                                                    <td key={col.id}>
                                                        {formatSignedPercent(val)}
                                                    </td>
                                                );
                                            })}
                                            <td className={styles.totalCol}>
                                                {formatSignedPercent(
                                                    tableAnalytics.yoursSummary.total.average
                                                )}
                                            </td>
                                        </tr>
                                        <tr className={styles.summaryRow}>
                                            <th scope="row" className={styles.stickyCol}>Market Avg</th>
                                            {tableAnalytics.cols.map((col) => {
                                                const val =
                                                    tableAnalytics.marketSummary!.byColumn[col.id]
                                                        ?.average ?? null;
                                                return (
                                                    <td key={col.id} className={styles.neutralText}>
                                                        {formatSignedPercent(val)}
                                                    </td>
                                                );
                                            })}
                                            <td className={`${styles.totalCol} ${styles.neutralText}`}>
                                                {formatSignedPercent(
                                                    tableAnalytics.marketSummary.total.average
                                                )}
                                            </td>
                                        </tr>
                                        <tr className={styles.summaryRow}>
                                            <th scope="row" className={styles.stickyCol}>Beat Market</th>
                                            {tableAnalytics.cols.map((col) => {
                                                const rate =
                                                    tableAnalytics.alphaSummary!.byColumn[col.id]
                                                        ?.winRate ?? null;
                                                return (
                                                    <td key={col.id}>
                                                        {rate !== null
                                                            ? `${Math.round(rate)}%`
                                                            : '—'}
                                                    </td>
                                                );
                                            })}
                                            <td className={styles.totalCol}>
                                                {tableAnalytics.alphaSummary.total.winRate !== null
                                                    ? `${Math.round(
                                                          tableAnalytics.alphaSummary.total.winRate
                                                      )}%`
                                                    : '—'}
                                            </td>
                                        </tr>
                                    </>
                                ) : (
                                    tableAnalytics.singleSummary && (
                                        <>
                                            <tr className={styles.summaryRow}>
                                                <th scope="row" className={styles.stickyCol}>
                                                    {effectiveMetric === 'timing_alpha'
                                                        ? 'Avg Δ'
                                                        : 'Average'}
                                                </th>
                                                {tableAnalytics.cols.map((col) => (
                                                    <td key={col.id}>
                                                        {formatMetricValue(
                                                            tableAnalytics.singleSummary!.byColumn[
                                                                col.id
                                                            ]?.average ?? null,
                                                            true
                                                        )}
                                                    </td>
                                                ))}
                                                <td className={styles.totalCol}>
                                                    {formatMetricValue(
                                                        tableAnalytics.singleSummary.total.average,
                                                        true
                                                    )}
                                                </td>
                                            </tr>
                                            <tr className={styles.summaryRow}>
                                                <th scope="row" className={styles.stickyCol}>
                                                    {effectiveMetric === 'timing_alpha'
                                                        ? 'Beat Market %'
                                                        : 'Win Rate'}
                                                </th>
                                                {tableAnalytics.cols.map((col) => {
                                                    const wr =
                                                        tableAnalytics.singleSummary!.byColumn[
                                                            col.id
                                                        ]?.winRate ?? null;
                                                    return (
                                                        <td key={col.id}>
                                                            {wr !== null
                                                                ? `${Math.round(wr)}%`
                                                                : '—'}
                                                        </td>
                                                    );
                                                })}
                                                <td className={styles.totalCol}>
                                                    {tableAnalytics.singleSummary.total.winRate !==
                                                    null
                                                        ? `${Math.round(
                                                              tableAnalytics.singleSummary.total
                                                                  .winRate
                                                          )}%`
                                                        : '—'}
                                                </td>
                                            </tr>
                                        </>
                                    )
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* 6. Interactive Legend Pills */}
            <div className={styles.legendRow} aria-label="Seasonal periods legend">
                {visiblePeriods.map((p) => {
                    const isPinned = selectedKey === p.key;
                    const isDimmed = Boolean(selectedKey && !isPinned);
                    const subSummary =
                        effectiveMode === 'compare' && effectiveMetric === 'return_pct'
                            ? `${formatSignedPercent(p.yoursReturnPct)} vs ${formatSignedPercent(
                                  p.marketReturnPct
                              )}`
                            : effectiveMode === 'compare' && effectiveMetric === 'timing_alpha'
                                ? formatSignedPercent(p.timingAlphaPct)
                                : formatMetricValue(
                                      effectiveMode === 'market'
                                          ? p.marketFinalVal
                                          : p.yoursFinalVal,
                                      true
                                  );

                    return (
                        <button
                            key={p.key}
                            type="button"
                            aria-pressed={isPinned}
                            title={
                                isPinned
                                    ? `Click to unpin ${p.label} and show all periods`
                                    : `Click to isolate ${p.label}`
                            }
                            className={`${styles.legendPill} ${
                                isPinned ? styles.legendPillActive : ''
                            } ${isDimmed ? styles.legendPillDimmed : ''}`}
                            onMouseEnter={() => setHoveredKey(p.key)}
                            onMouseLeave={() => setHoveredKey(null)}
                            onFocus={() => setHoveredKey(p.key)}
                            onBlur={() => setHoveredKey(null)}
                            onClick={() =>
                                setSelectedState((prev) => ({
                                    scopeKey: sliderScopeKey,
                                    key:
                                        prev.scopeKey === sliderScopeKey && prev.key === p.key
                                            ? null
                                            : p.key,
                                }))
                            }
                        >
                            <span
                                className={styles.legendSwatch}
                                style={{ backgroundColor: p.color }}
                                aria-hidden="true"
                            />
                            <span>{p.label}</span>
                            <span className={`${styles.legendSubMetric} ${styles.neutralText}`}>
                                {subSummary}
                            </span>
                        </button>
                    );
                })}
                {selectedKey && (
                    <button
                        type="button"
                        className={styles.legendClearBtn}
                        onClick={() =>
                            setSelectedState({ scopeKey: sliderScopeKey, key: null })
                        }
                    >
                        Show all
                    </button>
                )}
            </div>
        </div>
    );
}
