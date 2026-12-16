import type { ThemePolarity } from '@/lib/themes';

export type SeasonalMetric = 'twr' | 'valuePct' | 'valueDelta';

export type SeasonalRange = '1M' | '3M' | '6M' | 'YTD' | '1Y' | '2Y' | '3Y' | '5Y' | 'ALL';

export interface EvolutionInputPoint {
    date: string;
    value: number;
    invested: number;
    nav?: number;
    dividend?: number;
    unreinvestedDividend?: number;
}

export interface IsoDateParts {
    year: number;
    monthIndex: number; // 0..11
    day: number; // 1..31
}

export interface SeasonalPoint {
    slot: number;
    val: number;
    date: string;
}

export interface SeasonalSeries {
    key: string;
    label: string;
    isCurrent: boolean;
    points: SeasonalPoint[];
    pointMap: Map<number, SeasonalPoint>;
    firstSlot: number;
    finalSlot: number;
    finalVal: number;
    subReturns: Record<number, number | null>;
}

export interface SeasonalAxisTick {
    slot: number;
    label: string;
}

export interface SeasonalTableColumn {
    id: number;
    label: string;
}

export interface SeasonalDataset {
    range: SeasonalRange;
    metric: SeasonalMetric;
    series: SeasonalSeries[];
    maxSlot: number;
    ticks: SeasonalAxisTick[];
    dividers: number[];
    cycleLabel: string;
    tableCols: SeasonalTableColumn[];
    formatSlot: (slot: number) => string;
}

export interface SeasonalChartRow {
    slot: number;
    slotLabel: string;
    [seriesKey: string]: number | string | null | undefined;
}

export interface SeasonalAverageSeries {
    key: string;
    label: string;
    poolSize: number;
    points: Array<{ slot: number; val: number }>;
    pointMap: Map<number, number>;
    firstSlot: number;
    finalSlot: number;
    finalVal: number;
}

export interface BadgeLayoutInput {
    key: string;
    label: string;
    valText: string;
    color: string;
    rawY: number;
    isCurrent: boolean;
}

export interface BadgeLayoutItem extends BadgeLayoutInput {
    y: number;
}

export interface NiceYAxisDomain {
    yMin: number;
    yMax: number;
    ticks: number[];
}

export interface TableColumnSummary {
    average: number | null;
    winRate: number | null;
}

export interface SeasonalTableSummaries {
    byColumn: Record<number, TableColumnSummary>;
    total: TableColumnSummary;
}

export const AVERAGE_SERIES_KEY = '__SEASONAL_AVG__';

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const DAYS_IN_LEAP_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

// Canonical 366-day leap-year offsets so Feb 29 = 59 and Mar 1 = 60 across every year.
export const LEAP_MONTH_OFFSETS = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335] as const;

export const DARK_SEASONAL_PALETTE = [
    '#facc15', // gold
    '#22c55e', // emerald
    '#22d3ee', // cyan
    '#fb923c', // orange
    '#f43f5e', // rose
    '#a78bfa', // violet
    '#2dd4bf', // teal
    '#f472b6', // pink
] as const;

export const LIGHT_SEASONAL_PALETTE = [
    '#b45309', // amber-700
    '#059669', // emerald-600
    '#0891b2', // cyan-600
    '#ea580c', // orange-600
    '#e11d48', // rose-600
    '#7c3aed', // violet-600
    '#0f766e', // teal-700
    '#c026d3', // fuchsia-600
] as const;

const VALID_RANGES = new Set<string>(['1M', '3M', '6M', 'YTD', '1Y', '2Y', '3Y', '5Y', 'ALL']);

export function normalizeSeasonalRange(range: string): SeasonalRange {
    const upper = (range || '').trim().toUpperCase();
    return VALID_RANGES.has(upper) ? (upper as SeasonalRange) : '1Y';
}

export function parseIsoDateParts(dateStr: string): IsoDateParts | null {
    if (typeof dateStr !== 'string') return null;
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/.exec(dateStr.trim());
    if (!match) return null;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
    if (month < 1 || month > 12 || day < 1) return null;

    const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const maxDay = month === 2 ? (isLeap ? 29 : 28) : DAYS_IN_LEAP_MONTH[month - 1];
    if (day > maxDay) return null;

    return { year, monthIndex: month - 1, day };
}

export function canonicalDayOfYear(monthIndex: number, day: number): number {
    const safeMonth = Math.max(0, Math.min(11, monthIndex));
    const safeDay = Math.max(1, Math.min(DAYS_IN_LEAP_MONTH[safeMonth], day));
    return LEAP_MONTH_OFFSETS[safeMonth] + (safeDay - 1);
}

