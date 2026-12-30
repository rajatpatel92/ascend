'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { useCurrency } from '@/context/CurrencyContext';
import { analyzeEtfOverlapAndFees, type EtfOverlapConstituent } from '@/lib/etf-overlap';
import type { UnderlyingHoldingEntry } from '@/lib/issuers/types';
import styles from './EtfOverlapFeesTab.module.css';

interface Props {
    constituents: Array<{
        symbol: string;
        name?: string | null;
        type?: string | null;
        value: number;
        valueTarget?: number;
        conversionRate?: number;
        expenseRatio?: number | null;
        expenseRatioSource?: 'OVERRIDE' | 'AUTO' | null;
        fundDomicile?: string | null;
    }>;
    holdingsBySymbol: Record<string, UnderlyingHoldingEntry[]>;
    isLoadingHoldings: boolean;
    onMerUpdated: () => void;
}

interface SessionUser {
    role?: string;
}

const RETURN_PRESETS = [5, 7, 8, 10] as const;

function getHeatColor(pct: number, isDiag: boolean): string {
    if (isDiag) return 'var(--hover-bg)';
    if (pct >= 60) return 'rgba(239, 68, 68, 0.28)';
    if (pct >= 40) return 'rgba(245, 158, 11, 0.28)';
    if (pct >= 20) return 'rgba(99, 102, 241, 0.22)';
    if (pct > 0) return 'rgba(16, 185, 129, 0.14)';
    return 'var(--background)';
}

