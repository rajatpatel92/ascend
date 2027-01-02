'use client';

import {
    useEffect,
    useMemo,
    useRef,
    useState,
    type FormEvent,
    type KeyboardEvent,
} from 'react';
import { MdAdd, MdClose, MdDeleteOutline, MdSave } from 'react-icons/md';
import { useCurrency } from '@/context/CurrencyContext';
import type {
    FireGuardrailStrategy,
    FireJurisdiction,
    FireRegime,
    FireSimMode,
    LifecycleCashflowEvent,
    TaxDrawdownOrder,
} from '@/lib/fire-montecarlo';
import { createDefaultStochasticConfig, type FireStochasticConfig } from '@/lib/fire-profiles';
import styles from './StochasticFireLab.module.css';

interface PercentilePoint {
    year: number;
    age: number;
    phase: string;
    p10: number;
    p25: number;
    p50: number;
    p75: number;
    p90: number;
    regimePath?: number;
}

interface DecumulationStackRow {
    year: number;
    age: number;
    phase: string;
    targetSpend: number;
    govIncome: number;
    taxableDraw: number;
    taxDeferredDraw: number;
    taxFreeDraw: number;
    mandatoryMinDraw: number;
    estimatedTax: number;
    taxableBalance: number;
    taxDeferredBalance: number;
    taxFreeBalance: number;
    totalBalance: number;
}

interface SimulateResponse {
    currency: string;
    calibration: {
        portfolioTotal: number;
        equityValue: number;
        fixedIncomeAndCashValue: number;
        fixedIncomeInstrumentsValue: number;
        equityPct: number;
        fixedIncomePct: number;
        taxContainers: { taxable: number; taxDeferred: number; taxFree: number };
        rsuWindfallEvents: LifecycleCashflowEvent[];
    };
    simulation: {
        mode: FireSimMode;
        regime: FireRegime;
        guardrail: FireGuardrailStrategy;
        drawdownOrder: TaxDrawdownOrder;
        jurisdiction: FireJurisdiction;
        pathsRun: number;
        seed: number;
        equityPct: number;
        retireYear: number;
        retireAge: number;
        horizonAge: number;
        successRatePct: number;
        terminalWealthP50: number;
        terminalWealthP10: number;
        terminalWealthP90: number;
        sustainableMonthlySpend: number;
        spendBandLowMonthly: number;
        spendBandHighMonthly: number;
        lifetimeTaxTotal: number;
        proRataBaselineTaxTotal: number;
        lifetimeTaxDragSaved: number;
        mandatoryStartAge: number;
        percentileSeries: PercentilePoint[];
        decumulationStack: DecumulationStackRow[];
        regimeComparisons: Array<{
            regime: '1966' | '1973' | '2000' | '2022';
            label: string;
            terminalWealth: number;
            survived: boolean;
        }>;
    };
}

interface OwnerOption {
    id: string;
    name: string;
    taxJurisdiction: string;
}

const DIALOG_CLOSEDBY_ATTR = { closedby: 'any' } as Record<string, string>;

const REGIME_OPTIONS: ReadonlyArray<{ id: FireRegime; label: string }> = [
    { id: 'bootstrap', label: '1926–2026 Bootstrap' },
    { id: '1966', label: '1966 Stagflation' },
    { id: '2000', label: '2000 Dot-Com + GFC' },
    { id: '1973', label: '1973 High Inflation' },
    { id: '2022', label: '2022 Bond+Equity Shock' },
];

function attachDialogLightDismiss(dialog: HTMLDialogElement | null): (() => void) | undefined {
    if (!dialog || typeof HTMLDialogElement === 'undefined') return undefined;
    if ('closedBy' in HTMLDialogElement.prototype) return undefined;

    const isOutside = (e: PointerEvent) => {
        const rect = dialog.getBoundingClientRect();
        return e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom;
    };

    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) dialog.close();
        pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
    };
}

export interface StochasticFireLabProps {
    mode: 'monte_carlo' | 'regime';
    monthlyContribution: number;
    monthlySpend: number;
    retireYear: number;
    inflationRate: number;
    expectedReturn: number;
    config?: FireStochasticConfig;
    hasUnsavedChanges: boolean;
    isSavingProfile: boolean;
    onChangeConfig: (next: FireStochasticConfig) => void;
    onChangeRetireYear: (year: number) => void;
    onChangeMonthlySpend: (spend: number) => void;
    onSaveProfile: () => void;
}