export function formatCanonicalDay(slot: number): string {
    const clamped = Math.max(0, Math.min(365, Math.round(slot)));
    for (let m = 11; m >= 0; m--) {
        if (clamped >= LEAP_MONTH_OFFSETS[m]) {
            const day = clamped - LEAP_MONTH_OFFSETS[m] + 1;
            return `${day} ${MONTH_NAMES[m]}`;
        }
    }
    return '1 Jan';
}

interface NormalizedInputPoint {
    date: string;
    parts: IsoDateParts;
    sortKey: number;
    value: number;
    invested: number;
    nav: number;
}

function isPointValidForMetric(pt: NormalizedInputPoint, metric: SeasonalMetric): boolean {
    if (metric === 'twr') {
        return Number.isFinite(pt.nav) && pt.nav > 0;
    }
    if (metric === 'valuePct') {
        return Number.isFinite(pt.value) && pt.value > 0.01;
    }
    return Number.isFinite(pt.value);
}

function computeMetricValue(
    pt: NormalizedInputPoint,
    basePt: NormalizedInputPoint | null,
    metric: SeasonalMetric
): number | null {
    if (!basePt || !isPointValidForMetric(pt, metric) || !isPointValidForMetric(basePt, metric)) {
        return null;
    }
    let result: number;
    if (metric === 'twr') {
        result = ((pt.nav / basePt.nav) - 1) * 100;
    } else if (metric === 'valuePct') {
        result = ((pt.value / basePt.value) - 1) * 100;
    } else {
        result = pt.value - basePt.value;
    }
    return Number.isFinite(result) ? result : null;
}

function daysBetweenUtc(
    startYear: number,
    startMonthIndex: number,
    startDay: number,
    endYear: number,
    endMonthIndex: number,
    endDay: number
): number {
    const startMs = Date.UTC(startYear, startMonthIndex, startDay);
    const endMs = Date.UTC(endYear, endMonthIndex, endDay);
    return Math.round((endMs - startMs) / 86400000);
}

export function getSeasonalGroupDescriptor(
    parts: IsoDateParts,
    range: SeasonalRange,
    latestYear: number,
    latestMonthIndex: number
): { key: string; label: string; isCurrent: boolean; slot: number; subCol: number } {
    return getGroupDescriptor(parts, range, latestYear, latestMonthIndex);
}

function getGroupDescriptor(
    parts: IsoDateParts,
    range: SeasonalRange,
    latestYear: number,
    latestMonthIndex: number
): { key: string; label: string; isCurrent: boolean; slot: number; subCol: number } {
    if (range === '1Y' || range === 'ALL' || range === 'YTD') {
        return {
            key: String(parts.year),
            label: String(parts.year),
            isCurrent: parts.year === latestYear,
            slot: canonicalDayOfYear(parts.monthIndex, parts.day),
            subCol: parts.monthIndex,
        };
    }

    if (range === '1M') {
        const key = `${parts.year}-${String(parts.monthIndex + 1).padStart(2, '0')}`;
        const latestKey = `${latestYear}-${String(latestMonthIndex + 1).padStart(2, '0')}`;
        return {
            key,
            label: `${MONTH_NAMES[parts.monthIndex]} '${String(parts.year).slice(2)}`,
            isCurrent: key === latestKey,
            slot: Math.max(0, Math.min(30, parts.day - 1)),
            subCol: Math.min(4, Math.floor((parts.day - 1) / 7)),
        };
    }

    if (range === '3M') {
        const q = Math.floor(parts.monthIndex / 3) + 1;
        const latestQ = Math.floor(latestMonthIndex / 3) + 1;
        const key = `${parts.year}-Q${q}`;
        const latestKey = `${latestYear}-Q${latestQ}`;
        const qStartMonth = (q - 1) * 3;
        const slot = Math.max(
            0,
            Math.min(91, daysBetweenUtc(parts.year, qStartMonth, 1, parts.year, parts.monthIndex, parts.day))
        );
        return {
            key,
            label: `Q${q} '${String(parts.year).slice(2)}`,
            isCurrent: key === latestKey,
            slot,
            subCol: parts.monthIndex % 3,
        };
    }

    if (range === '6M') {
        const h = parts.monthIndex < 6 ? 1 : 2;
        const latestH = latestMonthIndex < 6 ? 1 : 2;
        const key = `${parts.year}-H${h}`;
        const latestKey = `${latestYear}-H${latestH}`;
        const hStartMonth = (h - 1) * 6;
        const slot = Math.max(
            0,
            Math.min(183, daysBetweenUtc(parts.year, hStartMonth, 1, parts.year, parts.monthIndex, parts.day))
        );
        return {
            key,
            label: `H${h} '${String(parts.year).slice(2)}`,
            isCurrent: key === latestKey,
            slot,
            subCol: parts.monthIndex % 6,
        };
    }

    const span = range === '2Y' ? 2 : range === '3Y' ? 3 : 5;
    const blockIdx = Math.max(0, Math.floor((latestYear - parts.year) / span));
    const blockEnd = latestYear - blockIdx * span;
    const blockStart = blockEnd - span + 1;
    const yOff = Math.max(0, Math.min(span - 1, parts.year - blockStart));
    const slot = yOff * 366 + canonicalDayOfYear(parts.monthIndex, parts.day);
    return {
        key: `${blockStart}-${blockEnd}`,
        label: `${blockStart}–${String(blockEnd).slice(2)}`,
        isCurrent: blockIdx === 0,
        slot,
        subCol: yOff,
    };
}

