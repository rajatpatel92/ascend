'use client';

import { useEffect, useRef, useState } from 'react';
import { MdClose, MdDownload, MdPrint } from 'react-icons/md';
import styles from './TaxFilingPacksTab.module.css';

type Jurisdiction = 'CA' | 'US' | 'IN';

interface TaxPackBase {
    jurisdiction: Jurisdiction;
    taxYear: number;
    periodLabel: string;
    startDate: string;
    endDate: string;
    currency: string;
    ownerId: string | null;
    generatedAt: string;
}

interface CaSchedule3Row {
    activityId: string;
    date: string;
    symbol: string;
    accountLabel: string;
    ownerName: string;
    quantitySold: number;
    grossProceeds: number;
    costBasisAcb: number;
    sellingOutlays: number;
    rawGainLoss: number;
    superficialLossDenied: number;
    netGainLoss: number;
    taxableCapitalGain: number;
    methodUsed: string;
    hasSuperficialLoss: boolean;
}

interface CaTaxPack extends TaxPackBase {
    jurisdiction: 'CA';
    inclusionRatePct: number;
    schedule3: {
        rows: CaSchedule3Row[];
        totalProceeds: number;
        totalCostBasis: number;
        totalOutlays: number;
        totalSuperficialLossDenied: number;
        totalNetGainLoss: number;
        totalTaxableCapitalGain: number;
    };
    t1135: {
        filingStatus: 'NONE' | 'PART_A_SIMPLIFIED' | 'PART_B_DETAILED';
        threshold100k: number;
        threshold250k: number;
        peakMonthEndCostCad: number;
        peakMonth: string | null;
        yearEndCostCad: number;
        excludedRegisteredAccounts: number;
        excludedCanadianDomiciledSymbols: string[];
        includedForeignSymbols: string[];
        monthlySeries: Array<{
            month: string;
            monthEndDate: string;
            label: string;
            totalForeignCostCad: number;
            exceeds100k: boolean;
            exceeds250k: boolean;
        }>;
        countryBreakdown: Array<{
            country: string;
            maxCostCad: number;
            yearEndCostCad: number;
            grossIncomeCad: number;
            gainLossCad: number;
            symbols: string[];
        }>;
    };
}

interface UsTaxPack extends TaxPackBase {
    jurisdiction: 'US';
    form8949: {
        rows: Array<{
            activityId: string;
            dateSold: string;
            symbol: string;
            accountLabel: string;
            ownerName: string;
            term: 'SHORT_TERM' | 'LONG_TERM';
            box: 'A' | 'B' | 'D' | 'E';
            quantitySold: number;
            proceeds: number;
            costBasis: number;
            adjustmentCode: 'W' | '';
            washSaleDisallowed: number;
            gainLoss: number;
            methodUsed: string;
        }>;
        shortTermNetGainLoss: number;
        longTermNetGainLoss: number;
        totalWashSaleDisallowed: number;
        totalProceeds: number;
        totalCostBasis: number;
        totalNetGainLoss: number;
    };
}

interface InTaxPack extends TaxPackBase {
    jurisdiction: 'IN';
    summary: {
        equityStcgGain: number;
        equityStcgTaxRatePct: number;
        equityStcgEstimatedTax: number;
        equityLtcgGain: number;
        equityLtcgTaxRatePct: number;
        equityLtcgExemptionLimit: number;
        equityLtcgExemptionUsed: number;
        equityLtcgExemptionRemaining: number;
        taxableLtcgAboveExemption: number;
        equityLtcgEstimatedTax: number;
        debtAndUlipSlabGain: number;
        dividendIncome: number;
    };
    rows: Array<{
        activityId: string;
        date: string;
        symbol: string;
        accountLabel: string;
        ownerName: string;
        assetBucket: 'EQUITY_STCG' | 'EQUITY_LTCG' | 'DEBT_SLAB';
        quantitySold: number;
        proceeds: number;
        costBasis: number;
        gainLoss: number;
        taxRateLabel: string;
    }>;
    dividends: Array<{
        id: string;
        date: string;
        symbol: string;
        accountId: string | null;
        amountDisplay: number;
    }>;
}

type TaxPackResponse = CaTaxPack | UsTaxPack | InTaxPack;

const TAX_YEARS = [2026, 2025, 2024] as const;
const DIALOG_CLOSEDBY_ATTR = { closedby: 'any' } as Record<string, string>;