export default function StochasticFireLab({
    mode,
    monthlyContribution,
    monthlySpend,
    retireYear,
    inflationRate,
    expectedReturn,
    config,
    hasUnsavedChanges,
    isSavingProfile,
    onChangeConfig,
    onChangeRetireYear,
    onChangeMonthlySpend,
    onSaveProfile,
}: StochasticFireLabProps) {
    const { currency, format } = useCurrency();
    const resolvedConfig = useMemo(() => config ?? createDefaultStochasticConfig(), [config]);

    const [owners, setOwners] = useState<OwnerOption[]>([]);
    const [selectedOwnerId, setSelectedOwnerId] = useState('');
    const [useAutoEquity, setUseAutoEquity] = useState(config?.equityPct === undefined);
    const [simData, setSimData] = useState<SimulateResponse | null>(null);
    const [isSimulating, setIsSimulating] = useState(true);
    const [simError, setSimError] = useState<string | null>(null);

    const [chartTab, setChartTab] = useState<'fan' | 'stack'>('fan');
    const fanTabRef = useRef<HTMLButtonElement>(null);
    const stackTabRef = useRef<HTMLButtonElement>(null);
    const [scrubIdx, setScrubIdx] = useState<number>(15);

    const cfDialogRef = useRef<HTMLDialogElement>(null);
    const [cfName, setCfName] = useState('');
    const [cfAnnual, setCfAnnual] = useState('24000');
    const [cfStartYear, setCfStartYear] = useState(String(retireYear));
    const [cfEndYear, setCfEndYear] = useState(String(retireYear + 4));
    const [cfInflationAdj, setCfInflationAdj] = useState(true);

    const currentYear = new Date().getFullYear();

    useEffect(() => attachDialogLightDismiss(cfDialogRef.current), []);

    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            try {
                const res = await fetch('/api/owners', { signal: controller.signal, cache: 'no-store' });
                if (!controller.signal.aborted && res.ok) {
                    const list = (await res.json()) as OwnerOption[];
                    if (Array.isArray(list)) setOwners(list);
                }
            } catch {
                // Fail soft
            }
        };
        void run();
        return () => controller.abort();
    }, []);

    // Debounced simulation request to POST /api/analytics/fire/simulate
    useEffect(() => {
        const controller = new AbortController();
        const timer = window.setTimeout(() => {
            const run = async () => {
                setIsSimulating(true);
                setSimError(null);
                try {
                    const payload: Record<string, unknown> = {
                        currency,
                        monthlyContribution,
                        monthlySpend,
                        retireYear,
                        currentAge: resolvedConfig.currentAge,
                        horizonAge: resolvedConfig.horizonAge,
                        expectedReturnPct: expectedReturn,
                        inflationRatePct: inflationRate,
                        mode,
                        regime: resolvedConfig.regime,
                        guardrail: resolvedConfig.guardrail,
                        drawdownOrder: resolvedConfig.drawdownOrder,
                        jurisdiction: resolvedConfig.jurisdiction,
                        includeRsuWindfalls: resolvedConfig.includeRsuWindfalls,
                        lifecycleCashflows: resolvedConfig.lifecycleCashflows,
                        paths: 10000,
                    };
                    if (selectedOwnerId) payload.ownerId = selectedOwnerId;
                    if (!useAutoEquity) payload.equityPct = resolvedConfig.equityPct;

                    const res = await fetch('/api/analytics/fire/simulate', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        signal: controller.signal,
                        body: JSON.stringify(payload),
                    });
                    if (controller.signal.aborted) return;
                    const body = await res.json().catch(() => ({}));
                    if (!res.ok) {
                        throw new Error(
                            res.status === 403
                                ? 'Select an accessible household owner above to run the stochastic FIRE simulation.'
                                : body.error || `Simulation failed (HTTP ${res.status})`
                        );
                    }
                    setSimData(body as SimulateResponse);
                } catch (err) {
                    if (err instanceof DOMException && err.name === 'AbortError') return;
                    setSimError(err instanceof Error ? err.message : 'Unable to run FIRE simulation.');
                } finally {
                    if (!controller.signal.aborted) setIsSimulating(false);
                }
            };
            void run();
        }, 200);

        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [
        currency,
        selectedOwnerId,
        monthlyContribution,
        monthlySpend,
        retireYear,
        expectedReturn,
        inflationRate,
        mode,
        useAutoEquity,
        resolvedConfig,
    ]);

    const updateConfig = (patch: Partial<FireStochasticConfig>) => {
        onChangeConfig({ ...resolvedConfig, ...patch });
    };

    const handleChartTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft' || event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            const next = event.key === 'Home' ? 'fan' : event.key === 'End' ? 'stack' : chartTab === 'fan' ? 'stack' : 'fan';
            setChartTab(next);
            (next === 'fan' ? fanTabRef : stackTabRef).current?.focus();
        }
    };

    const handleAddCashflow = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const trimmed = cfName.trim();
        const amt = Number(cfAnnual);
        const startY = Number(cfStartYear) || retireYear;
        const endY = cfEndYear.trim() !== '' ? Number(cfEndYear) : null;
        if (!trimmed || !Number.isFinite(amt)) return;

        const nextItem: LifecycleCashflowEvent = {
            id: `cf-${Date.now().toString(36)}`,
            name: trimmed,
            startYear: startY,
            endYear: endY && endY >= startY ? endY : null,
            annualAmount: amt,
            inflationAdjusted: cfInflationAdj,
            enabled: true,
            source: 'MANUAL',
        };
        updateConfig({ lifecycleCashflows: [...resolvedConfig.lifecycleCashflows, nextItem] });
        setCfName('');
        cfDialogRef.current?.close();
    };

    const formatCompact = (value: number): string => {
        if (Math.abs(value) >= 1_000_000) {
            return format(value, { notation: 'compact', maximumFractionDigits: 2 });
        }
        if (Math.abs(value) >= 1_000) {
            return format(value, { notation: 'compact', maximumFractionDigits: 0 });
        }
        return format(value, { maximumFractionDigits: 0 });
    };

    const sim = simData?.simulation;
    const calibration = simData?.calibration;
    const series = useMemo(() => sim?.percentileSeries || [], [sim]);
    const clampedScrub = series.length > 0 ? Math.min(scrubIdx, series.length - 1) : 0;
    const scrubPoint = series[clampedScrub] || null;

    const succTone = !sim
        ? 'neutral'
        : sim.successRatePct >= 85
          ? 'success'
          : sim.successRatePct >= 70
            ? 'warning'
            : 'danger';

    const displayEquityPct = useAutoEquity && calibration ? Math.round(calibration.equityPct) : resolvedConfig.equityPct;

    // Fan Chart SVG coordinates
    const svgW = 760;
    const svgH = 300;
    const padL = 68;
    const padR = 20;
    const padT = 22;
    const padB = 38;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;

    const maxFanVal = useMemo(() => {
        if (series.length === 0) return 1000000;
        return (
            Math.max(
                100000,
                ...series.map((d) => Math.max(d.p90, d.regimePath ?? 0))
            ) * 1.06
        );
    }, [series]);

    const xFan = (i: number) => padL + (series.length <= 1 ? 0 : (i / (series.length - 1)) * plotW);
    const yFan = (v: number) => padT + plotH - (Math.max(0, v) / maxFanVal) * plotH;

    const fanPolygon = (upper: keyof PercentilePoint, lower: keyof PercentilePoint) => {
        const top = series.map((d, i) => `${xFan(i).toFixed(1)},${yFan(Number(d[upper]) || 0).toFixed(1)}`).join(' ');
        const bot = [...series]
            .reverse()
            .map((d, i) => `${xFan(series.length - 1 - i).toFixed(1)},${yFan(Number(d[lower]) || 0).toFixed(1)}`)
            .join(' ');
        return `${top} ${bot}`;
    };

    const fanLine = (key: 'p50' | 'regimePath') =>
        series
            .map((d, i) => `${i === 0 ? 'M' : 'L'}${xFan(i).toFixed(1)},${yFan(Number(d[key]) || 0).toFixed(1)}`)
            .join(' ');

    const retireIdx = series.findIndex((d) => d.year >= (sim?.retireYear ?? retireYear));
    const fanTickIndices = useMemo(() => {
        if (series.length <= 1) return [0];
        const step = Math.max(1, Math.floor((series.length - 1) / 4));
        const out: number[] = [];
        for (let i = 0; i < series.length; i += step) out.push(i);
        if (out[out.length - 1] !== series.length - 1) out.push(series.length - 1);
        return out;
    }, [series.length]);

    // Decumulation Stack SVG sampling (~8–10 bars across retirement years)
    const stackSampled = useMemo(() => {
        const all = sim?.decumulationStack || [];
        const retired = all.filter((r) => r.phase === 'RETIREMENT' || r.targetSpend > 0);
        const source = retired.length > 0 ? retired : all;
        if (source.length <= 10) return source;
        const mandatoryAge = sim?.mandatoryStartAge ?? 71;
        const picked: DecumulationStackRow[] = [];
        const step = Math.max(1, Math.floor((source.length - 1) / 8));
        for (let i = 0; i < source.length; i += step) picked.push(source[i]);
        const mandatoryRow = source.find((r) => r.age === mandatoryAge);
        if (mandatoryRow && !picked.some((r) => r.year === mandatoryRow.year)) {
            picked.push(mandatoryRow);
            picked.sort((a, b) => a.year - b.year);
        }
        return picked;
    }, [sim]);

    const maxStackVal = useMemo(() => {
        if (stackSampled.length === 0) return 100000;
        return (
            Math.max(
                10000,
                ...stackSampled.map((r) => r.govIncome + r.taxableDraw + r.taxDeferredDraw + r.taxFreeDraw)
            ) * 1.15
        );
    }, [stackSampled]);

    const yStack = (v: number) => padT + plotH - (Math.max(0, v) / maxStackVal) * plotH;
    const stackSlotW = stackSampled.length > 0 ? plotW / stackSampled.length : plotW;
    const stackBarW = Math.min(54, stackSlotW * 0.6);

    const spendBandText = !sim
        ? '—'
        : sim.guardrail === 'GUYTON_KLINGER'
          ? `GK Band: ${format(sim.spendBandLowMonthly, { maximumFractionDigits: 0 })} – ${format(sim.spendBandHighMonthly, { maximumFractionDigits: 0 })}`
          : sim.guardrail === 'VPW'
            ? 'Adjusts dynamically by age & mix'
            : sim.guardrail === 'CAPE_FLOOR_CEILING'
              ? `Floor/Ceiling: ${format(sim.spendBandLowMonthly, { maximumFractionDigits: 0 })} – ${format(sim.spendBandHighMonthly, { maximumFractionDigits: 0 })}`
              : 'Constant real-dollar withdrawal';

    return (
        <div className={styles.labStack}>
            {/* Calibration & Action Strip */}
            <div className={styles.metaRow}>
                {calibration && (
                    <span className={styles.calibPill}>
                        Auto-Calibrated: {Math.round(calibration.equityPct)}% Equity / {Math.round(calibration.fixedIncomePct)}% Fixed Income
                    </span>
                )}
                <span>Embedded 1926–2026 cohorts · Zero external API calls</span>
                {owners.length > 0 && (
                    <label className={styles.miniField} htmlFor="fire-lab-owner">
                        <span>Owner:</span>
                        <select
                            id="fire-lab-owner"
                            className={styles.select}
                            style={{ minHeight: '30px', padding: '0.2rem 0.5rem', fontSize: '0.74rem' }}
                            value={selectedOwnerId}
                            onChange={(e) => setSelectedOwnerId(e.target.value)}
                        >
                            <option value="">All Accessible</option>
                            {owners.map((o) => (
                                <option key={o.id} value={o.id}>
                                    {o.name} ({o.taxJurisdiction})
                                </option>
                            ))}
                        </select>
                    </label>
                )}
                {hasUnsavedChanges && (
                    <button
                        type="button"
                        className={styles.secondaryBtn}
                        disabled={isSavingProfile}
                        onClick={onSaveProfile}
                    >
                        <MdSave size={15} aria-hidden="true" />
                        {isSavingProfile ? 'Saving…' : 'Save to Profile'}
                    </button>
                )}
            </div>

            {simError && (
                <div role="alert" className={`${styles.banner} ${styles.bannerError}`}>
                    <span>{simError}</span>
                </div>
            )}

            {/* Controls Studio */}
            <section className={styles.card} aria-label="Stochastic simulation controls">
                <div className={styles.controlsGrid}>
                    <label className={styles.fieldGroup} htmlFor="fire-guardrail-select">
                        <span>Withdrawal Guardrail Strategy</span>
                        <select
                            id="fire-guardrail-select"
                            className={styles.select}
                            value={resolvedConfig.guardrail}
                            onChange={(e) => updateConfig({ guardrail: e.target.value as FireGuardrailStrategy })}
                        >
                            <option value="STATIC_SWR">Static Inflation-Adjusted SWR</option>
                            <option value="GUYTON_KLINGER">Guyton-Klinger Guardrails (±20%/±10%)</option>
                            <option value="VPW">Variable Percentage Withdrawal (VPW)</option>
                            <option value="CAPE_FLOOR_CEILING">CAPE Floor &amp; Ceiling Rule</option>
                        </select>
                    </label>

                    <label className={styles.fieldGroup} htmlFor="fire-drawdown-select">
                        <span>Tax-Container Drawdown Order</span>
                        <select
                            id="fire-drawdown-select"
                            className={styles.select}
                            value={resolvedConfig.drawdownOrder}
                            onChange={(e) => updateConfig({ drawdownOrder: e.target.value as TaxDrawdownOrder })}
                        >
                            <option value="TAXABLE_FIRST">Taxable &rarr; Tax-Deferred &rarr; Tax-Free</option>
                            <option value="RRSP_MELTDOWN">RRSP / 401k Meltdown First</option>
                            <option value="PRO_RATA">Pro-Rata (Baseline Comparison)</option>
                        </select>
                    </label>

                    <div className={styles.fieldGroup}>
                        <div className={styles.fieldLabelRow}>
                            <label htmlFor="fire-retire-year-slider">Target Retirement Year</label>
                            <span className={styles.fieldReadout}>{retireYear}</span>
                        </div>
                        <input
                            id="fire-retire-year-slider"
                            type="range"
                            className={styles.rangeSlider}
                            min={currentYear}
                            max={currentYear + 35}
                            step={1}
                            value={Math.min(currentYear + 35, Math.max(currentYear, retireYear))}
                            onChange={(e) => onChangeRetireYear(Number(e.target.value))}
                        />
                    </div>

                    <div className={styles.fieldGroup}>
                        <div className={styles.fieldLabelRow}>
                            <label htmlFor="fire-spend-slider">Monthly Spend (Today&apos;s {currency})</label>
                            <span className={styles.fieldReadout}>{format(monthlySpend, { maximumFractionDigits: 0 })}</span>
                        </div>
                        <input
                            id="fire-spend-slider"
                            type="range"
                            className={styles.rangeSlider}
                            min={1500}
                            max={Math.max(15000, Math.ceil(monthlySpend / 1000) * 1000 + 2000)}
                            step={250}
                            value={Math.max(1500, monthlySpend)}
                            onChange={(e) => onChangeMonthlySpend(Number(e.target.value))}
                        />
                    </div>
                </div>

                <div className={styles.controlsFooter}>
                    <div className={styles.regimeRow} role="group" aria-label="Historical stress regime">
                        <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>Stress Regime:</span>
                        {REGIME_OPTIONS.map((opt) => {
                            const effectiveRegime: FireRegime =
                                mode === 'regime' && resolvedConfig.regime === 'bootstrap'
                                    ? '2000'
                                    : resolvedConfig.regime;
                            const isActive = effectiveRegime === opt.id;
                            return (
                                <button
                                    key={opt.id}
                                    type="button"
                                    aria-pressed={isActive}
                                    className={`${styles.regimeBtn} ${isActive ? styles.regimeBtnActive : ''}`}
                                    onClick={() => updateConfig({ regime: opt.id })}
                                >
                                    {opt.label}
                                </button>
                            );
                        })}
                    </div>

                    <div className={styles.ageInlineGroup}>
                        <label className={styles.miniField} htmlFor="fire-jurisdiction-select">
                            <span>Tax Rules</span>
                            <select
                                id="fire-jurisdiction-select"
                                className={styles.select}
                                style={{ minHeight: '32px', padding: '0.2rem 0.45rem', fontSize: '0.74rem' }}
                                value={resolvedConfig.jurisdiction}
                                onChange={(e) => updateConfig({ jurisdiction: e.target.value as FireJurisdiction })}
                            >
                                <option value="CA">CA (Age-71 RRIF)</option>
                                <option value="US">US (Age-73 RMD)</option>
                                <option value="IN">IN (Exempt/Slab)</option>
                            </select>
                        </label>

                        <label className={styles.miniField} htmlFor="fire-current-age">
                            <span>Age</span>
                            <input
                                id="fire-current-age"
                                type="number"
                                className={styles.miniInput}
                                min={18}
                                max={90}
                                value={resolvedConfig.currentAge}
                                onChange={(e) => updateConfig({ currentAge: Number(e.target.value) || 38 })}
                            />
                        </label>

                        <label className={styles.miniField} htmlFor="fire-horizon-age">
                            <span>Horizon</span>
                            <input
                                id="fire-horizon-age"
                                type="number"
                                className={styles.miniInput}
                                min={Math.min(105, resolvedConfig.currentAge + 5)}
                                max={105}
                                value={resolvedConfig.horizonAge}
                                onChange={(e) => updateConfig({ horizonAge: Number(e.target.value) || 90 })}
                            />
                        </label>

                        <label className={styles.miniField} htmlFor="fire-eq-slider">
                            <span>Equity Mix</span>
                            <input
                                id="fire-eq-slider"
                                type="range"
                                style={{ width: '6.5rem' }}
                                className={styles.rangeSlider}
                                min={20}
                                max={100}
                                step={2}
                                value={displayEquityPct}
                                onChange={(e) => {
                                    setUseAutoEquity(false);
                                    updateConfig({ equityPct: Number(e.target.value) });
                                }}
                            />
                            <strong className={styles.fieldReadout}>{displayEquityPct}%</strong>
                        </label>

                        {!useAutoEquity && (
                            <button
                                type="button"
                                className={styles.secondaryBtn}
                                style={{ minHeight: '28px', padding: '0.15rem 0.5rem', fontSize: '0.7rem' }}
                                onClick={() => setUseAutoEquity(true)}
                            >
                                Use Auto
                            </button>
                        )}
                    </div>
                </div>
            </section>

            {/* 4 Actuarial KPI Cards */}
            <section className={styles.kpiGrid} aria-label="FIRE actuarial metrics">
                <article
                    className={`${styles.kpiCard} ${
                        succTone === 'success'
                            ? styles.kpiCardSuccess
                            : succTone === 'warning'
                              ? styles.kpiCardWarning
                              : succTone === 'danger'
                                ? styles.kpiCardDanger
                                : ''
                    }`}
                >
                    <div className={styles.kpiTopRow}>
                        <span className={styles.kpiLabel}>Probability of Success</span>
                        {sim && (
                            <span
                                className={`${styles.badge} ${
                                    succTone === 'success'
                                        ? styles.badgeSuccess
                                        : succTone === 'warning'
                                          ? styles.badgeWarning
                                          : styles.badgeDanger
                                }`}
                            >
                                {succTone === 'success' ? 'Strong' : succTone === 'warning' ? 'Watch' : 'Fragile'}
                            </span>
                        )}
                    </div>
                    <div
                        className={`${styles.kpiValueLg} ${
                            succTone === 'success'
                                ? styles.textSuccess
                                : succTone === 'warning'
                                  ? styles.textWarning
                                  : succTone === 'danger'
                                    ? styles.textDanger
                                    : ''
                        }`}
                    >
                        {isSimulating && !sim ? '…' : sim ? `${sim.successRatePct.toFixed(1)}%` : '—'}
                    </div>
                    <div className={styles.kpiSub}>
                        {sim
                            ? `${sim.pathsRun.toLocaleString()} paths > ${format(0, { maximumFractionDigits: 0 })} through Age ${sim.horizonAge}`
                            : 'Running block-bootstrap paths…'}
                    </div>
                </article>

                <article className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Terminal Wealth (P50 / P10)</span>
                    <div className={styles.kpiValue}>
                        {sim ? formatCompact(sim.terminalWealthP50) : '—'}
                    </div>
                    <div className={styles.kpiSub}>
                        P10 Stress Floor: {sim ? formatCompact(sim.terminalWealthP10) : '—'}
                    </div>
                </article>

                <article className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Sustainable Monthly Spend</span>
                    <div className={`${styles.kpiValue} ${styles.textPrimary}`}>
                        {sim ? `${format(sim.sustainableMonthlySpend, { maximumFractionDigits: 0 })}/mo` : '—'}
                    </div>
                    <div className={styles.kpiSub}>{spendBandText}</div>
                </article>

                <article className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Lifetime Tax Drag Saved</span>
                    <div
                        className={`${styles.kpiValue} ${
                            (sim?.lifetimeTaxDragSaved ?? 0) >= 0 ? styles.textSuccess : styles.textWarning
                        }`}
                    >
                        {!sim
                            ? '—'
                            : sim.drawdownOrder === 'PRO_RATA'
                              ? `${format(0, { maximumFractionDigits: 0 })} (Baseline)`
                              : format(sim.lifetimeTaxDragSaved, { maximumFractionDigits: 0 })}
                    </div>
                    <div className={styles.kpiSub}>
                        vs Pro-Rata ·{' '}
                        {sim?.mandatoryStartAge
                            ? `Incl. Age-${sim.mandatoryStartAge} ${sim.jurisdiction === 'US' ? 'RMD' : 'RRIF'} rules`
                            : 'India wrapper tax rules'}
                    </div>
                </article>
            </section>

            {/* 12-Col Chart Panel + Lifecycle Cashflows */}
            <section className={styles.mainGrid}>
                <div className={styles.card}>
                    <div className={styles.chartHeader}>
                        <div
                            role="tablist"
                            aria-label="FIRE stochastic charts"
                            className={styles.tabList}
                            onKeyDown={handleChartTabKeyDown}
                        >
                            <button
                                ref={fanTabRef}
                                id="ctab-fire-fan"
                                type="button"
                                role="tab"
                                aria-selected={chartTab === 'fan'}
                                tabIndex={chartTab === 'fan' ? 0 : -1}
                                className={styles.tabBtn}
                                onClick={() => setChartTab('fan')}
                            >
                                Wealth Fan Chart (P10–P90)
                            </button>
                            <button
                                ref={stackTabRef}
                                id="ctab-fire-stack"
                                type="button"
                                role="tab"
                                aria-selected={chartTab === 'stack'}
                                tabIndex={chartTab === 'stack' ? 0 : -1}
                                className={styles.tabBtn}
                                onClick={() => setChartTab('stack')}
                            >
                                Tax-Container Decumulation Stack
                            </button>
                        </div>

                        <div className={styles.legendRow}>
                            {chartTab === 'fan' ? (
                                <>
                                    <span className={styles.legendItem}>
                                        <span className={styles.swatchLine} style={{ background: 'var(--primary)' }} aria-hidden="true" />
                                        P50 Median
                                    </span>
                                    <span className={styles.legendItem}>
                                        <span className={styles.swatchBox} style={{ background: 'color-mix(in oklab, var(--primary) 28%, transparent)' }} aria-hidden="true" />
                                        P25–P75
                                    </span>
                                    <span className={styles.legendItem}>
                                        <span className={styles.swatchBox} style={{ background: 'color-mix(in oklab, var(--success) 20%, transparent)' }} aria-hidden="true" />
                                        P10–P90
                                    </span>
                                    {(mode === 'regime' || resolvedConfig.regime !== 'bootstrap') && (
                                        <span className={styles.legendItem}>
                                            <span className={styles.swatchLine} style={{ background: 'var(--danger)' }} aria-hidden="true" />
                                            Regime Cohort
                                        </span>
                                    )}
                                </>
                            ) : (
                                <>
                                    <span className={styles.legendItem}>
                                        <span className={styles.swatchBox} style={{ background: 'color-mix(in oklab, var(--primary) 55%, var(--success))' }} aria-hidden="true" />
                                        Gov / Cashflows
                                    </span>
                                    <span className={styles.legendItem}>
                                        <span className={styles.swatchBox} style={{ background: 'var(--primary)' }} aria-hidden="true" />
                                        Taxable
                                    </span>
                                    <span className={styles.legendItem}>
                                        <span className={styles.swatchBox} style={{ background: 'var(--warning)' }} aria-hidden="true" />
                                        RRSP / 401k
                                    </span>
                                    <span className={styles.legendItem}>
                                        <span className={styles.swatchBox} style={{ background: 'var(--success)' }} aria-hidden="true" />
                                        TFSA / Roth
                                    </span>
                                </>
                            )}
                        </div>
                    </div>

                    {/* Fan Chart Panel */}
                    <div
                        role="tabpanel"
                        aria-labelledby="ctab-fire-fan"
                        hidden={chartTab !== 'fan'}
                    >
                        {series.length === 0 ? (
                            <div className={styles.emptyState}>
                                {isSimulating ? 'Simulating 10,000 block-bootstrap paths…' : 'No simulation data available.'}
                            </div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                                <div className={styles.chartWrap}>
                                    <svg
                                        viewBox={`0 0 ${svgW} ${svgH}`}
                                        className={styles.chartSvg}
                                        role="img"
                                        aria-label="Monte Carlo wealth percentile fan chart"
                                    >
                                        {[0, 1, 2, 3, 4].map((tick) => {
                                            const val = (maxFanVal / 4) * tick;
                                            const gy = yFan(val);
                                            return (
                                                <g key={tick}>
                                                    <line
                                                        x1={padL}
                                                        y1={gy}
                                                        x2={svgW - padR}
                                                        y2={gy}
                                                        stroke="var(--card-border)"
                                                        strokeDasharray={tick === 0 ? undefined : '3 3'}
                                                    />
                                                    <text x={padL - 8} y={gy + 4} textAnchor="end" fill="var(--text-secondary)" fontSize="11">
                                                        {formatCompact(val)}
                                                    </text>
                                                </g>
                                            );
                                        })}

                                        <polygon points={fanPolygon('p90', 'p10')} fill="var(--success)" fillOpacity="0.14" />
                                        <polygon points={fanPolygon('p75', 'p25')} fill="var(--primary)" fillOpacity="0.22" />
                                        <path d={fanLine('p50')} fill="none" stroke="var(--primary)" strokeWidth="2.5" />

                                        {(mode === 'regime' || resolvedConfig.regime !== 'bootstrap') &&
                                            series.some((d) => typeof d.regimePath === 'number') && (
                                                <path
                                                    d={fanLine('regimePath')}
                                                    fill="none"
                                                    stroke="var(--danger)"
                                                    strokeWidth="2"
                                                    strokeDasharray="5 3"
                                                />
                                            )}

                                        {retireIdx >= 0 && (
                                            <g>
                                                <line
                                                    x1={xFan(retireIdx)}
                                                    y1={padT}
                                                    x2={xFan(retireIdx)}
                                                    y2={padT + plotH}
                                                    stroke="var(--warning)"
                                                    strokeWidth="1.5"
                                                    strokeDasharray="4 3"
                                                />
                                                <text
                                                    x={Math.min(svgW - padR - 60, xFan(retireIdx) + 5)}
                                                    y={padT + 14}
                                                    fill="var(--warning)"
                                                    fontSize="11"
                                                    fontWeight="700"
                                                >
                                                    Retire {sim?.retireYear ?? retireYear}
                                                </text>
                                            </g>
                                        )}

                                        {scrubPoint && (
                                            <g>
                                                <line
                                                    x1={xFan(clampedScrub)}
                                                    y1={padT}
                                                    x2={xFan(clampedScrub)}
                                                    y2={padT + plotH}
                                                    stroke="var(--foreground)"
                                                    strokeOpacity="0.35"
                                                    strokeWidth="1"
                                                />
                                                <circle
                                                    cx={xFan(clampedScrub)}
                                                    cy={yFan(scrubPoint.p50)}
                                                    r="5"
                                                    fill="var(--primary)"
                                                    stroke="var(--card-bg)"
                                                    strokeWidth="2"
                                                />
                                            </g>
                                        )}

                                        {fanTickIndices.map((idx) => (
                                            <text
                                                key={idx}
                                                x={xFan(idx)}
                                                y={svgH - 13}
                                                textAnchor="middle"
                                                fill="var(--text-secondary)"
                                                fontSize="11"
                                            >
                                                {series[idx].year}
                                            </text>
                                        ))}
                                    </svg>
                                </div>

                                {scrubPoint && (
                                    <div className={styles.scrubBar}>
                                        <label htmlFor="fire-year-scrub" style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>
                                            Inspect Year:
                                        </label>
                                        <input
                                            id="fire-year-scrub"
                                            type="range"
                                            className={styles.scrubSlider}
                                            min={0}
                                            max={Math.max(0, series.length - 1)}
                                            step={1}
                                            value={clampedScrub}
                                            onChange={(e) => setScrubIdx(Number(e.target.value))}
                                        />
                                        <span>
                                            <strong>
                                                {scrubPoint.year} (Age {scrubPoint.age}):
                                            </strong>{' '}
                                            P10 <strong className={styles.textDanger}>{formatCompact(scrubPoint.p10)}</strong> · P50{' '}
                                            <strong className={styles.textPrimary}>{formatCompact(scrubPoint.p50)}</strong> · P90{' '}
                                            <strong className={styles.textSuccess}>{formatCompact(scrubPoint.p90)}</strong>
                                            {typeof scrubPoint.regimePath === 'number' &&
                                                (mode === 'regime' || resolvedConfig.regime !== 'bootstrap') && (
                                                    <>
                                                        {' '}· Regime{' '}
                                                        <strong className={styles.textWarning}>
                                                            {formatCompact(scrubPoint.regimePath)}
                                                        </strong>
                                                    </>
                                                )}
                                        </span>
                                    </div>
                                )}

                                {mode === 'regime' && sim && sim.regimeComparisons.length > 0 && (
                                    <div className={styles.regimeCompareGrid}>
                                        {sim.regimeComparisons.map((rc) => (
                                            <div key={rc.regime} className={styles.regimeMiniCard}>
                                                <div className={styles.kpiTopRow}>
                                                    <strong>{rc.regime}</strong>
                                                    <span
                                                        className={`${styles.badge} ${
                                                            rc.survived ? styles.badgeSuccess : styles.badgeDanger
                                                        }`}
                                                    >
                                                        {rc.survived ? 'Survived' : 'Depleted'}
                                                    </span>
                                                </div>
                                                <div className={styles.kpiSub}>{rc.label}</div>
                                                <strong>{formatCompact(rc.terminalWealth)}</strong>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Decumulation Stack Panel */}
                    <div
                        role="tabpanel"
                        aria-labelledby="ctab-fire-stack"
                        hidden={chartTab !== 'stack'}
                    >
                        {stackSampled.length === 0 ? (
                            <div className={styles.emptyState}>No retirement decumulation rows yet.</div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                                <div className={styles.chartWrap}>
                                    <svg
                                        viewBox={`0 0 ${svgW} ${svgH}`}
                                        className={styles.chartSvg}
                                        role="img"
                                        aria-label="Tax-container retirement funding stacked bar chart"
                                    >
                                        {[0, 1, 2, 3, 4].map((tick) => {
                                            const val = (maxStackVal / 4) * tick;
                                            const gy = yStack(val);
                                            return (
                                                <g key={tick}>
                                                    <line
                                                        x1={padL}
                                                        y1={gy}
                                                        x2={svgW - padR}
                                                        y2={gy}
                                                        stroke="var(--card-border)"
                                                        strokeDasharray={tick === 0 ? undefined : '3 3'}
                                                    />
                                                    <text x={padL - 8} y={gy + 4} textAnchor="end" fill="var(--text-secondary)" fontSize="11">
                                                        {formatCompact(val)}
                                                    </text>
                                                </g>
                                            );
                                        })}

                                        {stackSampled.map((r, idx) => {
                                            const cx = padL + stackSlotW * idx + stackSlotW / 2;
                                            const x = cx - stackBarW / 2;
                                            let curY = padT + plotH;
                                            const segs = [
                                                { val: r.govIncome, fill: 'color-mix(in oklab, var(--primary) 55%, var(--success))' },
                                                { val: r.taxableDraw, fill: 'var(--primary)' },
                                                { val: r.taxDeferredDraw, fill: 'var(--warning)' },
                                                { val: r.taxFreeDraw, fill: 'var(--success)' },
                                            ];
                                            return (
                                                <g key={r.year}>
                                                    {segs.map((seg, sIdx) => {
                                                        if (seg.val <= 0) return null;
                                                        const h = (seg.val / maxStackVal) * plotH;
                                                        curY -= h;
                                                        return (
                                                            <rect
                                                                key={sIdx}
                                                                x={x}
                                                                y={curY}
                                                                width={stackBarW}
                                                                height={h}
                                                                fill={seg.fill}
                                                            />
                                                        );
                                                    })}
                                                    <text x={cx} y={svgH - 13} textAnchor="middle" fill="var(--text-secondary)" fontSize="11">
                                                        Age {r.age}
                                                    </text>
                                                    {sim && sim.mandatoryStartAge > 0 && r.age === sim.mandatoryStartAge && (
                                                        <text x={cx} y={padT + 12} textAnchor="middle" fill="var(--warning)" fontSize="11" fontWeight="700">
                                                            {sim.jurisdiction === 'US' ? 'RMD' : 'RRIF'}
                                                        </text>
                                                    )}
                                                </g>
                                            );
                                        })}
                                    </svg>
                                </div>
                                <div className={styles.scrubBar}>
                                    <span>
                                        Annual retirement funding mix by tax wrapper
                                        {sim?.mandatoryStartAge
                                            ? `, applying mandatory minimum withdrawals at Age ${sim.mandatoryStartAge} (${sim.jurisdiction === 'US' ? 'US RMD Uniform Lifetime Table' : 'Canada RRIF'}).`
                                            : '.'}{' '}
                                        {sim && (
                                            <>
                                                Lifetime tax: <strong>{formatCompact(sim.lifetimeTaxTotal)}</strong> vs Pro-Rata{' '}
                                                <strong>{formatCompact(sim.proRataBaselineTaxTotal)}</strong>.
                                            </>
                                        )}
                                    </span>
                                </div>
                            </div>
                        )}
                    </div>
                </div>

                {/* Lifecycle Cashflow Events Panel */}
                <aside className={styles.card} aria-label="Lifecycle cashflow events">
                    <div className={styles.asideHeader}>
                        <div>
                            <h2 className={styles.asideTitle}>Lifecycle Cashflow Events</h2>
                            <p className={styles.asideSub}>Toggle streams on/off to see instant probability impact.</p>
                        </div>
                        <button
                            type="button"
                            className={styles.primaryBtn}
                            onClick={() => cfDialogRef.current?.showModal()}
                        >
                            <MdAdd size={15} aria-hidden="true" />
                            Add
                        </button>
                    </div>

                    <label className={styles.toggleChip}>
                        <input
                            type="checkbox"
                            checked={resolvedConfig.includeRsuWindfalls}
                            onChange={(e) => updateConfig({ includeRsuWindfalls: e.target.checked })}
                        />
                        <span>
                            Auto-link W3.1 RSU Vesting Windfalls
                            {calibration && calibration.rsuWindfallEvents.length > 0
                                ? ` (${calibration.rsuWindfallEvents.length} yr)`
                                : ''}
                        </span>
                    </label>

                    <ul className={styles.cashflowList}>
                        {resolvedConfig.lifecycleCashflows.length === 0 ? (
                            <li className={styles.emptyState}>No lifecycle cashflow events configured yet.</li>
                        ) : (
                            resolvedConfig.lifecycleCashflows.map((cf) => {
                                const isPos = cf.annualAmount >= 0;
                                return (
                                    <li key={cf.id} className={styles.cashflowItem}>
                                        <input
                                            id={`cf-chk-${cf.id}`}
                                            type="checkbox"
                                            className={styles.cashflowCheck}
                                            checked={cf.enabled}
                                            onChange={(e) =>
                                                updateConfig({
                                                    lifecycleCashflows: resolvedConfig.lifecycleCashflows.map((item) =>
                                                        item.id === cf.id ? { ...item, enabled: e.target.checked } : item
                                                    ),
                                                })
                                            }
                                        />
                                        <label htmlFor={`cf-chk-${cf.id}`} className={styles.cashflowContent}>
                                            <div className={styles.cashflowTop}>
                                                <strong>{cf.name}</strong>
                                                <strong className={isPos ? styles.textSuccess : styles.textDanger}>
                                                    {isPos ? '+' : '-'}
                                                    {formatCompact(Math.abs(cf.annualAmount))}/yr
                                                </strong>
                                            </div>
                                            <div className={styles.cashflowMeta}>
                                                {cf.endYear ? `${cf.startYear}–${cf.endYear}` : `Starts ${cf.startYear}`} ·{' '}
                                                {cf.source || 'MANUAL'}
                                            </div>
                                        </label>
                                        <button
                                            type="button"
                                            className={styles.iconBtn}
                                            aria-label={`Remove ${cf.name}`}
                                            onClick={() =>
                                                updateConfig({
                                                    lifecycleCashflows: resolvedConfig.lifecycleCashflows.filter(
                                                        (item) => item.id !== cf.id
                                                    ),
                                                })
                                            }
                                        >
                                            <MdDeleteOutline size={16} aria-hidden="true" />
                                        </button>
                                    </li>
                                );
                            })
                        )}
                    </ul>
                </aside>
            </section>

            {/* Plain-English Explainer */}
            <details className={styles.detailsBox}>
                <summary className={styles.summaryTrigger}>
                    ? What are Sequence-of-Returns Risk, Guyton-Klinger Guardrails, and RRSP Meltdown?
                </summary>
                <p className={styles.detailsBody}>
                    <strong>Sequence-of-Returns Risk</strong> explains why two portfolios with identical average returns can finish very differently: severe crashes in your first 5 years of retirement force selling shares low to pay expenses. <strong>Guyton-Klinger Guardrails</strong> trim spending 10% after deep drawdowns and raise it 10% after strong booms. Finally, an <strong>RRSP / 401(k) Meltdown</strong> draws modest tax-deferred dollars in low-bracket early retirement so mandatory Age-71 RRIF (or Age-73 RMD) minimums do not spike taxes later.
                </p>
            </details>

            {/* Add Lifecycle Cashflow Native Dialog */}
            <dialog
                ref={cfDialogRef}
                aria-labelledby="fire-cf-dialog-title"
                className={styles.dialog}
                {...DIALOG_CLOSEDBY_ATTR}
                onClose={() => {
                    if (cfDialogRef.current) cfDialogRef.current.returnValue = '';
                }}
            >
                <form className={styles.dialogInner} onSubmit={handleAddCashflow}>
                    <div className={styles.dialogHeader}>
                        <div>
                            <h1 id="fire-cf-dialog-title" className={styles.dialogTitle}>
                                Add Lifecycle Cashflow Event
                            </h1>
                            <p className={styles.dialogSubtitle}>
                                Positive values add inflows (pensions, consulting); negative values model expenses (tuition).
                            </p>
                        </div>
                        <button
                            type="button"
                            className={styles.secondaryBtn}
                            onClick={() => cfDialogRef.current?.close()}
                            aria-label="Close cashflow dialog"
                        >
                            <MdClose size={16} aria-hidden="true" />
                        </button>
                    </div>

                    <div className={styles.formGrid}>
                        <label className={`${styles.fieldGroup} ${styles.formSpan2}`}>
                            <span>Event Name</span>
                            <input
                                type="text"
                                className={styles.input}
                                required
                                autoFocus
                                placeholder="e.g. Part-Time Consulting or Tuition"
                                value={cfName}
                                onChange={(e) => setCfName(e.target.value)}
                            />
                        </label>

                        <label className={`${styles.fieldGroup} ${styles.formSpan2}`}>
                            <span>Annual Amount ({currency}, negative for expense)</span>
                            <input
                                type="number"
                                className={styles.input}
                                required
                                step="any"
                                value={cfAnnual}
                                onChange={(e) => setCfAnnual(e.target.value)}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Start Year</span>
                            <input
                                type="number"
                                className={styles.input}
                                required
                                min={currentYear}
                                max={currentYear + 75}
                                value={cfStartYear}
                                onChange={(e) => setCfStartYear(e.target.value)}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>End Year (Optional)</span>
                            <input
                                type="number"
                                className={styles.input}
                                min={Number(cfStartYear) || currentYear}
                                max={currentYear + 85}
                                placeholder="Ongoing"
                                value={cfEndYear}
                                onChange={(e) => setCfEndYear(e.target.value)}
                            />
                        </label>

                        <label className={`${styles.toggleChip} ${styles.formSpan2}`}>
                            <input
                                type="checkbox"
                                checked={cfInflationAdj}
                                onChange={(e) => setCfInflationAdj(e.target.checked)}
                            />
                            <span>Inflation-adjusted (real today&apos;s dollars)</span>
                        </label>
                    </div>

                    <div className={styles.dialogFooter}>
                        <button
                            type="button"
                            className={styles.secondaryBtn}
                            onClick={() => cfDialogRef.current?.close()}
                        >
                            Cancel
                        </button>
                        <button type="submit" className={styles.primaryBtn}>
                            Add Event
                        </button>
                    </div>
                </form>
            </dialog>
        </div>
    );
}