export function getSeasonalAxisConfig(
    range: SeasonalRange,
    latestParts: IsoDateParts
): {
    maxSlot: number;
    ticks: SeasonalAxisTick[];
    dividers: number[];
    cycleLabel: string;
    tableCols: SeasonalTableColumn[];
    formatSlot: (slot: number) => string;
} {
    return getAxisConfig(range, latestParts);
}

function getAxisConfig(
    range: SeasonalRange,
    latestParts: IsoDateParts
): {
    maxSlot: number;
    ticks: SeasonalAxisTick[];
    dividers: number[];
    cycleLabel: string;
    tableCols: SeasonalTableColumn[];
    formatSlot: (slot: number) => string;
} {
    if (range === '1Y' || range === 'ALL' || range === 'YTD') {
        const isYtd = range === 'YTD';
        const todayDoy = canonicalDayOfYear(latestParts.monthIndex, latestParts.day);
        const maxSlot = isYtd ? Math.max(1, todayDoy) : 365;
        const visibleMonths = isYtd ? latestParts.monthIndex + 1 : 12;

        const ticks: SeasonalAxisTick[] = [];
        const tableCols: SeasonalTableColumn[] = [];
        for (let m = 0; m < visibleMonths; m++) {
            ticks.push({ slot: LEAP_MONTH_OFFSETS[m], label: MONTH_NAMES[m] });
            tableCols.push({ id: m, label: MONTH_NAMES[m] });
        }

        const dividers = [91, 182, 274].filter(s => s <= maxSlot);
        const cycleLabel = isYtd
            ? `Year-to-Date Overlay (1 Jan – ${latestParts.day} ${MONTH_NAMES[latestParts.monthIndex]})`
            : range === 'ALL'
                ? 'Annual Cycles (All History, Jan–Dec)'
                : 'Annual Cycles (Jan–Dec)';

        return {
            maxSlot,
            ticks,
            dividers,
            cycleLabel,
            tableCols,
            formatSlot: formatCanonicalDay,
        };
    }

    if (range === '1M') {
        return {
            maxSlot: 30,
            ticks: [0, 4, 9, 14, 19, 24, 29].map(s => ({ slot: s, label: `Day ${s + 1}` })),
            dividers: [7, 14, 21, 28],
            cycleLabel: 'Monthly Cycles (Day 1–31)',
            tableCols: [
                { id: 0, label: 'W1 (1–7)' },
                { id: 1, label: 'W2 (8–14)' },
                { id: 2, label: 'W3 (15–21)' },
                { id: 3, label: 'W4 (22–28)' },
                { id: 4, label: 'W5 (29+)' },
            ],
            formatSlot: s => `Day ${Math.round(s) + 1}`,
        };
    }

    if (range === '3M') {
        return {
            maxSlot: 91,
            ticks: [
                { slot: 0, label: 'Month 1' },
                { slot: 31, label: 'Month 2' },
                { slot: 61, label: 'Month 3' },
            ],
            dividers: [31, 61],
            cycleLabel: 'Quarterly Cycles (Q1–Q4)',
            tableCols: [
                { id: 0, label: 'Month 1' },
                { id: 1, label: 'Month 2' },
                { id: 2, label: 'Month 3' },
            ],
            formatSlot: s => `Day ${Math.round(s) + 1} of Quarter`,
        };
    }

    if (range === '6M') {
        return {
            maxSlot: 183,
            ticks: [
                { slot: 0, label: 'M1' },
                { slot: 31, label: 'M2' },
                { slot: 61, label: 'M3' },
                { slot: 92, label: 'M4' },
                { slot: 122, label: 'M5' },
                { slot: 153, label: 'M6' },
            ],
            dividers: [61, 122],
            cycleLabel: 'Half-Year Cycles (H1 / H2)',
            tableCols: [0, 1, 2, 3, 4, 5].map(i => ({ id: i, label: `Month ${i + 1}` })),
            formatSlot: s => `Day ${Math.round(s) + 1} of Half`,
        };
    }

    const span = range === '2Y' ? 2 : range === '3Y' ? 3 : 5;
    const maxSlot = span * 366 - 1;
    const ticks: SeasonalAxisTick[] = [];
    const dividers: number[] = [];
    const tableCols: SeasonalTableColumn[] = [];
    for (let yOff = 0; yOff < span; yOff++) {
        ticks.push({ slot: yOff * 366, label: `Y${yOff + 1} Jan` });
        if (span <= 3) {
            ticks.push({ slot: yOff * 366 + 182, label: `Y${yOff + 1} Jul` });
        }
        if (yOff > 0) {
            dividers.push(yOff * 366);
        }
        tableCols.push({ id: yOff, label: `Year ${yOff + 1}` });
    }

    return {
        maxSlot,
        ticks,
        dividers,
        cycleLabel: `${span}-Year Multi-Year Cycles`,
        tableCols,
        formatSlot: s => {
            const safe = Math.max(0, Math.round(s));
            const yOff = Math.floor(safe / 366) + 1;
            return `Y${yOff} · ${formatCanonicalDay(safe % 366)}`;
        },
    };
}

