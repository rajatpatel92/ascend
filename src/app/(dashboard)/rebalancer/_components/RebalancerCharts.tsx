'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
    ResponsiveContainer,
    BarChart,
    Bar,
    LineChart,
    Line,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ReferenceLine,
    Cell
} from 'recharts';
import { MdExpandLess, MdExpandMore } from 'react-icons/md';
import styles from '../page.module.css';
import { useTheme } from '@/context/ThemeContext';
import { CHART_ANIMATION_DURATION } from '@/lib/motion';
import { SlidingIndicator } from '@/components/MotionPrimitives';
import {
    buildGlidePathSeries,
    type PlannedRebalanceRow,
    type TargetConfig
} from '@/lib/rebalance-planner';
import { validateGlidePathSchedule, type RebalanceDimension } from '@/lib/rebalance-extensions';

type ChartTab = 'overview' | 'glidePath';

const CHART_TABS: ReadonlyArray<{ id: ChartTab; label: string }> = [
    { id: 'overview', label: 'Allocation & Drift' },
    { id: 'glidePath', label: 'Glide Path (5Y)' }
];

const GLIDE_PALETTE = [
    '#2563eb',
    '#10b981',
    '#f59e0b',
    '#8b5cf6',
    '#ec4899',
    '#06b6d4',
    '#84cc16',
    '#f97316'
];

interface RebalancerChartsProps {
    rows: PlannedRebalanceRow[];
    targets: TargetConfig[];
    tolerancePercent: number;
    dimension?: RebalanceDimension;
    isOpen: boolean;
    onToggleOpen: () => void;
    formatCurrency: (val: number, options?: Intl.NumberFormatOptions) => string;
}