function fmtMoney(amount: number, currencyCode: string, maximumFractionDigits = 0): string {
    const safeCode = /^[A-Z]{3}$/.test(currencyCode) ? currencyCode : 'CAD';
    const locale = safeCode === 'INR' ? 'en-IN' : safeCode === 'CAD' ? 'en-CA' : 'en-US';
    try {
        return new Intl.NumberFormat(locale, {
            style: 'currency',
            currency: safeCode,
            maximumFractionDigits,
            minimumFractionDigits: maximumFractionDigits === 0 ? 0 : 2,
        }).format(Number.isFinite(amount) ? amount : 0);
    } catch {
        return `${safeCode} ${(Number.isFinite(amount) ? amount : 0).toFixed(maximumFractionDigits)}`;
    }
}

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

export interface TaxFilingPacksTabProps {
    ownerId: string;
    defaultJurisdiction: Jurisdiction;
}

export default function TaxFilingPacksTab({ ownerId, defaultJurisdiction }: TaxFilingPacksTabProps) {
    const [jurisdiction, setJurisdiction] = useState<Jurisdiction>(defaultJurisdiction);
    const [taxYear, setTaxYear] = useState<number>(2026);
    const [pack, setPack] = useState<TaxPackResponse | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [errorBanner, setErrorBanner] = useState<string | null>(null);
    const [isDownloading, setIsDownloading] = useState(false);

    const printDialogRef = useRef<HTMLDialogElement>(null);

    useEffect(() => attachDialogLightDismiss(printDialogRef.current), []);

    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            setIsLoading(true);
            setErrorBanner(null);
            try {
                const params = new URLSearchParams({
                    jurisdiction,
                    taxYear: String(taxYear),
                    format: 'json',
                });
                if (ownerId) params.set('ownerId', ownerId);

                const res = await fetch(`/api/analytics/tax-packs?${params.toString()}`, {
                    signal: controller.signal,
                    cache: 'no-store',
                });
                if (controller.signal.aborted) return;
                const body = await res.json().catch(() => ({}));
                if (!res.ok) {
                    throw new Error(
                        res.status === 403
                            ? 'Select a specific accessible household owner above to load tax filing packs.'
                            : body.error || `Failed to generate tax filing pack (HTTP ${res.status})`
                    );
                }
                setPack(body as TaxPackResponse);
            } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                setPack(null);
                setErrorBanner(err instanceof Error ? err.message : 'Unable to load tax filing pack.');
            } finally {
                if (!controller.signal.aborted) setIsLoading(false);
            }
        };
        void run();
        return () => controller.abort();
    }, [jurisdiction, taxYear, ownerId]);

    const handleDownloadCsv = async () => {
        setIsDownloading(true);
        setErrorBanner(null);
        try {
            const params = new URLSearchParams({
                jurisdiction,
                taxYear: String(taxYear),
                format: 'csv',
            });
            if (ownerId) params.set('ownerId', ownerId);
            const res = await fetch(`/api/analytics/tax-packs?${params.toString()}`, { cache: 'no-store' });
            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                throw new Error(body.error || `CSV export failed (HTTP ${res.status})`);
            }
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `ascend-tax-pack-${jurisdiction.toLowerCase()}-${taxYear}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (err) {
            setErrorBanner(err instanceof Error ? err.message : 'Unable to download CSV tax pack.');
        } finally {
            setIsDownloading(false);
        }
    };

    return (
        <div className={styles.packStack}>
            {/* Controls Bar */}
            <div className={styles.controlsBar}>
                <div className={styles.controlsLeft}>
                    <div className={styles.pillGroup} role="group" aria-label="Tax jurisdiction">
                        {(
                            [
                                { id: 'CA', label: 'Canada (CRA)' },
                                { id: 'US', label: 'United States (IRS)' },
                                { id: 'IN', label: 'India (FY Apr–Mar)' },
                            ] as const
                        ).map((opt) => (
                            <button
                                key={opt.id}
                                type="button"
                                aria-pressed={jurisdiction === opt.id}
                                className={`${styles.pillBtn} ${jurisdiction === opt.id ? styles.pillBtnActive : ''}`}
                                onClick={() => setJurisdiction(opt.id)}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>

                    <select
                        aria-label="Tax year"
                        className={styles.select}
                        value={taxYear}
                        onChange={(e) => setTaxYear(Number(e.target.value))}
                    >
                        {TAX_YEARS.map((y) => (
                            <option key={y} value={y}>
                                {jurisdiction === 'IN' ? `FY ${y}–${String(y + 1).slice(2)}` : `Tax Year ${y}`}
                            </option>
                        ))}
                    </select>
                </div>

                <div className={styles.controlsRight}>
                    <button
                        type="button"
                        className={styles.secondaryBtn}
                        disabled={isDownloading || !pack}
                        onClick={handleDownloadCsv}
                    >
                        <MdDownload size={16} aria-hidden="true" />
                        {isDownloading ? 'Exporting…' : 'Download CSV Pack'}
                    </button>
                    <button
                        type="button"
                        className={styles.primaryBtn}
                        disabled={!pack}
                        onClick={() => printDialogRef.current?.showModal()}
                    >
                        <MdPrint size={16} aria-hidden="true" />
                        Print / PDF Audit Worksheet
                    </button>
                </div>
            </div>

            {errorBanner && (
                <div role="alert" className={`${styles.banner} ${styles.bannerError}`}>
                    <span>{errorBanner}</span>
                </div>
            )}

            {isLoading ? (
                <div className={styles.emptyState}>Generating {jurisdiction} tax filing pack for {taxYear}…</div>
            ) : !pack ? (
                <div className={styles.emptyState}>No tax pack data available for the selected scope.</div>
            ) : pack.jurisdiction === 'CA' ? (
                <>
                    {/* CRA Form T1135 Monitor */}
                    <section
                        className={`${styles.card} ${
                            pack.t1135.filingStatus === 'PART_B_DETAILED'
                                ? styles.cardDanger
                                : pack.t1135.filingStatus === 'PART_A_SIMPLIFIED'
                                  ? styles.cardWarning
                                  : ''
                        }`}
                    >
                        <div className={styles.cardHeader}>
                            <div>
                                <div className={styles.cardTitleRow}>
                                    <h2 className={styles.cardTitle}>
                                        CRA Form T1135 — Specified Foreign Property Monitor ({pack.taxYear})
                                    </h2>
                                    <span
                                        className={`${styles.badge} ${
                                            pack.t1135.filingStatus === 'PART_B_DETAILED'
                                                ? styles.badgeDanger
                                                : pack.t1135.filingStatus === 'PART_A_SIMPLIFIED'
                                                  ? styles.badgeWarning
                                                  : styles.badgeSuccess
                                        }`}
                                    >
                                        {pack.t1135.filingStatus === 'PART_B_DETAILED'
                                            ? 'Filing Required · Part B Detailed'
                                            : pack.t1135.filingStatus === 'PART_A_SIMPLIFIED'
                                              ? 'Filing Required · Part A Simplified'
                                              : 'Below C$100k Threshold'}
                                    </span>
                                </div>
                                <p className={styles.cardSub}>
                                    Excludes {pack.t1135.excludedRegisteredAccounts} registered account(s) (TFSA/RRSP/FHSA/RESP/LIRA) and Canadian-domiciled funds via <code className={styles.inlineCode}>fundDomicile !== &apos;CA&apos;</code>
                                    {pack.t1135.excludedCanadianDomiciledSymbols.length > 0
                                        ? ` (${pack.t1135.excludedCanadianDomiciledSymbols.slice(0, 6).join(', ')})`
                                        : ''}.
                                </p>
                            </div>
                            <div className={styles.peakBox}>
                                <div className={styles.kpiLabel}>Peak Month-End Foreign Cost</div>
                                <div
                                    className={`${styles.peakVal} ${
                                        pack.t1135.filingStatus === 'PART_B_DETAILED'
                                            ? styles.textDanger
                                            : pack.t1135.filingStatus === 'PART_A_SIMPLIFIED'
                                              ? styles.textWarning
                                              : styles.textSuccess
                                    }`}
                                >
                                    {fmtMoney(pack.t1135.peakMonthEndCostCad, 'CAD')}
                                </div>
                                <div className={styles.kpiSub}>vs C$100,000 limit</div>
                            </div>
                        </div>

                        {pack.t1135.monthlySeries.length > 0 && (() => {
                            const maxV = Math.max(
                                120000,
                                ...pack.t1135.monthlySeries.map((m) => m.totalForeignCostCad)
                            ) * 1.12;
                            const chartH = 108;
                            const barBase = 114;
                            const yOf = (v: number) => barBase - (Math.max(0, v) / maxV) * chartH;
                            const threshY = yOf(100000);
                            return (
                                <div className={styles.chartWrap}>
                                    <svg
                                        viewBox="0 0 700 142"
                                        className={styles.chartSvg}
                                        role="img"
                                        aria-label="Monthly aggregate specified foreign property cost versus C$100,000 T1135 threshold"
                                    >
                                        <text x="48" y={barBase + 2} textAnchor="end" fill="var(--text-secondary)" fontSize="11">0</text>
                                        <text x="48" y={18} textAnchor="end" fill="var(--text-secondary)" fontSize="11">
                                            {Math.round(maxV / 1000)}k
                                        </text>
                                        <line
                                            x1="54"
                                            y1={threshY}
                                            x2="686"
                                            y2={threshY}
                                            stroke="var(--danger)"
                                            strokeWidth="1.5"
                                            strokeDasharray="5 3"
                                        />
                                        <text x="686" y={Math.max(12, threshY - 4)} textAnchor="end" fill="var(--danger)" fontSize="11" fontWeight="700">
                                            C$100k Threshold
                                        </text>
                                        {pack.t1135.monthlySeries.map((m, idx) => {
                                            const x = 62 + idx * 52;
                                            const yTop = yOf(m.totalForeignCostCad);
                                            const h = Math.max(2, barBase - yTop);
                                            const fill = m.exceeds250k
                                                ? 'var(--danger)'
                                                : m.exceeds100k
                                                  ? 'var(--warning)'
                                                  : 'var(--primary)';
                                            return (
                                                <g key={m.month}>
                                                    <rect x={x} y={yTop} width="32" height={h} rx="3" fill={fill}>
                                                        <title>{`${m.label}: ${fmtMoney(m.totalForeignCostCad, 'CAD')}`}</title>
                                                    </rect>
                                                    <text x={x + 16} y="132" textAnchor="middle" fill="var(--text-secondary)" fontSize="11">
                                                        {m.label.slice(0, 1)}
                                                    </text>
                                                </g>
                                            );
                                        })}
                                    </svg>
                                </div>
                            );
                        })()}

                        <div tabIndex={0} role="region" aria-label="CRA T1135 country breakdown" className={styles.tableScroll}>
                            <table className={styles.table}>
                                <thead>
                                    <tr>
                                        <th scope="col">Country</th>
                                        <th scope="col">Symbols</th>
                                        <th scope="col" className={styles.numRight}>Max Cost ({pack.taxYear})</th>
                                        <th scope="col" className={styles.numRight}>Year-End Cost</th>
                                        <th scope="col" className={styles.numRight}>Gross Income</th>
                                        <th scope="col" className={styles.numRight}>Gain / Loss</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {pack.t1135.countryBreakdown.length === 0 ? (
                                        <tr>
                                            <td colSpan={6} className={styles.emptyState}>
                                                No taxable non-Canadian specified foreign property held during {pack.taxYear}.
                                            </td>
                                        </tr>
                                    ) : (
                                        pack.t1135.countryBreakdown.map((c) => (
                                            <tr key={c.country}>
                                                <td><strong>{c.country}</strong></td>
                                                <td>{c.symbols.slice(0, 6).join(', ')}</td>
                                                <td className={styles.numRight}>{fmtMoney(c.maxCostCad, 'CAD')}</td>
                                                <td className={styles.numRight}>{fmtMoney(c.yearEndCostCad, 'CAD')}</td>
                                                <td className={styles.numRight}>{fmtMoney(c.grossIncomeCad, 'CAD')}</td>
                                                <td className={`${styles.numRight} ${c.gainLossCad >= 0 ? styles.textSuccess : styles.textDanger}`}>
                                                    {c.gainLossCad >= 0 ? '+' : ''}{fmtMoney(c.gainLossCad, 'CAD')}
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </section>

                    {/* CRA Schedule 3 */}
                    <section className={styles.tableCard}>
                        <div className={styles.tableHeader}>
                            <h2 className={styles.cardTitle}>CRA Schedule 3 — Capital Gains Worksheet (Cross-Account ACB)</h2>
                            <p className={styles.cardSub}>
                                Trade-date FX ACB, selling outlays, and superficial loss denials ({pack.inclusionRatePct}% inclusion rate).
                            </p>
                        </div>
                        <div tabIndex={0} role="region" aria-label="CRA Schedule 3 capital gains table" className={styles.tableScroll}>
                            <table className={styles.table}>
                                <thead>
                                    <tr>
                                        <th scope="col">Date / Security</th>
                                        <th scope="col" className={styles.numRight}>Proceeds</th>
                                        <th scope="col" className={styles.numRight}>ACB (Trade FX)</th>
                                        <th scope="col" className={styles.numRight}>Outlays</th>
                                        <th scope="col" className={styles.numRight}>Sup. Loss Denied</th>
                                        <th scope="col" className={styles.numRight}>Net Gain / Loss</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {pack.schedule3.rows.length === 0 ? (
                                        <tr>
                                            <td colSpan={6} className={styles.emptyState}>
                                                No taxable dispositions recorded in {pack.taxYear}.
                                            </td>
                                        </tr>
                                    ) : (
                                        pack.schedule3.rows.map((r) => (
                                            <tr key={r.activityId}>
                                                <td>
                                                    <strong>{r.symbol}</strong> ({r.quantitySold.toFixed(2)} sh)
                                                    <div className={styles.kpiSub}>{r.date} · {r.accountLabel}</div>
                                                </td>
                                                <td className={styles.numRight}>{fmtMoney(r.grossProceeds, 'CAD', 2)}</td>
                                                <td className={styles.numRight}>{fmtMoney(r.costBasisAcb, 'CAD', 2)}</td>
                                                <td className={styles.numRight}>{fmtMoney(r.sellingOutlays, 'CAD', 2)}</td>
                                                <td className={`${styles.numRight} ${r.superficialLossDenied > 0 ? styles.textWarning : ''}`}>
                                                    {r.superficialLossDenied > 0 ? `+${fmtMoney(r.superficialLossDenied, 'CAD', 2)}` : '—'}
                                                </td>
                                                <td className={`${styles.numRight} ${r.netGainLoss >= 0 ? styles.textSuccess : styles.textDanger}`}>
                                                    <strong>{r.netGainLoss >= 0 ? '+' : ''}{fmtMoney(r.netGainLoss, 'CAD', 2)}</strong>
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                                {pack.schedule3.rows.length > 0 && (
                                    <tfoot>
                                        <tr>
                                            <td>Total (Taxable @ {pack.inclusionRatePct}%: {fmtMoney(pack.schedule3.totalTaxableCapitalGain, 'CAD', 2)})</td>
                                            <td className={styles.numRight}>{fmtMoney(pack.schedule3.totalProceeds, 'CAD', 2)}</td>
                                            <td className={styles.numRight}>{fmtMoney(pack.schedule3.totalCostBasis, 'CAD', 2)}</td>
                                            <td className={styles.numRight}>{fmtMoney(pack.schedule3.totalOutlays, 'CAD', 2)}</td>
                                            <td className={styles.numRight}>{fmtMoney(pack.schedule3.totalSuperficialLossDenied, 'CAD', 2)}</td>
                                            <td className={styles.numRight}>{fmtMoney(pack.schedule3.totalNetGainLoss, 'CAD', 2)}</td>
                                        </tr>
                                    </tfoot>
                                )}
                            </table>
                        </div>
                    </section>
                </>
            ) : pack.jurisdiction === 'US' ? (
                <>
                    <section className={styles.kpiGrid3} aria-label="IRS Form 8949 summary">
                        <article className={styles.kpiCard}>
                            <span className={styles.kpiLabel}>Short-Term Net (&le; 365d)</span>
                            <div className={`${styles.kpiValue} ${pack.form8949.shortTermNetGainLoss >= 0 ? styles.textSuccess : styles.textDanger}`}>
                                {pack.form8949.shortTermNetGainLoss >= 0 ? '+' : ''}{fmtMoney(pack.form8949.shortTermNetGainLoss, 'USD', 2)}
                            </div>
                            <span className={styles.kpiSub}>IRS Form 8949 Part I</span>
                        </article>
                        <article className={styles.kpiCard}>
                            <span className={styles.kpiLabel}>Long-Term Net (&gt; 365d)</span>
                            <div className={`${styles.kpiValue} ${pack.form8949.longTermNetGainLoss >= 0 ? styles.textSuccess : styles.textDanger}`}>
                                {pack.form8949.longTermNetGainLoss >= 0 ? '+' : ''}{fmtMoney(pack.form8949.longTermNetGainLoss, 'USD', 2)}
                            </div>
                            <span className={styles.kpiSub}>IRS Form 8949 Part II</span>
                        </article>
                        <article className={styles.kpiCard}>
                            <span className={styles.kpiLabel}>Wash Sale Disallowed (Col g)</span>
                            <div className={`${styles.kpiValue} ${pack.form8949.totalWashSaleDisallowed > 0 ? styles.textWarning : ''}`}>
                                {fmtMoney(pack.form8949.totalWashSaleDisallowed, 'USD', 2)}
                            </div>
                            <span className={styles.kpiSub}>Adjustment Code W</span>
                        </article>
                    </section>

                    <section className={styles.tableCard}>
                        <div className={styles.tableHeader}>
                            <h2 className={styles.cardTitle}>IRS Form 8949 / Schedule D Lot-by-Lot Worksheet ({pack.taxYear})</h2>
                        </div>
                        <div tabIndex={0} role="region" aria-label="IRS Form 8949 table" className={styles.tableScroll}>
                            <table className={styles.table}>
                                <thead>
                                    <tr>
                                        <th scope="col">Lot &amp; Box</th>
                                        <th scope="col">Term</th>
                                        <th scope="col" className={styles.numRight}>Proceeds</th>
                                        <th scope="col" className={styles.numRight}>Cost Basis</th>
                                        <th scope="col">Code / Adj. (Col g)</th>
                                        <th scope="col" className={styles.numRight}>Gain / Loss</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {pack.form8949.rows.length === 0 ? (
                                        <tr>
                                            <td colSpan={6} className={styles.emptyState}>
                                                No taxable dispositions recorded for {pack.taxYear}.
                                            </td>
                                        </tr>
                                    ) : (
                                        pack.form8949.rows.map((r) => (
                                            <tr key={`${r.activityId}-${r.term}`}>
                                                <td>
                                                    <strong>{r.symbol}</strong> ({r.quantitySold.toFixed(2)} sh) · Box {r.box}
                                                    <div className={styles.kpiSub}>{r.dateSold} · {r.accountLabel}</div>
                                                </td>
                                                <td>{r.term === 'LONG_TERM' ? 'Long-Term' : 'Short-Term'}</td>
                                                <td className={styles.numRight}>{fmtMoney(r.proceeds, 'USD', 2)}</td>
                                                <td className={styles.numRight}>{fmtMoney(r.costBasis, 'USD', 2)}</td>
                                                <td className={r.adjustmentCode === 'W' ? styles.textWarning : ''}>
                                                    {r.adjustmentCode === 'W'
                                                        ? `W / +${fmtMoney(r.washSaleDisallowed, 'USD', 2)}`
                                                        : '—'}
                                                </td>
                                                <td className={`${styles.numRight} ${r.gainLoss >= 0 ? styles.textSuccess : styles.textDanger}`}>
                                                    <strong>{r.gainLoss >= 0 ? '+' : ''}{fmtMoney(r.gainLoss, 'USD', 2)}</strong>
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </section>
                </>
            ) : (
                <>
                    {/* India FY LTCG Exemption Meter */}
                    <section className={styles.card}>
                        <div className={styles.cardHeader} style={{ borderBottom: 'none', paddingBottom: 0 }}>
                            <div>
                                <h2 className={styles.cardTitle}>India {pack.periodLabel} (Apr–Mar) LTCG Exemption Meter</h2>
                                <p className={styles.cardSub}>
                                    Annual {fmtMoney(pack.summary.equityLtcgExemptionLimit, 'INR')} tax-free Equity/MF Long-Term Capital Gains allowance.
                                </p>
                            </div>
                            <strong className={styles.textSuccess}>
                                {fmtMoney(pack.summary.equityLtcgExemptionUsed, 'INR')} / {fmtMoney(pack.summary.equityLtcgExemptionLimit, 'INR')} used (
                                {fmtMoney(pack.summary.equityLtcgExemptionRemaining, 'INR')} left)
                            </strong>
                        </div>
                        <div className={styles.meterTrack} aria-hidden="true">
                            <div
                                className={`${styles.meterFill} ${
                                    pack.summary.equityLtcgExemptionRemaining <= 0 ? styles.meterFillWarning : ''
                                }`}
                                style={{
                                    width: `${Math.min(
                                        100,
                                        pack.summary.equityLtcgExemptionLimit > 0
                                            ? (pack.summary.equityLtcgExemptionUsed / pack.summary.equityLtcgExemptionLimit) * 100
                                            : 0
                                    )}%`,
                                }}
                            />
                        </div>
                    </section>

                    <section className={styles.kpiGrid4} aria-label="India capital gains and dividend summary">
                        <article className={styles.kpiCard}>
                            <span className={styles.kpiLabel}>Equity/MF STCG ({pack.summary.equityStcgTaxRatePct}%)</span>
                            <div className={styles.kpiValue}>{fmtMoney(pack.summary.equityStcgGain, 'INR')}</div>
                            <span className={styles.kpiSub}>Est. tax: {fmtMoney(pack.summary.equityStcgEstimatedTax, 'INR')}</span>
                        </article>
                        <article className={styles.kpiCard}>
                            <span className={styles.kpiLabel}>Equity/MF LTCG ({pack.summary.equityLtcgTaxRatePct}%)</span>
                            <div className={`${styles.kpiValue} ${styles.textSuccess}`}>
                                {fmtMoney(pack.summary.equityLtcgGain, 'INR')}
                            </div>
                            <span className={styles.kpiSub}>
                                Est. tax: {fmtMoney(pack.summary.equityLtcgEstimatedTax, 'INR')} (above ₹1.25L)
                            </span>
                        </article>
                        <article className={styles.kpiCard}>
                            <span className={styles.kpiLabel}>Debt / ULIP (Slab)</span>
                            <div className={styles.kpiValue}>{fmtMoney(pack.summary.debtAndUlipSlabGain, 'INR')}</div>
                            <span className={styles.kpiSub}>Taxed at marginal slab rate</span>
                        </article>
                        <article className={styles.kpiCard}>
                            <span className={styles.kpiLabel}>Dividend Income</span>
                            <div className={styles.kpiValue}>{fmtMoney(pack.summary.dividendIncome, 'INR')}</div>
                            <span className={styles.kpiSub}>Per-demat TDS check</span>
                        </article>
                    </section>

                    <section className={styles.tableCard}>
                        <div className={styles.tableHeader}>
                            <h2 className={styles.cardTitle}>India Per-Demat FIFO Capital Gains ({pack.periodLabel})</h2>
                        </div>
                        <div tabIndex={0} role="region" aria-label="India FY capital gains table" className={styles.tableScroll}>
                            <table className={styles.table}>
                                <thead>
                                    <tr>
                                        <th scope="col">Date / Security</th>
                                        <th scope="col">Bucket</th>
                                        <th scope="col" className={styles.numRight}>Proceeds</th>
                                        <th scope="col" className={styles.numRight}>Cost Basis</th>
                                        <th scope="col" className={styles.numRight}>Gain / Loss</th>
                                        <th scope="col">Rate</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {pack.rows.length === 0 ? (
                                        <tr>
                                            <td colSpan={6} className={styles.emptyState}>
                                                No taxable dispositions recorded during {pack.periodLabel}.
                                            </td>
                                        </tr>
                                    ) : (
                                        pack.rows.map((r) => (
                                            <tr key={`${r.activityId}-${r.assetBucket}`}>
                                                <td>
                                                    <strong>{r.symbol}</strong> ({r.quantitySold.toFixed(2)} sh)
                                                    <div className={styles.kpiSub}>{r.date} · {r.accountLabel}</div>
                                                </td>
                                                <td><span className={styles.badge}>{r.assetBucket.replace('_', ' ')}</span></td>
                                                <td className={styles.numRight}>{fmtMoney(r.proceeds, 'INR', 2)}</td>
                                                <td className={styles.numRight}>{fmtMoney(r.costBasis, 'INR', 2)}</td>
                                                <td className={`${styles.numRight} ${r.gainLoss >= 0 ? styles.textSuccess : styles.textDanger}`}>
                                                    <strong>{r.gainLoss >= 0 ? '+' : ''}{fmtMoney(r.gainLoss, 'INR', 2)}</strong>
                                                </td>
                                                <td>{r.taxRateLabel}</td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </section>
                </>
            )}

            <details className={styles.detailsBox}>
                <summary className={styles.summaryTrigger}>
                    ? Important Disclaimer &amp; Methodology Notes
                </summary>
                <p className={styles.detailsBody}>
                    Tax filing packs reuse Ascend&apos;s <code className={styles.inlineCode}>tax-lots.ts</code> and <code className={styles.inlineCode}>tax-alpha.ts</code> engines so figures reconcile with <code className={styles.inlineCode}>/analysis/[symbol]</code>. Exported CSVs escape spreadsheet formula prefixes for safety. These worksheets are informational only and do not constitute tax, legal, or accounting advice—always confirm final filings with your CPA/tax software and brokerage slips (T5008 / 1099-B / AIS).
                </p>
            </details>

            {/* Printable Audit Worksheet Native Modal */}
            <dialog
                ref={printDialogRef}
                aria-labelledby="tax-pack-print-title"
                className={styles.dialog}
                {...DIALOG_CLOSEDBY_ATTR}
                onClose={() => {
                    if (printDialogRef.current) printDialogRef.current.returnValue = '';
                }}
            >
                <div className={styles.dialogInner}>
                    <div className={styles.dialogHeader}>
                        <div>
                            <h1 id="tax-pack-print-title" className={styles.dialogTitle}>
                                Printable Tax Audit Worksheet
                            </h1>
                            <p className={styles.dialogSubtitle}>
                                {pack ? `${pack.jurisdiction} · ${pack.periodLabel} (${pack.startDate} to ${pack.endDate})` : ''}
                            </p>
                        </div>
                        <button
                            type="button"
                            className={styles.secondaryBtn}
                            onClick={() => printDialogRef.current?.close()}
                            aria-label="Close audit worksheet dialog"
                        >
                            <MdClose size={16} aria-hidden="true" />
                        </button>
                    </div>

                    {pack && (
                        <div className={styles.auditSheet}>
                            {pack.jurisdiction === 'CA' ? (
                                <>
                                    <div>
                                        <strong>Included Sections:</strong> CRA Schedule 3 ({pack.schedule3.rows.length} disposals, net{' '}
                                        {fmtMoney(pack.schedule3.totalNetGainLoss, 'CAD', 2)}, taxable @ {pack.inclusionRatePct}%:{' '}
                                        {fmtMoney(pack.schedule3.totalTaxableCapitalGain, 'CAD', 2)}), Form T1135 status:{' '}
                                        <strong>{pack.t1135.filingStatus}</strong> (peak month-end{' '}
                                        {fmtMoney(pack.t1135.peakMonthEndCostCad, 'CAD')}).
                                    </div>
                                    <div>
                                        <strong>Superficial Loss Adjustments:</strong>{' '}
                                        {fmtMoney(pack.schedule3.totalSuperficialLossDenied, 'CAD', 2)} denied across [-30, +30] day household window.
                                    </div>
                                </>
                            ) : pack.jurisdiction === 'US' ? (
                                <>
                                    <div>
                                        <strong>Included Sections:</strong> IRS Form 8949 ({pack.form8949.rows.length} lots) — Short-Term net{' '}
                                        {fmtMoney(pack.form8949.shortTermNetGainLoss, 'USD', 2)}, Long-Term net{' '}
                                        {fmtMoney(pack.form8949.longTermNetGainLoss, 'USD', 2)}.
                                    </div>
                                    <div>
                                        <strong>Wash-Sale Disallowed (Col g / Code W):</strong>{' '}
                                        {fmtMoney(pack.form8949.totalWashSaleDisallowed, 'USD', 2)}.
                                    </div>
                                </>
                            ) : (
                                <>
                                    <div>
                                        <strong>Included Sections:</strong> India {pack.periodLabel} Per-Demat FIFO ({pack.rows.length} disposals) — STCG:{' '}
                                        {fmtMoney(pack.summary.equityStcgGain, 'INR')}, LTCG:{' '}
                                        {fmtMoney(pack.summary.equityLtcgGain, 'INR')} (exemption used:{' '}
                                        {fmtMoney(pack.summary.equityLtcgExemptionUsed, 'INR')} / ₹1,25,000).
                                    </div>
                                    <div>
                                        <strong>Debt/ULIP &amp; Dividends:</strong> Debt/ULIP slab{' '}
                                        {fmtMoney(pack.summary.debtAndUlipSlabGain, 'INR')}, Dividends{' '}
                                        {fmtMoney(pack.summary.dividendIncome, 'INR')}.
                                    </div>
                                </>
                            )}
                            <div>
                                <strong>Generated:</strong> {new Date(pack.generatedAt).toLocaleString()} · <em>Informational only, not tax advice.</em>
                            </div>
                        </div>
                    )}

                    <div className={styles.dialogFooter}>
                        <button
                            type="button"
                            className={styles.secondaryBtn}
                            onClick={() => printDialogRef.current?.close()}
                        >
                            Done
                        </button>
                        <button
                            type="button"
                            className={styles.primaryBtn}
                            onClick={() => window.print()}
                        >
                            <MdPrint size={16} aria-hidden="true" />
                            Trigger Browser Print
                        </button>
                    </div>
                </div>
            </dialog>
        </div>
    );
}