export function buildSeasonalDataset(
    evolution: EvolutionInputPoint[] | undefined,
    rawRange: string,
    metric: SeasonalMetric
): SeasonalDataset {
    const range = normalizeSeasonalRange(rawRange);
    const emptyAxis = getAxisConfig(range, { year: 2026, monthIndex: 11, day: 31 });

    if (!evolution || evolution.length === 0) {
        return {
            range,
            metric,
            series: [],
            maxSlot: emptyAxis.maxSlot,
            ticks: emptyAxis.ticks,
            dividers: emptyAxis.dividers,
            cycleLabel: emptyAxis.cycleLabel,
            tableCols: emptyAxis.tableCols,
            formatSlot: emptyAxis.formatSlot,
        };
    }

    // Normalize, validate, deduplicate by date, and sort chronologically
    const byDate = new Map<string, NormalizedInputPoint>();
    for (const pt of evolution) {
        if (!pt || !Number.isFinite(pt.value)) continue;
        const parts = parseIsoDateParts(pt.date);
        if (!parts) continue;
        const normalizedDate = `${parts.year}-${String(parts.monthIndex + 1).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
        const sortKey = parts.year * 10000 + (parts.monthIndex + 1) * 100 + parts.day;
        const navVal = typeof pt.nav === 'number' && Number.isFinite(pt.nav) ? pt.nav : 0;
        const investedVal = Number.isFinite(pt.invested) ? pt.invested : 0;
        byDate.set(normalizedDate, {
            date: normalizedDate,
            parts,
            sortKey,
            value: pt.value,
            invested: investedVal,
            nav: navVal,
        });
    }

    const sorted = Array.from(byDate.values()).sort((a, b) => a.sortKey - b.sortKey);
    if (sorted.length === 0) {
        return {
            range,
            metric,
            series: [],
            maxSlot: emptyAxis.maxSlot,
            ticks: emptyAxis.ticks,
            dividers: emptyAxis.dividers,
            cycleLabel: emptyAxis.cycleLabel,
            tableCols: emptyAxis.tableCols,
            formatSlot: emptyAxis.formatSlot,
        };
    }

    const latestPt = sorted[sorted.length - 1];
    const axis = getAxisConfig(range, latestPt.parts);
    const todayDoy = canonicalDayOfYear(latestPt.parts.monthIndex, latestPt.parts.day);
    const isYtd = range === 'YTD';

    interface RawEntry {
        index: number;
        pt: NormalizedInputPoint;
        slot: number;
        subCol: number;
    }

    interface GroupBucket {
        key: string;
        label: string;
        isCurrent: boolean;
        firstIndex: number;
        entries: RawEntry[];
    }

    const groups = new Map<string, GroupBucket>();

    for (let i = 0; i < sorted.length; i++) {
        const pt = sorted[i];
        const desc = getGroupDescriptor(pt.parts, range, latestPt.parts.year, latestPt.parts.monthIndex);
        if (isYtd && desc.slot > todayDoy) {
            continue;
        }
        let group = groups.get(desc.key);
        if (!group) {
            group = {
                key: desc.key,
                label: desc.label,
                isCurrent: desc.isCurrent,
                firstIndex: i,
                entries: [],
            };
            groups.set(desc.key, group);
        }
        group.entries.push({
            index: i,
            pt,
            slot: desc.slot,
            subCol: desc.subCol,
        });
    }

    const series: SeasonalSeries[] = [];

    for (const group of groups.values()) {
        // Prefer the immediately preceding point before this period starts when valid for the chosen metric.
        const prevIndex = group.firstIndex - 1;
        const candidatePrior = prevIndex >= 0 ? sorted[prevIndex] : null;
        let basePt: NormalizedInputPoint | null =
            candidatePrior && isPointValidForMetric(candidatePrior, metric) ? candidatePrior : null;

        if (!basePt) {
            for (const entry of group.entries) {
                if (isPointValidForMetric(entry.pt, metric)) {
                    basePt = entry.pt;
                    break;
                }
            }
        }

        const pointMap = new Map<number, SeasonalPoint>();
        const subBuckets = new Map<number, { firstEntry: RawEntry; lastEntry: RawEntry }>();

        for (const entry of group.entries) {
            const val = computeMetricValue(entry.pt, basePt, metric);
            if (val !== null) {
                pointMap.set(entry.slot, {
                    slot: entry.slot,
                    val,
                    date: entry.pt.date,
                });
            }

            const existingSub = subBuckets.get(entry.subCol);
            if (!existingSub) {
                subBuckets.set(entry.subCol, { firstEntry: entry, lastEntry: entry });
            } else {
                existingSub.lastEntry = entry;
            }
        }

        const points = Array.from(pointMap.values()).sort((a, b) => a.slot - b.slot);
        if (points.length === 0) {
            continue;
        }

        // Compute standalone sub-period returns from raw daily points before any downsampling.
        const subReturns: Record<number, number | null> = {};
        for (const col of axis.tableCols) {
            const bucket = subBuckets.get(col.id);
            if (!bucket) {
                subReturns[col.id] = null;
                continue;
            }
            const subPrevIdx = bucket.firstEntry.index - 1;
            const subPrior = subPrevIdx >= 0 ? sorted[subPrevIdx] : null;
            let subBase: NormalizedInputPoint | null =
                subPrior && isPointValidForMetric(subPrior, metric) ? subPrior : null;

            if (!subBase) {
                for (let idx = bucket.firstEntry.index; idx <= bucket.lastEntry.index; idx++) {
                    if (isPointValidForMetric(sorted[idx], metric)) {
                        subBase = sorted[idx];
                        break;
                    }
                }
            }

            let subEnd: NormalizedInputPoint | null = null;
            for (let idx = bucket.lastEntry.index; idx >= bucket.firstEntry.index; idx--) {
                if (isPointValidForMetric(sorted[idx], metric)) {
                    subEnd = sorted[idx];
                    break;
                }
            }

            subReturns[col.id] = subEnd ? computeMetricValue(subEnd, subBase, metric) : null;
        }

        const first = points[0];
        const last = points[points.length - 1];
        series.push({
            key: group.key,
            label: group.label,
            isCurrent: group.isCurrent,
            points,
            pointMap,
            firstSlot: first.slot,
            finalSlot: last.slot,
            finalVal: last.val,
            subReturns,
        });
    }

    return {
        range,
        metric,
        series,
        maxSlot: axis.maxSlot,
        ticks: axis.ticks,
        dividers: axis.dividers,
        cycleLabel: axis.cycleLabel,
        tableCols: axis.tableCols,
        formatSlot: axis.formatSlot,
    };
}

export function getDefaultSliderRange(seriesCount: number, rawRange: string): [number, number] {
    if (seriesCount <= 0) return [0, 0];
    const range = normalizeSeasonalRange(rawRange);
    const maxIdx = seriesCount - 1;
    if (range === 'ALL' || range === '2Y' || range === '3Y' || range === '5Y') {
        return [0, maxIdx];
    }
    const defaultWindow = 6;
    return [Math.max(0, seriesCount - defaultWindow), maxIdx];
}

export function getSeriesColor(
    series: Pick<SeasonalSeries, 'isCurrent'>,
    seriesIndex: number,
    polarity: ThemePolarity,
    primaryHex: string
): string {
    if (series.isCurrent) {
        return primaryHex || '#3b82f6';
    }
    const palette = polarity === 'dark' ? DARK_SEASONAL_PALETTE : LIGHT_SEASONAL_PALETTE;
    const safeIdx = Math.abs(seriesIndex) % palette.length;
    return palette[safeIdx];
}

export function computeAverageSeries(visibleSeries: SeasonalSeries[]): SeasonalAverageSeries | null {
    if (visibleSeries.length < 2) return null;

    const completed = visibleSeries.filter(s => !s.isCurrent);
    let pool = completed.length >= 2 ? completed : visibleSeries;
    if (completed.length >= 2) {
        const fullLengthCompleted = completed.filter(s => s.firstSlot <= 14);
        if (fullLengthCompleted.length >= 2) {
            pool = fullLengthCompleted;
        }
    }

    const includesIncomplete = pool.some(s => s.isCurrent);
    const maxAllowedSlot = includesIncomplete
        ? Math.min(...pool.map(s => s.finalSlot))
        : Math.max(...pool.map(s => s.finalSlot));

    const slotSet = new Set<number>();
    for (const s of pool) {
        for (const p of s.points) {
            if (p.slot <= maxAllowedSlot) {
                slotSet.add(p.slot);
            }
        }
    }

    const sortedSlots = Array.from(slotSet).sort((a, b) => a - b);
    if (sortedSlots.length === 0) return null;

    // Maintain last-known value per pool series so Feb 29, 28/30-day months, or single-day gaps never cause denominator jumps.
    const cursors = pool.map(() => ({ idx: 0, lastVal: null as number | null }));
    const points: Array<{ slot: number; val: number }> = [];
    const pointMap = new Map<number, number>();

    for (const slot of sortedSlots) {
        let sum = 0;
        let count = 0;

        for (let i = 0; i < pool.length; i++) {
            const ser = pool[i];
            const cur = cursors[i];

            while (cur.idx < ser.points.length && ser.points[cur.idx].slot <= slot) {
                cur.lastVal = ser.points[cur.idx].val;
                cur.idx += 1;
            }

            // Completed cycles hold their final close through maxAllowedSlot (e.g., Feb 28 -> Day 31 in 1M)
            // so shorter months/quarters never drop out of the denominator on Days 29-31.
            const withinWindow = includesIncomplete
                ? slot >= ser.firstSlot && slot <= ser.finalSlot
                : slot >= ser.firstSlot;

            if (withinWindow && cur.lastVal !== null && Number.isFinite(cur.lastVal)) {
                sum += cur.lastVal;
                count += 1;
            }
        }

        if (count > 0) {
            const avgVal = sum / count;
            points.push({ slot, val: avgVal });
            pointMap.set(slot, avgVal);
        }
    }

    if (points.length === 0) return null;
    const first = points[0];
    const last = points[points.length - 1];

    return {
        key: AVERAGE_SERIES_KEY,
        label: completed.length >= 2 ? `Avg (${pool.length})` : 'Avg',
        poolSize: pool.length,
        points,
        pointMap,
        firstSlot: first.slot,
        finalSlot: last.slot,
        finalVal: last.val,
    };
}

export function buildChartRows(
    visibleSeries: SeasonalSeries[],
    averageSeries: SeasonalAverageSeries | null,
    dataset: Pick<SeasonalDataset, 'maxSlot' | 'ticks' | 'dividers' | 'formatSlot'>
): SeasonalChartRow[] {
    if (visibleSeries.length === 0) return [];

    const stride = dataset.maxSlot > 400 ? Math.max(1, Math.ceil(dataset.maxSlot / 366)) : 1;
    const requiredSlots = new Set<number>([0]);
    for (const tick of dataset.ticks) requiredSlots.add(tick.slot);
    for (const div of dataset.dividers) requiredSlots.add(div);

    const gridSlotSet = new Set<number>();
    let minActiveSlot = Infinity;
    let maxActiveSlot = -Infinity;

    for (const ser of visibleSeries) {
        if (ser.firstSlot < minActiveSlot) minActiveSlot = ser.firstSlot;
        if (ser.finalSlot > maxActiveSlot) maxActiveSlot = ser.finalSlot;
        gridSlotSet.add(ser.firstSlot);
        gridSlotSet.add(ser.finalSlot);

        if (stride === 1) {
            for (const p of ser.points) {
                gridSlotSet.add(p.slot);
            }
        } else {
            let lastBucket = -1;
            for (const p of ser.points) {
                const isBoundary =
                    p.slot === ser.firstSlot || p.slot === ser.finalSlot || requiredSlots.has(p.slot);
                const bucket = Math.floor(p.slot / stride);
                if (isBoundary || bucket !== lastBucket) {
                    gridSlotSet.add(p.slot);
                    lastBucket = bucket;
                }
            }
        }
    }

    if (averageSeries) {
        if (averageSeries.firstSlot < minActiveSlot) minActiveSlot = averageSeries.firstSlot;
        if (averageSeries.finalSlot > maxActiveSlot) maxActiveSlot = averageSeries.finalSlot;
        gridSlotSet.add(averageSeries.firstSlot);
        gridSlotSet.add(averageSeries.finalSlot);

        if (stride === 1) {
            for (const p of averageSeries.points) {
                gridSlotSet.add(p.slot);
            }
        } else {
            let lastAvgBucket = -1;
            for (const p of averageSeries.points) {
                const isBoundary =
                    p.slot === averageSeries.firstSlot ||
                    p.slot === averageSeries.finalSlot ||
                    requiredSlots.has(p.slot);
                const bucket = Math.floor(p.slot / stride);
                if (isBoundary || bucket !== lastAvgBucket) {
                    gridSlotSet.add(p.slot);
                    lastAvgBucket = bucket;
                }
            }
        }
    }

    if (Number.isFinite(minActiveSlot) && Number.isFinite(maxActiveSlot)) {
        for (const req of requiredSlots) {
            if (req >= minActiveSlot && req <= maxActiveSlot) {
                gridSlotSet.add(req);
            }
        }
    }

    const sortedSlots = Array.from(gridSlotSet).sort((a, b) => a - b);
    const cursors = visibleSeries.map(() => ({ idx: 0, lastVal: null as number | null }));
    const avgCursor = { idx: 0, lastVal: null as number | null };

    return sortedSlots.map(slot => {
        const row: SeasonalChartRow = {
            slot,
            slotLabel: dataset.formatSlot(slot),
        };

        for (let i = 0; i < visibleSeries.length; i++) {
            const ser = visibleSeries[i];
            const cur = cursors[i];

            while (cur.idx < ser.points.length && ser.points[cur.idx].slot <= slot) {
                cur.lastVal = ser.points[cur.idx].val;
                cur.idx += 1;
            }

            if (slot < ser.firstSlot || slot > ser.finalSlot) {
                row[ser.key] = null;
            } else {
                const exact = ser.pointMap.get(slot)?.val;
                const val = exact !== undefined ? exact : cur.lastVal;
                row[ser.key] = val !== null && Number.isFinite(val) ? val : null;
            }
        }

        if (averageSeries) {
            while (avgCursor.idx < averageSeries.points.length && averageSeries.points[avgCursor.idx].slot <= slot) {
                avgCursor.lastVal = averageSeries.points[avgCursor.idx].val;
                avgCursor.idx += 1;
            }

            if (slot < averageSeries.firstSlot || slot > averageSeries.finalSlot) {
                row[averageSeries.key] = null;
            } else {
                const exactAvg = averageSeries.pointMap.get(slot);
                const avgVal = exactAvg !== undefined ? exactAvg : avgCursor.lastVal;
                row[averageSeries.key] = avgVal !== null && Number.isFinite(avgVal) ? avgVal : null;
            }
        }

        return row;
    });
}

export function computeNiceYAxisDomain(
    visibleSeries: SeasonalSeries[],
    averageSeries: SeasonalAverageSeries | null,
    metric: SeasonalMetric,
    options?: { minSpan?: number }
): NiceYAxisDomain {
    let minVal = 0;
    let maxVal = 0;

    for (const ser of visibleSeries) {
        for (const p of ser.points) {
            if (p.val < minVal) minVal = p.val;
            if (p.val > maxVal) maxVal = p.val;
        }
    }
    if (averageSeries) {
        for (const p of averageSeries.points) {
            if (p.val < minVal) minVal = p.val;
            if (p.val > maxVal) maxVal = p.val;
        }
    }

    const rawSpan = maxVal - minVal;
    const minSpan = options?.minSpan ?? (metric === 'valueDelta' ? 100 : 2);
    if (rawSpan < minSpan) {
        const pad = minSpan / 2;
        minVal = Math.min(0, minVal - pad);
        maxVal = Math.max(0, maxVal + pad);
    } else {
        const pad = rawSpan * 0.12;
        if (minVal < 0) minVal -= pad;
        if (maxVal > 0) maxVal += pad;
    }

    if (minVal === 0 && maxVal === 0) {
        minVal = -1;
        maxVal = 1;
    }

    const span = maxVal - minVal;
    const roughStep = span / 5;
    const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
    const niceStep =
        [1, 2, 2.5, 5, 10]
            .map(m => m * magnitude)
            .find(candidate => candidate >= roughStep) ?? roughStep;

    const niceMin = Math.min(0, Math.floor(minVal / niceStep) * niceStep);
    const niceMax = Math.max(0, Math.ceil(maxVal / niceStep) * niceStep);

    const ticks: number[] = [];
    const epsilon = niceStep * 1e-6;
    for (let v = niceMin; v <= niceMax + epsilon; v += niceStep) {
        const rounded = Math.abs(v) < epsilon ? 0 : Number(v.toFixed(6));
        ticks.push(rounded);
    }

    return {
        yMin: niceMin,
        yMax: niceMax,
        ticks,
    };
}

export function selectBadgesWithinBudget(
    items: BadgeLayoutInput[],
    maxBadges: number,
    prioritizedKey?: string | null
): { items: BadgeLayoutInput[]; hiddenCount: number } {
    if (maxBadges <= 0) return { items: [], hiddenCount: items.length };
    if (items.length <= maxBadges) return { items, hiddenCount: 0 };

    const selectedKeys = new Set<string>();
    const chosen: BadgeLayoutInput[] = [];

    const add = (item: BadgeLayoutInput | undefined) => {
        if (!item || selectedKeys.has(item.key) || chosen.length >= maxBadges) return;
        selectedKeys.add(item.key);
        chosen.push(item);
    };

    if (prioritizedKey) {
        add(items.find(it => it.key === prioritizedKey));
    }
    add(items.find(it => it.isCurrent));
    add(items.find(it => it.key === AVERAGE_SERIES_KEY));

    const byY = items.slice().sort((a, b) => a.rawY - b.rawY);
    add(byY[0]);
    add(byY[byY.length - 1]);

    for (let i = items.length - 1; i >= 0 && chosen.length < maxBadges; i--) {
        add(items[i]);
    }

    return {
        items: chosen,
        hiddenCount: items.length - chosen.length,
    };
}

export function resolveBadgeCollisions(
    items: BadgeLayoutInput[],
    minY: number,
    maxY: number,
    minGap = 22
): BadgeLayoutItem[] {
    if (items.length === 0) return [];

    const low = Math.min(minY, maxY);
    const high = Math.max(minY, maxY);
    const availableSpan = high - low;
    const effectiveGap = items.length > 1 ? Math.min(minGap, Math.max(12, availableSpan / (items.length - 1))) : minGap;

    const sorted: BadgeLayoutItem[] = items
        .map(it => ({
            ...it,
            y: Math.max(low, Math.min(high, it.rawY)),
        }))
        .sort((a, b) => a.rawY - b.rawY);

    for (let i = 1; i < sorted.length; i++) {
        if (sorted[i].y < sorted[i - 1].y + effectiveGap) {
            sorted[i].y = sorted[i - 1].y + effectiveGap;
        }
    }

    if (sorted[sorted.length - 1].y > high) {
        sorted[sorted.length - 1].y = high;
        for (let i = sorted.length - 2; i >= 0; i--) {
            if (sorted[i].y > sorted[i + 1].y - effectiveGap) {
                sorted[i].y = sorted[i + 1].y - effectiveGap;
            }
        }
    }

    for (let i = 0; i < sorted.length; i++) {
        sorted[i].y = Math.max(low, Math.min(high, sorted[i].y));
    }

    return sorted;
}

function summarizeValues(values: number[]): TableColumnSummary {
    if (values.length === 0) {
        return { average: null, winRate: null };
    }
    let sum = 0;
    let wins = 0;
    for (const v of values) {
        sum += v;
        if (v > 1e-6) wins += 1;
    }
    return {
        average: sum / values.length,
        winRate: (wins / values.length) * 100,
    };
}

export function computeTableSummaries(
    selectedSeries: SeasonalSeries[],
    tableCols: SeasonalTableColumn[]
): SeasonalTableSummaries {
    const byColumn: Record<number, TableColumnSummary> = {};
    for (const col of tableCols) {
        const vals: number[] = [];
        for (const s of selectedSeries) {
            const v = s.subReturns[col.id];
            if (typeof v === 'number' && Number.isFinite(v)) {
                vals.push(v);
            }
        }
        byColumn[col.id] = summarizeValues(vals);
    }

    const totalVals = selectedSeries
        .map(s => s.finalVal)
        .filter(v => typeof v === 'number' && Number.isFinite(v));

    return {
        byColumn,
        total: summarizeValues(totalVals),
    };
}