export default function EtfOverlapFeesTab({
    constituents,
    holdingsBySymbol,
    isLoadingHoldings,
    onMerUpdated,
}: Props) {
    const { format } = useCurrency();
    const { data: session } = useSession();
    const role = (session?.user as SessionUser | undefined)?.role || 'VIEWER';
    const canEditMer = role === 'ADMIN' || role === 'EDITOR';

    const [expectedReturnPct, setExpectedReturnPct] = useState<number>(7);
    const [selectedPairKey, setSelectedPairKey] = useState<string | null>(null);
    const [editingSymbol, setEditingSymbol] = useState<string | null>(null);
    const [merDraft, setMerDraft] = useState<string>('');
    const [isSavingMer, setIsSavingMer] = useState(false);
    const [merError, setMerError] = useState<string | null>(null);

    const analysisInput: EtfOverlapConstituent[] = useMemo(
        () =>
            constituents.map((c) => ({
                symbol: c.symbol,
                name: c.name,
                type: c.type,
                value:
                    typeof c.valueTarget === 'number' && Number.isFinite(c.valueTarget)
                        ? c.valueTarget
                        : c.value * (typeof c.conversionRate === 'number' && c.conversionRate > 0 ? c.conversionRate : 1),
                expenseRatio: c.expenseRatio ?? null,
                expenseRatioSource: c.expenseRatioSource ?? null,
                fundDomicile: c.fundDomicile ?? null,
                topHoldings: holdingsBySymbol[c.symbol] || holdingsBySymbol[c.symbol.toUpperCase()] || null,
            })),
        [constituents, holdingsBySymbol]
    );

    const result = useMemo(
        () => analyzeEtfOverlapAndFees(analysisInput, { expectedReturnPct }),
        [analysisInput, expectedReturnPct]
    );

    const activePair = useMemo(() => {
        if (result.pairs.length === 0) return null;
        if (selectedPairKey) {
            const match = result.pairs.find(
                (p) =>
                    `${p.symbolA}::${p.symbolB}` === selectedPairKey ||
                    `${p.symbolB}::${p.symbolA}` === selectedPairKey
            );
            if (match) return match;
        }
        return result.pairs[0];
    }, [result.pairs, selectedPairKey]);

    const handleSaveMer = async (symbol: string) => {
        const parsed = Number(merDraft);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 5) {
            setMerError('Enter an MER percentage between 0% and 5%.');
            return;
        }
        setIsSavingMer(true);
        setMerError(null);
        try {
            const res = await fetch('/api/settings/mer-overrides', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ symbol, expenseRatioPercent: parsed }),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                setMerError(body.error || 'Failed to save MER override.');
                return;
            }
            setEditingSymbol(null);
            onMerUpdated();
        } catch {
            setMerError('Network error while saving MER override.');
        } finally {
            setIsSavingMer(false);
        }
    };

    return (
        <div className={styles.wrapper}>
            <div className={styles.kpiGrid}>
                <div className={styles.kpiCard}>
                    <div className={styles.kpiLabelRow}>
                        <span title="Value-weighted management expense ratio across your ETFs and mutual funds only.">
                            Weighted Fund MER
                        </span>
                    </div>
                    <div className={styles.kpiValue}>{result.summary.weightedFundMerPct.toFixed(2)}%</div>
                    <div className={styles.kpiSub}>
                        {result.funds.length} fund{result.funds.length === 1 ? '' : 's'} ({Math.round(result.summary.weightedFundMerPct * 100)} bps)
                    </div>
                </div>

                <div className={styles.kpiCard}>
                    <div className={styles.kpiLabelRow}>
                        <span title="Portfolio-wide effective fee rate including 0%-MER direct stocks, bonds, and cash.">
                            Blended Portfolio MER
                        </span>
                    </div>
                    <div className={styles.kpiValue}>{result.summary.blendedPortfolioMerPct.toFixed(2)}%</div>
                    <div className={styles.kpiSub}>
                        Includes 0% direct equities &amp; cash
                    </div>
                </div>

                <div className={styles.kpiCard}>
                    <div className={styles.kpiLabelRow}>
                        <span title="Estimated dollars paid in fund management fees every year at current portfolio value.">
                            Annual Fee Drag
                        </span>
                    </div>
                    <div className={styles.kpiValue}>{format(result.summary.annualFeeDrag)}</div>
                    <div className={styles.kpiSub}>
                        {result.summary.fundsMissingMerCount > 0
                            ? `${result.summary.fundsMissingMerCount} fund(s) missing MER`
                            : 'All held funds have MER data'}
                    </div>
                </div>

                <div className={styles.kpiCard}>
                    <div className={styles.kpiLabelRow}>
                        <span title="Compounded 10-year wealth lost to fees (including foregone investment growth).">
                            10-Yr Fee Drag
                        </span>
                        <div className={styles.returnPillRow} role="group" aria-label="Expected return rate">
                            {RETURN_PRESETS.map((r) => (
                                <button
                                    key={r}
                                    type="button"
                                    className={`${styles.returnPill} ${expectedReturnPct === r ? styles.returnPillActive : ''}`}
                                    onClick={() => setExpectedReturnPct(r)}
                                >
                                    {r}%
                                </button>
                            ))}
                        </div>
                    </div>
                    <div className={styles.kpiValue}>{format(result.summary.tenYearFeeDrag)}</div>
                    <div className={styles.kpiSub}>
                        Assuming {expectedReturnPct}% annualized gross return
                    </div>
                </div>
            </div>

            {result.consolidationHints.length > 0 && (
                <section className={styles.card} aria-label="Fund consolidation hints">
                    <div className={styles.cardHeader}>
                        <div>
                            <h3 className={styles.cardTitle}>Consolidation Opportunities</h3>
                            <p className={styles.cardSub}>
                                Pairs with &ge;40% holdings overlap and &ge;8 bps MER spread. Consider redirecting <em>new</em> buys to the lower-fee wrapper first.
                            </p>
                        </div>
                    </div>
                    <div className={styles.hintGrid}>
                        {result.consolidationHints.map((hint) => (
                            <div key={`${hint.symbolA}-${hint.symbolB}`} className={styles.hintCard}>
                                <div className={styles.hintTitle}>
                                    <span>
                                        {hint.reduceSymbol} &rarr; {hint.keepSymbol}
                                    </span>
                                    <span className={styles.hintSavings}>
                                        Save ~{format(hint.estimatedAnnualSavings)}/yr
                                    </span>
                                </div>
                                <div className={styles.hintBody}>{hint.rationale}</div>
                            </div>
                        ))}
                    </div>
                </section>
            )}

            <section className={styles.card} aria-label="ETF pairwise overlap matrix">
                <div className={styles.cardHeader}>
                    <div>
                        <h3 className={styles.cardTitle}>Pairwise Fund Overlap Matrix</h3>
                        <p className={styles.cardSub}>
                            Calculated via <code style={{ fontSize: '0.76rem' }}>&Sigma; min(w<sub>A,i</sub>, w<sub>B,i</sub>)</code> across disclosed underlying securities (dual-class shares kept separate). Click any cell to inspect shared stocks.
                        </p>
                    </div>
                    <Link href="/settings/tax" className={styles.inlineEditBtn}>
                        Manage MER Overrides
                    </Link>
                </div>

                {isLoadingHoldings ? (
                    <div className={styles.emptyState}>Loading underlying ETF/mutual fund disclosures…</div>
                ) : result.matrixSymbols.length < 2 ? (
                    <div className={styles.emptyState}>
                        At least two ETFs or mutual funds with disclosed underlying holdings are required to compute pairwise overlap ({result.matrixSymbols.length} found).
                    </div>
                ) : (
                    <div className={styles.matrixLayout}>
                        <div className={styles.tableWrap}>
                            <table className={styles.matrixTable}>
                                <thead>
                                    <tr>
                                        <th className={styles.matrixTh} aria-label="Fund symbol" />
                                        {result.matrixSymbols.map((sym) => (
                                            <th key={sym} className={styles.matrixTh}>{sym}</th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {result.matrixSymbols.map((rowSym, i) => (
                                        <tr key={rowSym}>
                                            <th className={styles.matrixRowHeader}>{rowSym}</th>
                                            {result.matrixSymbols.map((colSym, j) => {
                                                const isDiag = i === j;
                                                const val = result.matrix[i][j];
                                                const isSelected =
                                                    !isDiag &&
                                                    activePair &&
                                                    ((activePair.symbolA === rowSym && activePair.symbolB === colSym) ||
                                                        (activePair.symbolA === colSym && activePair.symbolB === rowSym));
                                                return (
                                                    <td key={colSym}>
                                                        <button
                                                            type="button"
                                                            disabled={isDiag}
                                                            className={`${styles.matrixCellBtn} ${isSelected ? styles.matrixCellSelected : ''}`}
                                                            style={{ backgroundColor: getHeatColor(val, isDiag) }}
                                                            onClick={() => setSelectedPairKey(`${rowSym}::${colSym}`)}
                                                            aria-label={`${rowSym} vs ${colSym}: ${val.toFixed(0)}% overlap`}
                                                        >
                                                            {isDiag ? '—' : `${val.toFixed(0)}%`}
                                                        </button>
                                                    </td>
                                                );
                                            })}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>

                        {activePair && (
                            <aside className={styles.inspectorPanel} aria-label="Selected pair overlap breakdown">
                                <div className={styles.inspectorTitle}>
                                    <span>
                                        {activePair.symbolA} vs {activePair.symbolB}
                                    </span>
                                    <span>{activePair.overlapPct.toFixed(1)}% overlap</span>
                                </div>
                                <div className={styles.cardSub}>
                                    {activePair.sharedCount} shared underlying securities. Showing top contributors to overlap.
                                </div>
                                {activePair.topShared.length === 0 ? (
                                    <div className={styles.emptyState}>No shared underlying equities detected.</div>
                                ) : (
                                    <ul className={styles.sharedList}>
                                        {activePair.topShared.map((s) => (
                                            <li key={s.key} className={styles.sharedRow}>
                                                <span>
                                                    <strong>{s.ticker || s.name}</strong>{' '}
                                                    {s.ticker && <span style={{ color: 'var(--text-secondary)' }}>{s.name}</span>}
                                                </span>
                                                <span>
                                                    {s.weightA.toFixed(1)}% / {s.weightB.toFixed(1)}%{' '}
                                                    <strong>({s.overlapContributionPct.toFixed(2)}%)</strong>
                                                </span>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </aside>
                        )}
                    </div>
                )}
            </section>

            <section className={styles.card} aria-label="Fund fee audit table">
                <div className={styles.cardHeader}>
                    <div>
                        <h3 className={styles.cardTitle}>Fund Expense Ratio (MER) Audit</h3>
                        <p className={styles.cardSub}>
                            Verify auto-synced fees or override MER inline for Indian direct mutual funds and specialty wrappers.
                        </p>
                    </div>
                </div>

                {merError && <div role="alert" className={styles.errorBanner}>{merError}</div>}

                {result.funds.length === 0 ? (
                    <div className={styles.emptyState}>No ETFs or mutual funds in the current filter scope.</div>
                ) : (
                    <div className={styles.tableWrap}>
                        <table className={styles.auditTable}>
                            <thead>
                                <tr>
                                    <th>Fund</th>
                                    <th className={styles.numRight}>Value</th>
                                    <th className={styles.numRight}>Weight</th>
                                    <th>Domicile</th>
                                    <th className={styles.numRight}>MER (%)</th>
                                    <th>Source</th>
                                    <th className={styles.numRight}>Est. Fee / Yr</th>
                                    {canEditMer && <th className={styles.numRight}>Action</th>}
                                </tr>
                            </thead>
                            <tbody>
                                {result.funds.map((fund) => (
                                    <tr key={fund.symbol}>
                                        <td>
                                            <strong>{fund.symbol}</strong>
                                            <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                                                {fund.name}
                                            </div>
                                        </td>
                                        <td className={styles.numRight}>{format(fund.value)}</td>
                                        <td className={styles.numRight}>{fund.portfolioWeightPct.toFixed(1)}%</td>
                                        <td>{fund.fundDomicile || '—'}</td>
                                        <td className={styles.numRight}>
                                            {editingSymbol === fund.symbol ? (
                                                <div className={styles.merEditRow}>
                                                    <input
                                                        type="number"
                                                        min={0}
                                                        max={5}
                                                        step="0.01"
                                                        value={merDraft}
                                                        onChange={(e) => setMerDraft(e.target.value)}
                                                        className={styles.merInput}
                                                        aria-label={`Override MER for ${fund.symbol}`}
                                                    />
                                                    <button
                                                        type="button"
                                                        className={styles.saveSmallBtn}
                                                        disabled={isSavingMer}
                                                        onClick={() => void handleSaveMer(fund.symbol)}
                                                    >
                                                        Save
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={styles.inlineEditBtn}
                                                        onClick={() => setEditingSymbol(null)}
                                                    >
                                                        Cancel
                                                    </button>
                                                </div>
                                            ) : fund.expenseRatioPct !== null ? (
                                                `${fund.expenseRatioPct.toFixed(2)}%`
                                            ) : (
                                                '—'
                                            )}
                                        </td>
                                        <td>
                                            {fund.expenseRatioSource === 'OVERRIDE' ? (
                                                <span className={`${styles.badge} ${styles.badgeOverride}`}>Override</span>
                                            ) : fund.expenseRatioSource === 'AUTO' ? (
                                                <span className={`${styles.badge} ${styles.badgeAuto}`}>Synced</span>
                                            ) : (
                                                <span className={styles.badge}>Missing</span>
                                            )}
                                        </td>
                                        <td className={styles.numRight}>
                                            {fund.expenseRatioPct !== null ? format(fund.annualFeeCost) : '—'}
                                        </td>
                                        {canEditMer && (
                                            <td className={styles.numRight}>
                                                {editingSymbol !== fund.symbol && (
                                                    <button
                                                        type="button"
                                                        className={styles.inlineEditBtn}
                                                        onClick={() => {
                                                            setMerError(null);
                                                            setEditingSymbol(fund.symbol);
                                                            setMerDraft(
                                                                fund.expenseRatioPct !== null
                                                                    ? fund.expenseRatioPct.toFixed(2)
                                                                    : ''
                                                            );
                                                        }}
                                                    >
                                                        Edit MER
                                                    </button>
                                                )}
                                            </td>
                                        )}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
        </div>
    );
}