export default function RebalancerCharts({
    rows,
    targets,
    tolerancePercent,
    dimension = 'TICKER',
    isOpen,
    onToggleOpen,
    formatCurrency
}: RebalancerChartsProps) {
    const { resolvedMotion } = useTheme();
    const chartAnimationActive = resolvedMotion !== 'reduced';
    const [activeTab, setActiveTab] = useState<ChartTab>('overview');
    const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const glideSchedule = useMemo(() => validateGlidePathSchedule(targets), [targets]);

    const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const currentIndex = CHART_TABS.findIndex((t) => t.id === activeTab);
        if (currentIndex === -1) return;

        let nextIndex: number | null = null;
        if (e.key === 'ArrowRight') nextIndex = (currentIndex + 1) % CHART_TABS.length;
        else if (e.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + CHART_TABS.length) % CHART_TABS.length;
        else if (e.key === 'Home') nextIndex = 0;
        else if (e.key === 'End') nextIndex = CHART_TABS.length - 1;

        if (nextIndex !== null) {
            e.preventDefault();
            setActiveTab(CHART_TABS[nextIndex].id);
            tabRefs.current[nextIndex]?.focus();
        }
    };

    const allocationChartData = useMemo(() => {
        return [...rows]
            .sort((a, b) => Math.max(b.currentPercent, b.targetPercent) - Math.max(a.currentPercent, a.targetPercent))
            .slice(0, 12)
            .map((r) => ({
                symbol: r.symbol,
                currentPercent: Number(r.currentPercent.toFixed(2)),
                targetPercent: Number(r.targetPercent.toFixed(2)),
                postTradePercent: Number(r.postTradePercent.toFixed(2)),
                currentValue: r.currentValue,
                targetValue: r.targetValue,
                driftPercent: Number(r.driftPercent.toFixed(2)),
                effectiveAction: r.effectiveAction
            }));
    }, [rows]);

    const driftChartData = useMemo(() => {
        return [...rows]
            .sort((a, b) => Math.abs(b.driftPercent) - Math.abs(a.driftPercent))
            .slice(0, 12)
            .map((r) => ({
                symbol: r.symbol,
                driftPercent: Number(r.driftPercent.toFixed(2)),
                driftValue: r.driftValue,
                isOutOfBand: r.isOutOfBand,
                effectiveAction: r.effectiveAction
            }));
    }, [rows]);

    const glideSymbols = useMemo(() => {
        return targets
            .filter((t) => t.symbol.trim() !== '' && (t.targetPercentage > 0 || (t.yearlyDriftAdjustment ?? 0) !== 0))
            .slice(0, 8)
            .map((t) => t.symbol);
    }, [targets]);

    const glideSeries = useMemo(() => {
        return buildGlidePathSeries(targets, [0, 1, 2, 3, 5]);
    }, [targets]);

    const hasGlideAdjustments = useMemo(
        () => targets.some((t) => t.yearlyDriftAdjustment !== null && t.yearlyDriftAdjustment !== 0),
        [targets]
    );

    return (
        <section className={styles.panelCard} aria-label="Rebalance visual analysis">
            <div className={styles.analyticsHeader}>
                <div>
                    <h2 className={styles.panelHeading}>Visual Allocation &amp; Drift Analysis</h2>
                    <p className={styles.panelSubheading}>
                        {dimension === 'CATEGORY'
                            ? 'Side-by-side comparison of asset-class weights, drift bands, and projected glide paths.'
                            : 'Side-by-side comparison of current vs. target weights, drift tolerance bands, and multi-year glide path.'}
                    </p>
                </div>

                <div className={styles.analyticsControls}>
                    <div
                        role="tablist"
                        aria-label="Rebalance visualization views"
                        className={styles.filterPillGroup}
                        onKeyDown={handleTabKeyDown}
                    >
                        {CHART_TABS.map((tab, idx) => {
                            const selected = activeTab === tab.id;
                            return (
                                <button
                                    key={tab.id}
                                    ref={(el) => { tabRefs.current[idx] = el; }}
                                    type="button"
                                    role="tab"
                                    id={`reb-tab-${tab.id}`}
                                    aria-controls={`reb-panel-${tab.id}`}
                                    aria-selected={selected}
                                    tabIndex={selected ? 0 : -1}
                                    className={styles.filterPillBtn}
                                    onClick={() => {
                                        setActiveTab(tab.id);
                                        if (!isOpen) onToggleOpen();
                                    }}
                                >
                                    {selected && (
                                        <SlidingIndicator
                                            layoutId="rebalancer-chart-tab"
                                            className={styles.filterPillBg}
                                        />
                                    )}
                                    <span className={styles.pillLabel}>{tab.label}</span>
                                </button>
                            );
                        })}
                    </div>

                    <button
                        type="button"
                        className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                        onClick={onToggleOpen}
                        aria-expanded={isOpen}
                    >
                        {isOpen ? (
                            <>
                                <MdExpandLess size={16} aria-hidden="true" />
                                <span>Collapse</span>
                            </>
                        ) : (
                            <>
                                <MdExpandMore size={16} aria-hidden="true" />
                                <span>Expand</span>
                            </>
                        )}
                    </button>
                </div>
            </div>

            {isOpen && (
                <div
                    role="tabpanel"
                    id={`reb-panel-${activeTab}`}
                    aria-labelledby={`reb-tab-${activeTab}`}
                    tabIndex={0}
                >
                    {activeTab === 'overview' ? (
                        <div className={styles.chartsTwoUp}>
                            {/* Left Chart: Current vs. Target vs. Post-Trade */}
                            <div className={styles.chartSubCard}>
                                <div className={styles.chartSubHeader}>
                                    <span className={styles.chartSubTitle}>Current vs. Target vs. Post-Trade</span>
                                    <div className={styles.legendStrip}>
                                        <span className={styles.legendItem}>
                                            <span className={styles.legendSwatchBlue} aria-hidden="true" />
                                            Curr
                                        </span>
                                        <span className={styles.legendItem}>
                                            <span className={styles.legendSwatchEmerald} aria-hidden="true" />
                                            Target
                                        </span>
                                        <span className={styles.legendItem}>
                                            <span className={styles.legendSwatchAmber} aria-hidden="true" />
                                            Post
                                        </span>
                                    </div>
                                </div>
                                <div className={styles.chartWrapper}>
                                    {allocationChartData.length === 0 ? (
                                        <div className={styles.emptyChart}>No asset allocations available for the current filters.</div>
                                    ) : (
                                        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                                            <BarChart data={allocationChartData} margin={{ top: 10, right: 8, bottom: 4, left: 0 }}>
                                                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--card-border)" strokeOpacity={0.7} />
                                                <XAxis
                                                    dataKey="symbol"
                                                    stroke="var(--text-secondary)"
                                                    fontSize={11}
                                                    tickLine={false}
                                                    axisLine={false}
                                                />
                                                <YAxis
                                                    tickFormatter={(v) => `${v}%`}
                                                    stroke="var(--text-secondary)"
                                                    fontSize={11}
                                                    width={42}
                                                    tickLine={false}
                                                    axisLine={false}
                                                />
                                                <Tooltip
                                                    cursor={{ fill: 'var(--hover-bg)', opacity: 0.45 }}
                                                    content={({ active, payload }) => {
                                                        if (!active || !payload || !payload.length) return null;
                                                        const pt = payload[0].payload as (typeof allocationChartData)[number];
                                                        return (
                                                            <div className={styles.tooltipBox}>
                                                                <div className={styles.tooltipDate}>{pt.symbol}</div>
                                                                <div className={styles.tooltipRow}>
                                                                    <span>Current</span>
                                                                    <strong>{pt.currentPercent.toFixed(2)}% ({formatCurrency(pt.currentValue)})</strong>
                                                                </div>
                                                                <div className={styles.tooltipRow}>
                                                                    <span>Target</span>
                                                                    <strong>{pt.targetPercent.toFixed(2)}% ({formatCurrency(pt.targetValue)})</strong>
                                                                </div>
                                                                <div className={styles.tooltipRow}>
                                                                    <span>Post-Trade</span>
                                                                    <strong>{pt.postTradePercent.toFixed(2)}%</strong>
                                                                </div>
                                                                <div className={`${styles.tooltipRow} ${styles.tooltipDivider}`}>
                                                                    <span>Drift</span>
                                                                    <strong className={pt.driftPercent > 0 ? styles.negativeText : styles.positiveText}>
                                                                        {pt.driftPercent > 0 ? '+' : ''}{pt.driftPercent.toFixed(2)}%
                                                                    </strong>
                                                                </div>
                                                            </div>
                                                        );
                                                    }}
                                                />
                                                <Bar dataKey="currentPercent" name="Current %" fill="#2563eb" radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={chartAnimationActive} animationDuration={CHART_ANIMATION_DURATION} />
                                                <Bar dataKey="targetPercent" name="Target %" fill="#10b981" radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={chartAnimationActive} animationDuration={CHART_ANIMATION_DURATION} />
                                                <Bar dataKey="postTradePercent" name="Post-Trade %" fill="#f59e0b" radius={[4, 4, 0, 0]} maxBarSize={16} isAnimationActive={chartAnimationActive} animationDuration={CHART_ANIMATION_DURATION} />
                                            </BarChart>
                                        </ResponsiveContainer>
                                    )}
                                </div>
                            </div>

                            {/* Right Chart: Drift & Tolerance Band */}
                            <div className={styles.chartSubCard}>
                                <div className={styles.chartSubHeader}>
                                    <span className={styles.chartSubTitle}>
                                        Drift &amp; Tolerance Band (&plusmn;{tolerancePercent}%)
                                    </span>
                                    <div className={styles.legendStrip}>
                                        <span className={styles.legendItem}>
                                            <span className={styles.legendSwatchEmerald} aria-hidden="true" />
                                            Buy
                                        </span>
                                        <span className={styles.legendItem}>
                                            <span className={styles.legendSwatchRed} aria-hidden="true" />
                                            Sell
                                        </span>
                                    </div>
                                </div>
                                <div className={styles.chartWrapper}>
                                    {driftChartData.length === 0 ? (
                                        <div className={styles.emptyChart}>No drift data available for the current filters.</div>
                                    ) : (
                                        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                                            <BarChart data={driftChartData} margin={{ top: 10, right: 8, bottom: 4, left: 0 }}>
                                                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--card-border)" strokeOpacity={0.7} />
                                                <XAxis
                                                    dataKey="symbol"
                                                    stroke="var(--text-secondary)"
                                                    fontSize={11}
                                                    tickLine={false}
                                                    axisLine={false}
                                                />
                                                <YAxis
                                                    tickFormatter={(v) => `${v > 0 ? '+' : ''}${v}%`}
                                                    stroke="var(--text-secondary)"
                                                    fontSize={11}
                                                    width={46}
                                                    tickLine={false}
                                                    axisLine={false}
                                                />
                                                <ReferenceLine y={0} stroke="var(--text-secondary)" strokeOpacity={0.65} />
                                                {tolerancePercent > 0 && (
                                                    <>
                                                        <ReferenceLine y={tolerancePercent} stroke="#f59e0b" strokeDasharray="4 4" strokeOpacity={0.75} />
                                                        <ReferenceLine y={-tolerancePercent} stroke="#f59e0b" strokeDasharray="4 4" strokeOpacity={0.75} />
                                                    </>
                                                )}
                                                <Tooltip
                                                    cursor={{ fill: 'var(--hover-bg)', opacity: 0.45 }}
                                                    content={({ active, payload }) => {
                                                        if (!active || !payload || !payload.length) return null;
                                                        const pt = payload[0].payload as (typeof driftChartData)[number];
                                                        return (
                                                            <div className={styles.tooltipBox}>
                                                                <div className={styles.tooltipDate}>{pt.symbol}</div>
                                                                <div className={styles.tooltipRow}>
                                                                    <span>Weight Drift</span>
                                                                    <strong className={pt.driftPercent > 0 ? styles.negativeText : styles.positiveText}>
                                                                        {pt.driftPercent > 0 ? '+' : ''}{pt.driftPercent.toFixed(2)}%
                                                                    </strong>
                                                                </div>
                                                                <div className={styles.tooltipRow}>
                                                                    <span>Value Delta</span>
                                                                    <strong>{formatCurrency(Math.abs(pt.driftValue))}</strong>
                                                                </div>
                                                                <div className={`${styles.tooltipRow} ${styles.tooltipDivider}`}>
                                                                    <span>Planned Action</span>
                                                                    <strong>{pt.effectiveAction}</strong>
                                                                </div>
                                                            </div>
                                                        );
                                                    }}
                                                />
                                                <Bar dataKey="driftPercent" name="Drift %" radius={[4, 4, 4, 4]} maxBarSize={30} isAnimationActive={chartAnimationActive} animationDuration={CHART_ANIMATION_DURATION}>
                                                    {driftChartData.map((entry) => {
                                                        let fill = '#94a3b8';
                                                        if (entry.driftPercent > tolerancePercent + 1e-9) fill = '#ef4444';
                                                        else if (entry.driftPercent < -(tolerancePercent + 1e-9)) fill = '#10b981';
                                                        return <Cell key={entry.symbol} fill={fill} />;
                                                    })}
                                                </Bar>
                                            </BarChart>
                                        </ResponsiveContainer>
                                    )}
                                </div>
                            </div>
                        </div>
                    ) : (
                        <div className={styles.chartSubCard}>
                            <div className={styles.chartSubHeader}>
                                <span className={styles.chartSubTitle}>
                                    Projected 5-Year Glide Path (Today &rarr; +5Y{dimension === 'CATEGORY' ? ' · Ticker-level rules' : ''})
                                </span>
                                <div className={styles.legendStrip}>
                                    {glideSchedule.activeCount > 0 && (
                                        <span className={styles.legendItem}>
                                            Next Shift: <strong>{glideSchedule.nextAdjustmentDate ?? 'Pending Save'}</strong>
                                        </span>
                                    )}
                                    {glideSchedule.hasNetDriftWarning ? (
                                        <span className={`${styles.statusPill} ${styles.statusWarning}`}>
                                            Net Shift: {glideSchedule.netAnnualDrift > 0 ? '+' : ''}{glideSchedule.netAnnualDrift}%/yr
                                        </span>
                                    ) : glideSchedule.activeCount > 0 ? (
                                        <span className={`${styles.statusPill} ${styles.statusPositive}`}>
                                            Net Shift: 0.0%/yr
                                        </span>
                                    ) : null}
                                </div>
                            </div>
                            <div className={styles.chartWrapper}>
                                {glideSymbols.length === 0 ? (
                                    <div className={styles.emptyChart}>
                                        Configure target allocations in <strong>Target Studio</strong> to preview multi-year glide path shifts.
                                    </div>
                                ) : !hasGlideAdjustments ? (
                                    <div className={styles.emptyChart}>
                                        No annual glide path adjustments configured yet. Open <strong>Target Studio</strong> and enter a yearly % shift (e.g., <code>-1.0</code> for equities, <code>+1.0</code> for bonds).
                                    </div>
                                ) : (
                                    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                                        <LineChart data={glideSeries} margin={{ top: 10, right: 16, bottom: 4, left: 0 }}>
                                            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--card-border)" strokeOpacity={0.7} />
                                            <XAxis
                                                dataKey="yearLabel"
                                                stroke="var(--text-secondary)"
                                                fontSize={11}
                                                tickLine={false}
                                                axisLine={false}
                                            />
                                            <YAxis
                                                tickFormatter={(v) => `${v}%`}
                                                stroke="var(--text-secondary)"
                                                fontSize={11}
                                                width={44}
                                                tickLine={false}
                                                axisLine={false}
                                            />
                                            <Tooltip
                                                content={({ active, payload, label }) => {
                                                    if (!active || !payload || !payload.length) return null;
                                                    return (
                                                        <div className={styles.tooltipBox}>
                                                            <div className={styles.tooltipDate}>Horizon: {label}</div>
                                                            {payload.map((entry) => (
                                                                <div key={entry.name} className={styles.tooltipRow}>
                                                                    <span>{entry.name}</span>
                                                                    <strong>{Number(entry.value ?? 0).toFixed(1)}%</strong>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    );
                                                }}
                                            />
                                            {glideSymbols.map((sym, index) => (
                                                <Line
                                                    key={sym}
                                                    type="monotone"
                                                    dataKey={sym}
                                                    name={sym}
                                                    stroke={GLIDE_PALETTE[index % GLIDE_PALETTE.length]}
                                                    strokeWidth={2.25}
                                                    dot={{ r: 3.5 }}
                                                    activeDot={{ r: 5 }}
                                                    isAnimationActive={chartAnimationActive}
                                                    animationDuration={CHART_ANIMATION_DURATION}
                                                />
                                            ))}
                                        </LineChart>
                                    </ResponsiveContainer>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </section>
    );
}
