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
    buildChartRows,
    computeAverageSeries,
    computeNiceYAxisDomain,
    computeTableSummaries,
    getDefaultSliderRange,
    getSeriesColor,
    resolveBadgeCollisions,
    selectBadgesWithinBudget,
    type BadgeLayoutInput,
    type SeasonalDataset,
    type SeasonalMetric,
    type SeasonalSeries,
} from '@/lib/seasonals';
import { SlidingIndicator } from './MotionPrimitives';
import Skeleton from './Skeleton';
import styles from './SeasonalsChart.module.css';

export type SeasonalViewMode = 'chart' | 'table';

interface SeasonalsToolbarProps {
    cycleLabel: string;
    seriesCount: number;
    viewMode: SeasonalViewMode;
    onViewModeChange: (mode: SeasonalViewMode) => void;
    metric: SeasonalMetric;
    onMetricChange: (metric: SeasonalMetric) => void;
    showAverage: boolean;
    onToggleAverage: () => void;
    currency: string;
}

export function SeasonalsToolbar({
    cycleLabel,
    seriesCount,
    viewMode,
    onViewModeChange,
    metric,
    onMetricChange,
    showAverage,
    onToggleAverage,
    currency,
}: SeasonalsToolbarProps) {
    const canShowAverage = seriesCount >= 2;
    const isTableMode = viewMode === 'table';
    const averageDisabled = isTableMode || !canShowAverage;

    return (
        <div className={styles.toolbar}>
            <span className={styles.cycleBadge}>{cycleLabel}</span>

            <div className={styles.segmentedGroup} role="group" aria-label="Seasonals view mode">
                <button
                    type="button"
                    aria-pressed={viewMode === 'chart'}
                    aria-label="Chart view"
                    title="Line chart view"
                    className={`${styles.segmentedBtn} ${viewMode === 'chart' ? styles.segmentedBtnActive : ''}`}
                    onClick={() => onViewModeChange('chart')}
                >
                    {viewMode === 'chart' && (
                        <SlidingIndicator
                            layoutId="seasonals-view-mode"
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
                    aria-label="Table view"
                    title="Returns heatmap table"
                    className={`${styles.segmentedBtn} ${viewMode === 'table' ? styles.segmentedBtnActive : ''}`}
                    onClick={() => onViewModeChange('table')}
                >
                    {viewMode === 'table' && (
                        <SlidingIndicator
                            layoutId="seasonals-view-mode"
                            className={styles.segmentedPillBg}
                        />
                    )}
                    <span className={styles.btnContent}>
                        <Table2 size={14} aria-hidden="true" />
                        <span>Table</span>
                    </span>
                </button>
            </div>

            <button
                type="button"
                aria-pressed={showAverage && !averageDisabled}
                disabled={averageDisabled}
                title={
                    isTableMode
                        ? 'Average is always included in the table footer'
                        : canShowAverage
                            ? 'Toggle historical average curve'
                            : 'Needs at least 2 periods to compute an average'
                }
                className={`${styles.avgToggle} ${showAverage && !averageDisabled ? styles.avgToggleActive : ''}`}
                onClick={onToggleAverage}
            >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="3 2" strokeLinecap="round" aria-hidden="true">
                    <path d="M3 16c4-8 8-2 12-7s4-2 6-3" />
                </svg>
                <span>Average</span>
            </button>

            <div className={styles.selectWrap}>
                <select
                    aria-label="Seasonals comparison metric"
                    className={styles.metricSelect}
                    value={metric}
                    onChange={(e) => onMetricChange(e.target.value as SeasonalMetric)}
                >
                    <option value="twr">Return % (TWR)</option>
                    <option value="valuePct">Value Growth %</option>
                    <option value="valueDelta">Value Change ({currency})</option>
                </select>
                <ChevronDown size={14} className={styles.selectChevron} aria-hidden="true" />
            </div>
        </div>
    );
}

interface ColoredSeries extends SeasonalSeries {
    color: string;
}

interface SeasonalsChartProps {
    dataset: SeasonalDataset;
    range: string;
    loading: boolean;
    hasEvolutionData: boolean;
    viewMode: SeasonalViewMode;
    metric: SeasonalMetric;
    showAverage: boolean;
}

const CHART_MARGIN = { top: 14, right: 6, bottom: 8, left: 4 } as const;
const Y_AXIS_PADDING = { top: 0, bottom: 0 } as const;
const X_AXIS_HEIGHT = 28;
const BADGE_RAIL_WIDTH = 156;
const BADGE_WIDTH = 146;
const BADGE_HEIGHT = 20;
const QUARTER_DIVIDER_LABELS: Record<number, string> = {
    91: 'Q2',
    182: 'Q3',
    274: 'Q4',
};

function getShorterRangesSuggestion(range: string): string | null {
    switch (range.toUpperCase()) {
        case '5Y':
            return '3Y, 2Y, 1Y, 6M, 3M, or 1M';
        case '3Y':
            return '2Y, 1Y, 6M, 3M, or 1M';
        case '2Y':
            return '1Y, 6M, 3M, or 1M';
        case '1Y':
        case 'ALL':
        case 'YTD':
            return '6M, 3M, or 1M';
        case '6M':
            return '3M or 1M';
        case '3M':
            return '1M';
        default:
            return null;
    }
}

interface TooltipPayloadEntry {
    payload?: Record<string, number | string | null | undefined>;
}

interface SeasonalTooltipProps {
    active?: boolean;
    payload?: TooltipPayloadEntry[];
    visibleSeriesDesc: ColoredSeries[];
    averageSeries: ReturnType<typeof computeAverageSeries>;
    formatValue: (val: number | null | undefined, compact?: boolean) => string;
}

function SeasonalTooltip({
    active,
    payload,
    visibleSeriesDesc,
    averageSeries,
    formatValue,
}: SeasonalTooltipProps) {
    if (!active || !payload || payload.length === 0) return null;
    const row = payload[0]?.payload;
    if (!row) return null;

    const slotLabel = typeof row.slotLabel === 'string' ? row.slotLabel : '';
    const avgRaw = averageSeries ? row[averageSeries.key] : undefined;
    const avgVal = typeof avgRaw === 'number' && Number.isFinite(avgRaw) ? avgRaw : null;

    return (
        <div className={styles.tooltipBox}>
            <div className={styles.tooltipRows}>
                {visibleSeriesDesc.map((ser) => {
                    const raw = row[ser.key];
                    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
                    const valClass =
                        num === null
                            ? styles.mutedText
                            : num >= 0
                                ? styles.positiveText
                                : styles.negativeText;

                    return (
                        <div
                            key={ser.key}
                            className={`${styles.tooltipRow} ${ser.isCurrent ? styles.tooltipCurrentRow : ''}`}
                        >
                            <span className={styles.tooltipLabelWrap}>
                                <span
                                    className={styles.tooltipDot}
                                    style={{ backgroundColor: ser.color }}
                                    aria-hidden="true"
                                />
                                <span>{ser.label}</span>
                            </span>
                            <span className={valClass}>{formatValue(num, false)}</span>
                        </div>
                    );
                })}
            </div>

            {averageSeries && (
                <div className={`${styles.tooltipRow} ${styles.tooltipAvgRow}`}>
                    <span className={styles.tooltipLabelWrap}>
                        <span className={styles.tooltipAvgDash} aria-hidden="true" />
                        <span>{averageSeries.label}</span>
                    </span>
                    <strong>{formatValue(avgVal, false)}</strong>
                </div>
            )}

            {slotLabel && <div className={styles.tooltipFooter}>{slotLabel}</div>}
        </div>
    );
}

export default function SeasonalsChart({
    dataset,
    range,
    loading,
    hasEvolutionData,
    viewMode,
    metric,
    showAverage,
}: SeasonalsChartProps) {
    const { format } = useCurrency();
    const { theme, resolvedTokens, resolvedMotion } = useTheme();
    const chartAnimationActive = resolvedMotion !== 'reduced';

    // Key overrides by `range` so switching master timeframe resets slider/hidden pills cleanly without useEffect.
    const [sliderOverride, setSliderOverride] = useState<{ rangeKey: string; start: number; end: number } | null>(null);
    const [hiddenOverride, setHiddenOverride] = useState<{ rangeKey: string; keys: string[] }>({
        rangeKey: range,
        keys: [],
    });
    const [hoveredKey, setHoveredKey] = useState<string | null>(null);

    const plotBoxRef = useRef<HTMLDivElement | null>(null);
    const [plotHeight, setPlotHeight] = useState<number>(360);

    useEffect(() => {
        const el = plotBoxRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return;

        const update = () => {
            const h = el.clientHeight;
            if (h > 0) setPlotHeight(h);
        };
        update();

        const observer = new ResizeObserver(update);
        observer.observe(el);
        return () => observer.disconnect();
    }, [viewMode, dataset.series.length]);

    const seriesCount = dataset.series.length;
    const maxIdx = Math.max(0, seriesCount - 1);

    const defaultBounds = useMemo(
        () => getDefaultSliderRange(seriesCount, range),
        [seriesCount, range]
    );

    const sliderStart = useMemo(() => {
        if (sliderOverride && sliderOverride.rangeKey === range) {
            return Math.max(0, Math.min(sliderOverride.start, maxIdx));
        }
        return defaultBounds[0];
    }, [sliderOverride, range, maxIdx, defaultBounds]);

    const sliderEnd = useMemo(() => {
        if (sliderOverride && sliderOverride.rangeKey === range) {
            return Math.max(sliderStart, Math.min(sliderOverride.end, maxIdx));
        }
        return defaultBounds[1];
    }, [sliderOverride, range, sliderStart, maxIdx, defaultBounds]);

    const hiddenSet = useMemo(
        () => new Set(hiddenOverride.rangeKey === range ? hiddenOverride.keys : []),
        [hiddenOverride, range]
    );

    const selectedSeries: ColoredSeries[] = useMemo(() => {
        if (seriesCount === 0) return [];
        return dataset.series.slice(sliderStart, sliderEnd + 1).map((ser, offset) => ({
            ...ser,
            color: getSeriesColor(ser, sliderStart + offset, theme, resolvedTokens.chartPrimary),
        }));
    }, [dataset.series, seriesCount, sliderStart, sliderEnd, theme, resolvedTokens.chartPrimary]);

    // If a filter change replaces all series keys while old keys were hidden, fall back to showing selectedSeries.
    const visibleSeries = useMemo(() => {
        const filtered = selectedSeries.filter((s) => !hiddenSet.has(s.key));
        return filtered.length > 0 ? filtered : selectedSeries;
    }, [selectedSeries, hiddenSet]);

    const hasActiveHiddenOverride = useMemo(
        () => selectedSeries.some((s) => hiddenSet.has(s.key)) && visibleSeries.length < selectedSeries.length,
        [selectedSeries, hiddenSet, visibleSeries.length]
    );

    const visibleSeriesDesc = useMemo(
        () => visibleSeries.slice().reverse(),
        [visibleSeries]
    );

    const orderedChartSeries = useMemo(
        () =>
            visibleSeries
                .slice()
                .sort((a, b) => (a.isCurrent ? 1 : 0) - (b.isCurrent ? 1 : 0)),
        [visibleSeries]
    );

    const averageSeries = useMemo(
        () => (showAverage ? computeAverageSeries(visibleSeries) : null),
        [showAverage, visibleSeries]
    );

    // Derive effective hover key so switching filters/ranges never leaves a stale hover target.
    const effectiveHoveredKey = useMemo(() => {
        if (!hoveredKey) return null;
        if (averageSeries && hoveredKey === averageSeries.key) return hoveredKey;
        return visibleSeries.some((s) => s.key === hoveredKey) ? hoveredKey : null;
    }, [hoveredKey, visibleSeries, averageSeries]);

    const chartRows = useMemo(
        () => buildChartRows(visibleSeries, averageSeries, dataset),
        [visibleSeries, averageSeries, dataset]
    );

    const yAxisDomain = useMemo(
        () => computeNiceYAxisDomain(visibleSeries, averageSeries, metric),
        [visibleSeries, averageSeries, metric]
    );

    const xAxisDomain = useMemo<[number, number]>(
        () => [0, dataset.maxSlot],
        [dataset.maxSlot]
    );

    const yAxisDomainTuple = useMemo<[number, number]>(
        () => [yAxisDomain.yMin, yAxisDomain.yMax],
        [yAxisDomain.yMin, yAxisDomain.yMax]
    );

    const hasFractionalYTick = useMemo(
        () => yAxisDomain.ticks.some((t) => Math.abs(t - Math.round(t)) > 1e-4),
        [yAxisDomain.ticks]
    );

    const formatMetricValue = useCallback(
        (val: number | null | undefined, compact = false): string => {
            if (val === null || val === undefined || !Number.isFinite(val)) return '—';

            if (metric === 'valueDelta') {
                const rounded = Math.round(val);
                if (rounded === 0) {
                    return format(0, { maximumFractionDigits: 0 });
                }
                const prefix = val > 0 ? '+' : '';
                return `${prefix}${format(val, compact ? { notation: 'compact', maximumFractionDigits: 1 } : { maximumFractionDigits: 0 })}`;
            }

            const decimals = compact ? 1 : 2;
            const threshold = decimals === 1 ? 0.05 : 0.005;
            const normalized = Math.abs(val) < threshold ? 0 : val;
            const prefix = normalized > 0 ? '+' : '';
            return `${prefix}${normalized.toFixed(decimals)}%`;
        },
        [metric, format]
    );

    const formatYAxisTick = useCallback(
        (val: number): string => {
            if (metric === 'valueDelta') {
                if (Math.abs(val) < 0.5) return format(0, { maximumFractionDigits: 0 });
                return format(val, { notation: 'compact', maximumFractionDigits: 1 });
            }
            const span = yAxisDomain.yMax - yAxisDomain.yMin;
            const decimals = span < 10 || hasFractionalYTick ? 1 : 0;
            const normalized = Math.abs(val) < 1e-6 ? 0 : val;
            return `${normalized.toFixed(decimals)}%`;
        },
        [metric, format, yAxisDomain.yMax, yAxisDomain.yMin, hasFractionalYTick]
    );

    const tickLabelMap = useMemo(() => {
        const map = new Map<number, string>();
        for (const t of dataset.ticks) {
            map.set(t.slot, t.label);
        }
        return map;
    }, [dataset.ticks]);

    const xTicks = useMemo(
        () => dataset.ticks.map((t) => t.slot),
        [dataset.ticks]
    );

    const formatXAxisTick = useCallback(
        (slotVal: number): string => tickLabelMap.get(slotVal) ?? dataset.formatSlot(slotVal),
        [tickLabelMap, dataset]
    );

    // Pre-memoize activeDot configs per series so hover doesn't recreate object refs for unaffected lines.
    const activeDotMap = useMemo(() => {
        const map = new Map<string, { r: number; strokeWidth: number; stroke: string; fill: string }>();
        for (const ser of orderedChartSeries) {
            map.set(ser.key, {
                r: 4,
                strokeWidth: 1.5,
                stroke: 'var(--card-bg)',
                fill: ser.color,
            });
        }
        return map;
    }, [orderedChartSeries]);

    const avgActiveDot = useMemo(
        () => ({
            r: 3.5,
            strokeWidth: 1.5,
            stroke: 'var(--card-bg)',
            fill: resolvedTokens.textPrimary,
        }),
        [resolvedTokens.textPrimary]
    );

    const badgeLayout = useMemo(() => {
        if (visibleSeries.length === 0) return { items: [], hiddenCount: 0, footerY: 0 };
        const plotTop = CHART_MARGIN.top;
        const plotBottom = Math.max(plotTop + 40, plotHeight - CHART_MARGIN.bottom - X_AXIS_HEIGHT);
        const spanPx = plotBottom - plotTop;
        const ySpan = yAxisDomain.yMax - yAxisDomain.yMin || 1;
        const yOf = (v: number) => plotTop + ((yAxisDomain.yMax - v) / ySpan) * spanPx;

        const inputs: BadgeLayoutInput[] = visibleSeries.map((ser) => ({
            key: ser.key,
            label: ser.label,
            valText: formatMetricValue(ser.finalVal, true),
            color: ser.color,
            rawY: yOf(ser.finalVal),
            isCurrent: ser.isCurrent,
        }));

        if (averageSeries) {
            inputs.push({
                key: averageSeries.key,
                label: 'AVG',
                valText: formatMetricValue(averageSeries.finalVal, true),
                color: resolvedTokens.textPrimary,
                rawY: yOf(averageSeries.finalVal),
                isCurrent: false,
            });
        }

        const usableSpan = Math.max(40, plotBottom - 10 - (plotTop + 10));
        const maxBadges = Math.max(2, Math.floor(usableSpan / BADGE_HEIGHT));
        const budgeted = selectBadgesWithinBudget(inputs, maxBadges, effectiveHoveredKey);
        const resolved = resolveBadgeCollisions(budgeted.items, plotTop + 10, plotBottom - 10, 22);

        return {
            items: resolved,
            hiddenCount: budgeted.hiddenCount,
            footerY: plotHeight - 10,
        };
    }, [
        visibleSeries,
        averageSeries,
        plotHeight,
        yAxisDomain,
        formatMetricValue,
        resolvedTokens.textPrimary,
        effectiveHoveredKey,
    ]);

    const sliderTicks = useMemo(() => {
        if (seriesCount <= 1) return [];
        const tickCount = Math.min(seriesCount, 6);
        const indices = new Set<number>();
        for (let i = 0; i < tickCount; i++) {
            indices.add(Math.round((i / Math.max(1, tickCount - 1)) * maxIdx));
        }
        return Array.from(indices)
            .sort((a, b) => a - b)
            .map((idx) => ({
                idx,
                label: dataset.series[idx]?.label ?? '',
                active: idx >= sliderStart && idx <= sliderEnd,
            }));
    }, [seriesCount, maxIdx, dataset.series, sliderStart, sliderEnd]);

    const isFilterModified =
        sliderStart !== defaultBounds[0] || sliderEnd !== defaultBounds[1] || hasActiveHiddenOverride;

    const handleSliderMinChange = (nextMin: number) => {
        const clamped = Math.max(0, Math.min(nextMin, sliderEnd));
        setSliderOverride({ rangeKey: range, start: clamped, end: sliderEnd });
    };

    const handleSliderMaxChange = (nextMax: number) => {
        const clamped = Math.min(maxIdx, Math.max(nextMax, sliderStart));
        setSliderOverride({ rangeKey: range, start: sliderStart, end: clamped });
    };

    const handleReset = () => {
        setSliderOverride(null);
        setHiddenOverride({ rangeKey: range, keys: [] });
        setHoveredKey(null);
    };

    const handleToggleLegendSeries = (key: string) => {
        const isCurrentlyHidden = hasActiveHiddenOverride && hiddenSet.has(key);
        if (!isCurrentlyHidden && visibleSeries.length <= 1) {
            return; // Always keep at least 1 period visible
        }
        const next = hasActiveHiddenOverride ? new Set(hiddenSet) : new Set<string>();
        if (isCurrentlyHidden) {
            next.delete(key);
        } else {
            next.add(key);
        }
        setHiddenOverride({ rangeKey: range, keys: Array.from(next) });
        setHoveredKey(null);
    };

    const renderTooltip = useCallback(
        (props: { active?: boolean; payload?: readonly TooltipPayloadEntry[] }) => (
            <SeasonalTooltip
                active={props.active}
                payload={props.payload ? [...props.payload] : undefined}
                visibleSeriesDesc={visibleSeriesDesc}
                averageSeries={averageSeries}
                formatValue={formatMetricValue}
            />
        ),
        [visibleSeriesDesc, averageSeries, formatMetricValue]
    );

    const tableRowsDesc = useMemo(() => selectedSeries.slice().reverse(), [selectedSeries]);
    const tableSummaries = useMemo(
        () => computeTableSummaries(selectedSeries, dataset.tableCols),
        [selectedSeries, dataset.tableCols]
    );

    const heatmapScales = useMemo(() => {
        let maxSub = metric === 'valueDelta' ? 500 : 5;
        let maxTotal = metric === 'valueDelta' ? 1000 : 10;
        for (const ser of selectedSeries) {
            if (Number.isFinite(ser.finalVal)) {
                maxTotal = Math.max(maxTotal, Math.abs(ser.finalVal));
            }
            for (const val of Object.values(ser.subReturns)) {
                if (typeof val === 'number' && Number.isFinite(val)) {
                    maxSub = Math.max(maxSub, Math.abs(val));
                }
            }
        }
        return { subScale: maxSub, totalScale: maxTotal };
    }, [selectedSeries, metric]);

    const getHeatmapCellBg = (val: number | null, scale: number): string | undefined => {
        if (val === null || !Number.isFinite(val)) return undefined;
        const safeScale = scale > 0 ? scale : 1;
        const alpha = Math.min(0.22, Math.max(0.05, (Math.abs(val) / safeScale) * 0.2));
        if (val >= 0) {
            return theme === 'dark'
                ? `rgba(16, 185, 129, ${alpha.toFixed(2)})`
                : `rgba(5, 150, 105, ${alpha.toFixed(2)})`;
        }
        return theme === 'dark'
            ? `rgba(239, 68, 68, ${alpha.toFixed(2)})`
            : `rgba(220, 38, 38, ${alpha.toFixed(2)})`;
    };

    if (loading && !hasEvolutionData) {
        return (
            <div className={styles.plotBox} role="status" aria-label="Loading seasonal portfolio data">
                <Skeleton variant="rect" width="100%" height="100%" />
            </div>
        );
    }

    if (seriesCount === 0) {
        return (
            <div className={styles.emptyState}>
                No portfolio history available to build seasonal comparisons for the selected filters.
            </div>
        );
    }

    const leftPct = maxIdx > 0 ? (sliderStart / maxIdx) * 100 : 0;
    const rightPct = maxIdx > 0 ? (sliderEnd / maxIdx) * 100 : 100;
    const startLabel = dataset.series[sliderStart]?.label ?? '';
    const endLabel = dataset.series[sliderEnd]?.label ?? '';
    const selectedCount = sliderEnd - sliderStart + 1;
    const thumbsCollapsedAtEnd = sliderStart === sliderEnd && sliderStart > 0;
    const isAnnualCalendar =
        dataset.range === '1Y' || dataset.range === 'ALL' || dataset.range === 'YTD';
    const showAverageNeedsMorePeriods =
        viewMode === 'chart' && showAverage && visibleSeries.length < 2;
    const shorterSuggestion = getShorterRangesSuggestion(range);

    return (
        <div className={styles.root}>
            {/* Dual-Thumb Period Range Slider */}
            {seriesCount > 1 ? (
                <div className={styles.sliderSection}>
                    <div className={styles.sliderMetaRow}>
                        <span className={styles.sliderSummary}>
                            Comparing{' '}
                            <strong>
                                {startLabel === endLabel
                                    ? `${startLabel} (1 period)`
                                    : `${startLabel} – ${endLabel} (${selectedCount} periods)`}
                            </strong>
                        </span>

                        <div className={styles.sliderMetaActions}>
                            {showAverageNeedsMorePeriods && (
                                <span className={styles.averageHint} role="status">
                                    Select at least 2 periods to plot Average
                                </span>
                            )}
                            {isFilterModified && (
                                <button
                                    type="button"
                                    className={styles.resetBtn}
                                    onClick={handleReset}
                                >
                                    Reset selection
                                </button>
                            )}
                        </div>
                    </div>

                    <div className={styles.sliderTicks} aria-hidden="true">
                        {sliderTicks.map((t) => (
                            <span
                                key={t.idx}
                                className={t.active ? styles.sliderTickActive : undefined}
                            >
                                {t.label}
                            </span>
                        ))}
                    </div>

                    <div className={styles.dualSlider}>
                        <div className={styles.sliderTrack} />
                        <div
                            className={styles.sliderFill}
                            style={{
                                left: `${leftPct}%`,
                                width: `${Math.max(0, rightPct - leftPct)}%`,
                            }}
                        />
                        <input
                            type="range"
                            min={0}
                            max={maxIdx}
                            step={1}
                            value={sliderStart}
                            aria-label="Start period"
                            aria-valuetext={startLabel}
                            className={`${styles.rangeInput} ${thumbsCollapsedAtEnd ? styles.rangeInputMinFront : styles.rangeInputMaxFront}`}
                            onChange={(e) => handleSliderMinChange(Number(e.target.value))}
                        />
                        <input
                            type="range"
                            min={0}
                            max={maxIdx}
                            step={1}
                            value={sliderEnd}
                            aria-label="End period"
                            aria-valuetext={endLabel}
                            className={`${styles.rangeInput} ${thumbsCollapsedAtEnd ? styles.rangeInputMaxFront : styles.rangeInputMinFront}`}
                            onChange={(e) => handleSliderMaxChange(Number(e.target.value))}
                        />
                    </div>
                </div>
            ) : (
                <div className={styles.singleCycleBanner}>
                    Only 1 <strong>{range}</strong> cycle ({dataset.series[0]?.label}) exists in your portfolio history
                    {shorterSuggestion ? (
                        <>
                            {' '}— select <strong>{shorterSuggestion}</strong> above to compare multiple periods side by side.
                        </>
                    ) : (
                        <> — additional periods will appear as portfolio history grows.</>
                    )}
                </div>
            )}

            {viewMode === 'chart' ? (
                <div className={styles.chartSection}>
                    <div className={styles.chartArea}>
                        <div ref={plotBoxRef} className={styles.plotBox}>
                            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                                <LineChart data={chartRows} margin={CHART_MARGIN}>
                                    <CartesianGrid
                                        strokeDasharray="3 3"
                                        vertical={false}
                                        stroke="var(--card-border)"
                                        strokeOpacity={0.65}
                                    />
                                    <ReferenceLine
                                        y={0}
                                        stroke="var(--text-secondary)"
                                        strokeOpacity={0.6}
                                        strokeWidth={1.25}
                                    />
                                    {dataset.dividers.map((divSlot) => {
                                        const qLabel = isAnnualCalendar
                                            ? QUARTER_DIVIDER_LABELS[divSlot]
                                            : undefined;
                                        return (
                                            <ReferenceLine
                                                key={divSlot}
                                                x={divSlot}
                                                stroke="var(--card-border)"
                                                strokeDasharray="4 4"
                                                strokeOpacity={0.75}
                                                label={
                                                    qLabel
                                                        ? {
                                                              value: qLabel,
                                                              position: 'insideTopLeft',
                                                              fill: 'var(--text-secondary)',
                                                              fontSize: 11,
                                                              fillOpacity: 0.72,
                                                          }
                                                        : undefined
                                                }
                                            />
                                        );
                                    })}
                                    <XAxis
                                        dataKey="slot"
                                        type="number"
                                        domain={xAxisDomain}
                                        ticks={xTicks}
                                        tickFormatter={formatXAxisTick}
                                        height={X_AXIS_HEIGHT}
                                        stroke="var(--text-secondary)"
                                        fontSize={11}
                                        minTickGap={22}
                                        tickLine={false}
                                        axisLine={false}
                                    />
                                    <YAxis
                                        orientation="right"
                                        domain={yAxisDomainTuple}
                                        ticks={yAxisDomain.ticks}
                                        padding={Y_AXIS_PADDING}
                                        allowDataOverflow
                                        tickFormatter={formatYAxisTick}
                                        width={56}
                                        stroke="var(--text-secondary)"
                                        fontSize={11}
                                        tickLine={false}
                                        axisLine={false}
                                    />
                                    <Tooltip content={renderTooltip} />

                                    {orderedChartSeries.map((ser) => {
                                        const isDimmed = Boolean(effectiveHoveredKey && effectiveHoveredKey !== ser.key);
                                        const isHighlighted = effectiveHoveredKey === ser.key;
                                        const strokeWidth = isHighlighted ? 3.2 : ser.isCurrent ? 2.75 : 1.65;
                                        const strokeOpacity = isDimmed
                                            ? 0.16
                                            : ser.isCurrent || isHighlighted
                                                ? 1
                                                : 0.88;

                                        return (
                                            <Line
                                                key={ser.key}
                                                type="monotone"
                                                dataKey={ser.key}
                                                name={ser.label}
                                                stroke={ser.color}
                                                strokeWidth={strokeWidth}
                                                strokeOpacity={strokeOpacity}
                                                connectNulls
                                                dot={false}
                                                isAnimationActive={chartAnimationActive}
                                                animationDuration={CHART_ANIMATION_DURATION}
                                                activeDot={isDimmed ? false : activeDotMap.get(ser.key)}
                                            />
                                        );
                                    })}

                                    {orderedChartSeries.map((ser) => {
                                        const isDimmed = Boolean(effectiveHoveredKey && effectiveHoveredKey !== ser.key);
                                        if (ser.isCurrent) {
                                            return (
                                                <React.Fragment key={`${ser.key}-dot`}>
                                                    <ReferenceDot
                                                        x={ser.finalSlot}
                                                        y={ser.finalVal}
                                                        r={6.5}
                                                        ifOverflow="visible"
                                                        fill={ser.color}
                                                        fillOpacity={isDimmed ? 0.1 : 0.24}
                                                        stroke="none"
                                                    />
                                                    <ReferenceDot
                                                        x={ser.finalSlot}
                                                        y={ser.finalVal}
                                                        r={3.5}
                                                        ifOverflow="visible"
                                                        fill={ser.color}
                                                        fillOpacity={isDimmed ? 0.25 : 1}
                                                        stroke="var(--card-bg)"
                                                        strokeWidth={1.5}
                                                    />
                                                </React.Fragment>
                                            );
                                        }
                                        if (isDimmed) return null;
                                        return (
                                            <ReferenceDot
                                                key={`${ser.key}-dot`}
                                                x={ser.finalSlot}
                                                y={ser.finalVal}
                                                r={2.8}
                                                ifOverflow="visible"
                                                fill={ser.color}
                                                stroke="none"
                                            />
                                        );
                                    })}

                                    {averageSeries && (
                                        <Line
                                            type="monotone"
                                            dataKey={averageSeries.key}
                                            name={averageSeries.label}
                                            stroke={resolvedTokens.textPrimary}
                                            strokeWidth={2}
                                            strokeDasharray="6 4"
                                            strokeOpacity={
                                                effectiveHoveredKey && effectiveHoveredKey !== averageSeries.key
                                                    ? 0.28
                                                    : 0.84
                                            }
                                            dot={false}
                                            activeDot={avgActiveDot}
                                            connectNulls
                                            isAnimationActive={chartAnimationActive}
                                            animationDuration={CHART_ANIMATION_DURATION}
                                        />
                                    )}
                                </LineChart>
                            </ResponsiveContainer>
                        </div>

                        {/* Right-Axis Collision-Free Badges (Desktop / Tablet) */}
                        <svg
                            className={styles.badgeRail}
                            viewBox={`0 0 ${BADGE_RAIL_WIDTH} ${plotHeight}`}
                            aria-hidden="true"
                        >
                            <defs>
                                <clipPath id="seasonals-badge-rail-clip">
                                    <rect x={8} y={0} width={BADGE_WIDTH} height={plotHeight} rx={4} />
                                </clipPath>
                            </defs>
                            {badgeLayout.items.map((badge) => {
                                const textColor = pickContrastingText(badge.color);
                                const isDimmed = Boolean(effectiveHoveredKey && effectiveHoveredKey !== badge.key);
                                const nudged = Math.abs(badge.y - badge.rawY) > 2;

                                return (
                                    <g
                                        key={badge.key}
                                        className={styles.badgeGroup}
                                        opacity={isDimmed ? 0.25 : 1}
                                        onMouseEnter={() => setHoveredKey(badge.key)}
                                        onMouseLeave={() => setHoveredKey((prev) => (prev === badge.key ? null : prev))}
                                    >
                                        {nudged && (
                                            <path
                                                d={`M 0 ${badge.rawY.toFixed(1)} L 8 ${badge.y.toFixed(1)}`}
                                                stroke={badge.color}
                                                strokeOpacity={0.6}
                                                strokeWidth={1.1}
                                                fill="none"
                                            />
                                        )}
                                        <rect
                                            x={8}
                                            y={badge.y - BADGE_HEIGHT / 2}
                                            width={BADGE_WIDTH}
                                            height={BADGE_HEIGHT}
                                            rx={4}
                                            fill={badge.color}
                                        />
                                        <g clipPath="url(#seasonals-badge-rail-clip)">
                                            <text
                                                x={14}
                                                y={badge.y}
                                                dominantBaseline="central"
                                                fill={textColor}
                                                fontSize={11}
                                                fontWeight={700}
                                            >
                                                {badge.label}
                                            </text>
                                            <text
                                                x={8 + BADGE_WIDTH - 6}
                                                y={badge.y}
                                                dominantBaseline="central"
                                                textAnchor="end"
                                                fill={textColor}
                                                fontSize={11}
                                                fontWeight={600}
                                                style={{ fontVariantNumeric: 'tabular-nums' }}
                                            >
                                                {badge.valText}
                                            </text>
                                        </g>
                                    </g>
                                );
                            })}
                            {badgeLayout.hiddenCount > 0 && (
                                <text
                                    x={12}
                                    y={badgeLayout.footerY}
                                    dominantBaseline="central"
                                    fill="var(--text-secondary)"
                                    fontSize={11}
                                    fontWeight={500}
                                >
                                    +{badgeLayout.hiddenCount} more in legend
                                </text>
                            )}
                        </svg>
                    </div>

                    {/* Interactive Legend Pill Strip */}
                    <div className={styles.legendBar}>
                        <div className={styles.legendPills} role="group" aria-label="Toggle seasonal periods">
                            {selectedSeries.map((ser) => {
                                const isHidden = hiddenSet.has(ser.key) && hasActiveHiddenOverride;
                                const isHighlighted = effectiveHoveredKey === ser.key;
                                const isLastVisible = !isHidden && visibleSeries.length <= 1;
                                const valText = formatMetricValue(ser.finalVal, true);

                                return (
                                    <button
                                        key={ser.key}
                                        type="button"
                                        aria-pressed={!isHidden}
                                        aria-disabled={isLastVisible || undefined}
                                        title={
                                            isLastVisible
                                                ? 'At least one period must remain visible'
                                                : `${isHidden ? 'Show' : 'Hide'} ${ser.label}`
                                        }
                                        className={`${styles.legendPill} ${isHidden ? styles.legendPillHidden : ''} ${isHighlighted ? styles.legendPillActive : ''}`}
                                        onMouseEnter={() => {
                                            if (!isHidden) setHoveredKey(ser.key);
                                        }}
                                        onMouseLeave={() =>
                                            setHoveredKey((prev) => (prev === ser.key ? null : prev))
                                        }
                                        onFocus={() => {
                                            if (!isHidden) setHoveredKey(ser.key);
                                        }}
                                        onBlur={() =>
                                            setHoveredKey((prev) => (prev === ser.key ? null : prev))
                                        }
                                        onClick={() => handleToggleLegendSeries(ser.key)}
                                    >
                                        <span
                                            className={styles.legendDot}
                                            style={{ backgroundColor: ser.color }}
                                            aria-hidden="true"
                                        />
                                        <span>{ser.label}</span>
                                        <span
                                            className={
                                                ser.finalVal >= 0 ? styles.positiveText : styles.negativeText
                                            }
                                        >
                                            {valText}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                        <span className={styles.legendHint}>
                            Hover pill to spotlight &bull; Click to toggle
                        </span>
                    </div>
                </div>
            ) : (
                <div
                    className={styles.tableWrap}
                    tabIndex={0}
                    role="region"
                    aria-label="Seasonal returns breakdown table"
                >
                    <table className={styles.heatmapTable}>
                        <thead>
                            <tr>
                                <th scope="col" className={styles.stickyHeaderCol}>Period</th>
                                {dataset.tableCols.map((col) => (
                                    <th key={col.id} scope="col">{col.label}</th>
                                ))}
                                <th scope="col" className={styles.totalColHeader}>Total</th>
                            </tr>
                        </thead>
                        <tbody>
                            {tableRowsDesc.map((ser) => (
                                <tr key={ser.key}>
                                    <th scope="row" className={styles.stickyCol}>
                                        <span className={styles.periodCellContent}>
                                            <span
                                                className={styles.legendDot}
                                                style={{ backgroundColor: ser.color }}
                                                aria-hidden="true"
                                            />
                                            <span>{ser.label}</span>
                                            {ser.isCurrent && <span className={styles.liveBadge}>Live</span>}
                                        </span>
                                    </th>
                                    {dataset.tableCols.map((col) => {
                                        const val = ser.subReturns[col.id] ?? null;
                                        const textCls =
                                            val === null
                                                ? styles.mutedText
                                                : val >= 0
                                                    ? styles.positiveText
                                                    : styles.negativeText;
                                        return (
                                            <td
                                                key={col.id}
                                                className={textCls}
                                                style={{ backgroundColor: getHeatmapCellBg(val, heatmapScales.subScale) }}
                                            >
                                                {formatMetricValue(val, true)}
                                            </td>
                                        );
                                    })}
                                    <td
                                        className={`${styles.totalColCell} ${ser.finalVal >= 0 ? styles.positiveText : styles.negativeText}`}
                                        style={{ backgroundColor: getHeatmapCellBg(ser.finalVal, heatmapScales.totalScale) }}
                                    >
                                        {formatMetricValue(ser.finalVal, true)}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot className={styles.summaryFooter}>
                            <tr>
                                <th scope="row" className={styles.summaryLabelCell}>Average</th>
                                {dataset.tableCols.map((col) => {
                                    const avg = tableSummaries.byColumn[col.id]?.average ?? null;
                                    const textCls =
                                        avg === null
                                            ? styles.mutedText
                                            : avg >= 0
                                                ? styles.positiveText
                                                : styles.negativeText;
                                    return (
                                        <td key={col.id} className={textCls}>
                                            {formatMetricValue(avg, true)}
                                        </td>
                                    );
                                })}
                                <td
                                    className={`${styles.totalColCell} ${
                                        tableSummaries.total.average === null
                                            ? styles.mutedText
                                            : tableSummaries.total.average >= 0
                                                ? styles.positiveText
                                                : styles.negativeText
                                    }`}
                                >
                                    {formatMetricValue(tableSummaries.total.average, true)}
                                </td>
                            </tr>
                            <tr>
                                <th scope="row" className={styles.summaryLabelCell}>Win Rate</th>
                                {dataset.tableCols.map((col) => {
                                    const win = tableSummaries.byColumn[col.id]?.winRate ?? null;
                                    return (
                                        <td
                                            key={col.id}
                                            className={win !== null ? styles.winRateCell : styles.mutedText}
                                        >
                                            {win !== null ? `${win.toFixed(0)}%` : '—'}
                                        </td>
                                    );
                                })}
                                <td
                                    className={`${styles.totalColCell} ${
                                        tableSummaries.total.winRate !== null ? styles.winRateCell : styles.mutedText
                                    }`}
                                >
                                    {tableSummaries.total.winRate !== null
                                        ? `${tableSummaries.total.winRate.toFixed(0)}%`
                                        : '—'}
                                </td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
            )}
        </div>
    );
}
