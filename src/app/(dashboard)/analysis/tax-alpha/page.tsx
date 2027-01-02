'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { MdContentCopy, MdSettings } from 'react-icons/md';
import { useCurrency } from '@/context/CurrencyContext';
import type {
    ActiveCooldownItem,
    AssetLocationAuditResult,
    TaxAlphaOwnerMeta,
    TaxLossCandidate,
    WashConflictEvent,
} from '@/lib/tax-alpha';
import TaxFilingPacksTab from './_components/TaxFilingPacksTab';
import styles from './page.module.css';

interface TaxAlphaApiResponse {
    currency: string;
    selectedOwnerId: string | null;
    primaryJurisdiction: 'CA' | 'US' | 'IN';
    owners: TaxAlphaOwnerMeta[];
    ytdRealizedGainDisplay: number;
    candidates: TaxLossCandidate[];
    washConflicts: WashConflictEvent[];
    activeCooldowns: ActiveCooldownItem[];
    dripHazards: Array<{ symbol: string; note: string; exDividendDate: string | null }>;
    assetLocation: AssetLocationAuditResult;
}

const MIN_LOSS_PRESETS = [100, 250, 500, 1000] as const;

export default function TaxAlphaPage() {
    const { format, currency } = useCurrency();
    const [activeTab, setActiveTab] = useState<'tlh' | 'radar' | 'fwt' | 'packs'>('tlh');
    const [selectedOwnerId, setSelectedOwnerId] = useState('');
    const [minLoss, setMinLoss] = useState<number>(250);
    const [whatIfRate, setWhatIfRate] = useState<string>('');
    const [data, setData] = useState<TaxAlphaApiResponse | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const [selectedCandidateKey, setSelectedCandidateKey] = useState<string | null>(null);
    const [harvestPct, setHarvestPct] = useState<number>(100);
    const [copiedNotice, setCopiedNotice] = useState(false);

    const fetchTaxAlpha = useCallback(
        async (signal?: AbortSignal) => {
            setIsLoading(true);
            setError(null);
            try {
                const params = new URLSearchParams({
                    currency,
                    minLoss: String(minLoss),
                });
                if (selectedOwnerId) params.set('ownerId', selectedOwnerId);
                if (whatIfRate.trim() !== '' && Number.isFinite(Number(whatIfRate))) {
                    params.set('taxRate', whatIfRate.trim());
                }
                const res = await fetch(`/api/analytics/tax-alpha?${params.toString()}`, {
                    signal,
                    cache: 'no-store',
                });
                if (!res.ok) {
                    const body = await res.json().catch(() => ({}));
                    throw new Error(body.error || `HTTP ${res.status}`);
                }
                const payload = (await res.json()) as TaxAlphaApiResponse;
                if (!signal?.aborted) {
                    setData(payload);
                }
            } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                setError(err instanceof Error ? err.message : 'Failed to load Tax Alpha analytics.');
            } finally {
                if (!signal?.aborted) setIsLoading(false);
            }
        },
        [currency, minLoss, selectedOwnerId, whatIfRate]
    );

    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            await fetchTaxAlpha(controller.signal);
        };
        void run();
        return () => controller.abort();
    }, [fetchTaxAlpha]);

    const totalHarvestableLoss = useMemo(
        () => (data?.candidates || []).reduce((s, c) => s + Math.abs(c.unrealizedLossDisplay), 0),
        [data]
    );
    const totalEstTaxSavings = useMemo(
        () => (data?.candidates || []).reduce((s, c) => s + c.estimatedTaxSavingsDisplay, 0),
        [data]
    );

    const selectedCandidate = useMemo(() => {
        if (!data || data.candidates.length === 0) return null;
        return (
            data.candidates.find((c) => c.key === selectedCandidateKey) || data.candidates[0]
        );
    }, [data, selectedCandidateKey]);

    const simScale = harvestPct / 100;
    const simShares = selectedCandidate ? selectedCandidate.quantity * simScale : 0;
    const simProceeds = selectedCandidate ? selectedCandidate.marketValueDisplay * simScale : 0;
    const simLoss = selectedCandidate ? selectedCandidate.unrealizedLossDisplay * simScale : 0;
    const simLocalLoss = selectedCandidate ? selectedCandidate.localPriceLossDisplay * simScale : 0;
    const simFxLoss = selectedCandidate ? selectedCandidate.fxLossDisplay * simScale : 0;
    const simSavings = selectedCandidate ? selectedCandidate.estimatedTaxSavingsDisplay * simScale : 0;
    const primaryProxy = selectedCandidate?.suggestedProxies[0] ?? null;

    const checklistText = selectedCandidate
        ? [
              `Manual Tax-Loss Harvest Checklist (${selectedCandidate.jurisdiction})`,
              `1. Pause any automatic DRIP on ${selectedCandidate.symbol} across all household accounts.`,
              `2. Sell ${simShares.toFixed(4)} sh of ${selectedCandidate.symbol} in ${selectedCandidate.accountLabel} (est. proceeds ${format(simProceeds)}, est. realized loss ${format(simLoss)}).`,
              primaryProxy
                  ? `3. Optional replacement: Buy ~${format(simProceeds)} of ${primaryProxy.proxySymbol} (${primaryProxy.reason || 'different-index proxy ETF'}) to stay invested.`
                  : `3. Stay in cash or select a non-identical proxy ETF.`,
              `4. Do NOT repurchase ${selectedCandidate.symbol} in any household or registered account until on/after ${selectedCandidate.safeRebuyDate}.`,
          ].join('\n')
        : '';

    const handleCopyChecklist = async () => {
        if (!checklistText) return;
        try {
            await navigator.clipboard.writeText(checklistText);
            setCopiedNotice(true);
            window.setTimeout(() => setCopiedNotice(false), 2000);
        } catch {
            // Clipboard unavailable
        }
    };

    return (
        <div className={styles.container}>
            <header className={styles.header}>
                <div className={styles.headerTop}>
                    <div className={styles.titleGroup}>
                        <h1 className={styles.title}>Tax Alpha Center</h1>
                        <p className={styles.subtitle}>
                            Harvest taxable losses, avoid 30-day household superficial/wash-sale traps, and audit foreign withholding tax (FWT) leaks — informational only, no automatic orders.
                        </p>
                    </div>
                    <Link href="/settings/tax" className={styles.linkBtn}>
                        <MdSettings size={16} aria-hidden="true" />
                        Customize Proxy Pairs
                    </Link>
                </div>

                <div className={styles.toolbar}>
                    {data && data.owners.length > 0 && (
                        <label className={styles.controlGroup}>
                            <span>Owner</span>
                            <select
                                className={styles.select}
                                value={selectedOwnerId}
                                onChange={(e) => setSelectedOwnerId(e.target.value)}
                            >
                                <option value="">All Accessible Owners</option>
                                {data.owners.map((o) => (
                                    <option key={o.id} value={o.id}>
                                        {o.name} ({o.taxJurisdiction})
                                    </option>
                                ))}
                            </select>
                        </label>
                    )}

                    <label className={styles.controlGroup}>
                        <span>What-If Tax Rate (%)</span>
                        <input
                            type="number"
                            min={0}
                            max={100}
                            step="0.1"
                            placeholder="Saved rate"
                            value={whatIfRate}
                            onChange={(e) => setWhatIfRate(e.target.value)}
                            className={styles.rateInput}
                        />
                    </label>

                    <div className={styles.controlGroup}>
                        <span>Min Loss</span>
                        <div className={styles.pillGroup} role="group" aria-label="Minimum harvestable loss filter">
                            {MIN_LOSS_PRESETS.map((val) => (
                                <button
                                    key={val}
                                    type="button"
                                    className={`${styles.pillBtn} ${minLoss === val ? styles.pillBtnActive : ''}`}
                                    onClick={() => setMinLoss(val)}
                                >
                                    {format(val, { maximumFractionDigits: 0 })}
                                </button>
                            ))}
                        </div>
                    </div>
                </div>
            </header>

            {error && <div role="alert" className={styles.errorBanner}>{error}</div>}

            <section className={styles.kpiGrid} aria-label="Tax alpha summary metrics">
                <article className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Harvestable Losses</span>
                    <span className={`${styles.kpiValue} ${totalHarvestableLoss > 0 ? styles.negative : ''}`}>
                        {format(totalHarvestableLoss)}
                    </span>
                    <span className={styles.kpiSub}>
                        {data?.candidates.length ?? 0} taxable candidate{(data?.candidates.length ?? 0) === 1 ? '' : 's'} &bull; YTD realized: {format(data?.ytdRealizedGainDisplay ?? 0)}
                    </span>
                </article>

                <article className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Est. Tax Savings</span>
                    <span className={`${styles.kpiValue} ${totalEstTaxSavings > 0 ? styles.positive : ''}`}>
                        {format(totalEstTaxSavings)}
                    </span>
                    <span className={styles.kpiSub}>
                        {whatIfRate.trim() !== '' ? `Using ${whatIfRate}% what-if rate` : 'Using owner saved tax rates'}
                    </span>
                </article>

                <article className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>30-Day Cooldowns</span>
                    <span className={`${styles.kpiValue} ${(data?.washConflicts.length ?? 0) > 0 ? styles.warning : ''}`}>
                        {data?.activeCooldowns.length ?? 0}
                    </span>
                    <span className={styles.kpiSub}>
                        {data?.washConflicts.length ?? 0} conflict{(data?.washConflicts.length ?? 0) === 1 ? '' : 's'} &bull; {data?.dripHazards.length ?? 0} DRIP alert{(data?.dripHazards.length ?? 0) === 1 ? '' : 's'}
                    </span>
                </article>

                <article className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Asset Location Score</span>
                    <span className={styles.kpiValue}>
                        {data?.assetLocation.efficiencyScore ?? 100} / 100
                    </span>
                    <span className={styles.kpiSub}>
                        Est. FWT / drag: {format(data?.assetLocation.totalAnnualLeakDisplay ?? 0)}/yr
                    </span>
                </article>
            </section>

            <nav className={styles.tabBar} role="tablist" aria-label="Tax alpha sections">
                <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'tlh'}
                    className={`${styles.tabBtn} ${activeTab === 'tlh' ? styles.tabBtnActive : ''}`}
                    onClick={() => setActiveTab('tlh')}
                >
                    TLH Scanner &amp; Swap Simulator
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'radar'}
                    className={`${styles.tabBtn} ${activeTab === 'radar' ? styles.tabBtnActive : ''}`}
                    onClick={() => setActiveTab('radar')}
                >
                    30-Day Radar ({(data?.activeCooldowns.length ?? 0) + (data?.washConflicts.length ?? 0)})
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'fwt'}
                    className={`${styles.tabBtn} ${activeTab === 'fwt' ? styles.tabBtnActive : ''}`}
                    onClick={() => setActiveTab('fwt')}
                >
                    Asset Location &amp; FWT Auditor
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'packs'}
                    className={`${styles.tabBtn} ${activeTab === 'packs' ? styles.tabBtnActive : ''}`}
                    onClick={() => setActiveTab('packs')}
                >
                    Tax Filing Packs
                </button>
            </nav>

            {activeTab === 'packs' ? (
                <TaxFilingPacksTab
                    ownerId={selectedOwnerId}
                    defaultJurisdiction={data?.primaryJurisdiction || 'CA'}
                />
            ) : isLoading && !data ? (
                <div className={styles.emptyState}>Scanning taxable lots, household 30-day windows, and FWT exposure…</div>
            ) : activeTab === 'tlh' ? (
                <div className={styles.splitGrid}>
                    <section className={styles.card} aria-label="Tax-loss harvesting candidates">
                        <div>
                            <h2 className={styles.cardTitle}>Taxable Loss Candidates</h2>
                            <p className={styles.cardSub}>
                                Excludes TFSA, RRSP, FHSA, Roth IRA, and 401(k). Splits Local Price vs. FX losses using Wave 1 trade-date exchange rates.
                            </p>
                        </div>

                        {!data || data.candidates.length === 0 ? (
                            <div className={styles.emptyState}>
                                No taxable positions exceed the {format(minLoss, { maximumFractionDigits: 0 })} unrealized loss threshold.
                            </div>
                        ) : (
                            <div className={styles.tableWrap}>
                                <table className={styles.table}>
                                    <thead>
                                        <tr>
                                            <th>Security</th>
                                            <th>Account / Basis</th>
                                            <th className={styles.numRight}>Loss</th>
                                            <th className={styles.numRight}>Local / FX</th>
                                            <th className={styles.numRight}>Est. Savings</th>
                                            <th>Proxy Pair</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data.candidates.map((c) => {
                                            const isSelected = selectedCandidate?.key === c.key;
                                            return (
                                                <tr
                                                    key={c.key}
                                                    className={isSelected ? styles.rowSelected : ''}
                                                    style={{ cursor: 'pointer' }}
                                                    onClick={() => setSelectedCandidateKey(c.key)}
                                                >
                                                    <td>
                                                        <strong>{c.symbol}</strong>
                                                        {c.hasDripHazard && (
                                                            <div>
                                                                <span className={`${styles.badge} ${styles.badgeWarning}`}>DRIP Alert</span>
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td>
                                                        <div>{c.accountLabel}</div>
                                                        <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                                                            {c.ownerName} &bull; {c.methodUsed}
                                                        </div>
                                                    </td>
                                                    <td className={`${styles.numRight} ${styles.negative}`}>
                                                        <strong>{format(c.unrealizedLossDisplay)}</strong>
                                                    </td>
                                                    <td className={styles.numRight} style={{ fontSize: '0.72rem' }}>
                                                        <div>Loc: {format(c.localPriceLossDisplay, { maximumFractionDigits: 0 })}</div>
                                                        <div style={{ color: 'var(--text-secondary)' }}>
                                                            FX: {format(c.fxLossDisplay, { maximumFractionDigits: 0 })}
                                                        </div>
                                                    </td>
                                                    <td className={`${styles.numRight} ${styles.positive}`}>
                                                        <strong>{format(c.estimatedTaxSavingsDisplay)}</strong>
                                                        <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                                                            @{c.effectiveTaxRatePct.toFixed(1)}%
                                                        </div>
                                                    </td>
                                                    <td>
                                                        {c.suggestedProxies[0] ? (
                                                            <span className={`${styles.badge} ${styles.badgeOptimal}`}>
                                                                {c.suggestedProxies[0].proxySymbol}
                                                            </span>
                                                        ) : (
                                                            <Link
                                                                href="/settings/tax"
                                                                className={styles.addPairLink}
                                                                onClick={(e) => e.stopPropagation()}
                                                            >
                                                                + Add pair
                                                            </Link>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </section>

                    <aside className={styles.card} aria-label="Interactive swap simulator">
                        <div>
                            <h2 className={styles.cardTitle}>Interactive Swap Simulator</h2>
                            <p className={styles.cardSub}>
                                {selectedCandidate
                                    ? `Preview harvesting ${selectedCandidate.symbol} without leaving your strategy exposed.`
                                    : 'Select a taxable loss candidate to simulate a manual harvest & proxy swap.'}
                            </p>
                        </div>

                        {selectedCandidate && (
                            <div className={styles.simBox}>
                                <div className={styles.simRow}>
                                    <span>Harvest Amount</span>
                                    <strong>{harvestPct}% ({simShares.toFixed(3)} sh)</strong>
                                </div>
                                <input
                                    type="range"
                                    min={10}
                                    max={100}
                                    step={5}
                                    value={harvestPct}
                                    onChange={(e) => setHarvestPct(Number(e.target.value))}
                                    className={styles.rangeSlider}
                                    aria-label="Percentage of position to harvest"
                                />

                                <div className={styles.simRow}>
                                    <span>Estimated Realized Loss</span>
                                    <strong className={styles.negative}>{format(simLoss)}</strong>
                                </div>
                                <div className={styles.simRow} style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>
                                    <span>Local Price / FX Split</span>
                                    <span>{format(simLocalLoss, { maximumFractionDigits: 0 })} / {format(simFxLoss, { maximumFractionDigits: 0 })}</span>
                                </div>
                                <div className={styles.simRow}>
                                    <span>Estimated Tax Savings</span>
                                    <strong className={styles.positive}>{format(simSavings)}</strong>
                                </div>
                                <div className={styles.simRow}>
                                    <span>Safe Re-Buy Date</span>
                                    <strong>{selectedCandidate.safeRebuyDate}</strong>
                                </div>
                                <div className={styles.simRow}>
                                    <span>Suggested Proxy</span>
                                    <strong>{primaryProxy ? primaryProxy.proxySymbol : 'Cash / Custom'}</strong>
                                </div>

                                {selectedCandidate.hasDripHazard && selectedCandidate.dripHazardNote && (
                                    <div className={`${styles.badge} ${styles.badgeWarning}`} style={{ whiteSpace: 'normal', borderRadius: '8px', padding: '0.45rem 0.65rem' }}>
                                        {selectedCandidate.dripHazardNote}
                                    </div>
                                )}

                                <div className={styles.checklistBox}>
                                    <div className={styles.checklistTitle}>{checklistText.split('\n')[0]}</div>
                                    <ol className={styles.checklistSteps}>
                                        {checklistText
                                            .split('\n')
                                            .slice(1)
                                            .map((line, i) => (
                                                <li key={i}>{line.replace(/^\d+\.\s*/, '')}</li>
                                            ))}
                                    </ol>
                                </div>

                                <button type="button" className={styles.actionBtn} onClick={() => void handleCopyChecklist()}>
                                    <MdContentCopy size={14} aria-hidden="true" />
                                    {copiedNotice ? 'Copied Manual Checklist!' : 'Copy Manual Checklist'}
                                </button>
                            </div>
                        )}
                    </aside>
                </div>
            ) : activeTab === 'radar' ? (
                <div className={styles.stackGrid}>
                    <section className={styles.card}>
                        <div>
                            <h2 className={styles.cardTitle}>Active 30-Day Cooldown Windows</h2>
                            <p className={styles.cardSub}>
                                Tickers sold at a loss in the last 30 days. Buying back before the Safe Re-Buy Date triggers CRA Superficial Loss or IRS Wash-Sale rules.
                            </p>
                        </div>
                        {!data || data.activeCooldowns.length === 0 ? (
                            <div className={styles.emptyState}>No active 30-day cooldowns detected.</div>
                        ) : (
                            <div className={styles.tableWrap}>
                                <table className={styles.table}>
                                    <thead>
                                        <tr>
                                            <th>Symbol</th>
                                            <th>Loss Sale Date</th>
                                            <th>Safe Re-Buy Date</th>
                                            <th className={styles.numRight}>Days Left</th>
                                            <th>Proxy Options</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data.activeCooldowns.map((cd) => (
                                            <tr key={`${cd.symbol}-${cd.lossSaleDate}`}>
                                                <td><strong>{cd.symbol}</strong></td>
                                                <td>{cd.lossSaleDate}</td>
                                                <td><strong>{cd.safeRebuyDate}</strong></td>
                                                <td className={`${styles.numRight} ${styles.warning}`}><strong>{cd.daysRemaining}d</strong></td>
                                                <td>
                                                    {cd.suggestedProxies.length > 0
                                                        ? cd.suggestedProxies.map((p) => p.proxySymbol).join(', ')
                                                        : '—'}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </section>

                    <section className={styles.card}>
                        <div>
                            <h2 className={styles.cardTitle}>Household Wash / Superficial Loss Conflicts</h2>
                            <p className={styles.cardSub}>
                                Scans [-30, +30] calendar days across all household &amp; registered accounts. Unauthorized spouse accounts are strictly anonymized.
                            </p>
                        </div>
                        {!data || data.washConflicts.length === 0 ? (
                            <div className={styles.emptyState}>No cross-account wash or superficial loss conflicts detected.</div>
                        ) : (
                            <div className={styles.tableWrap}>
                                <table className={styles.table}>
                                    <thead>
                                        <tr>
                                            <th>Severity</th>
                                            <th>Symbol</th>
                                            <th>Dates</th>
                                            <th>Conflict Account</th>
                                            <th>Explanation</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data.washConflicts.map((cf) => (
                                            <tr key={cf.id}>
                                                <td>
                                                    <span className={`${styles.badge} ${cf.isRegisteredPermanentDenial ? styles.badgeCritical : styles.badgeWarning}`}>
                                                        {cf.isRegisteredPermanentDenial ? 'Permanent Denial' : 'Deferred / ACB'}
                                                    </span>
                                                </td>
                                                <td><strong>{cf.symbol}</strong></td>
                                                <td style={{ whiteSpace: 'nowrap' }}>
                                                    Sale {cf.lossSaleDate}
                                                    <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                                                        Buy {cf.conflictDate} ({cf.daysApart}d)
                                                    </div>
                                                </td>
                                                <td>{cf.conflictScopeLabel}</td>
                                                <td style={{ fontSize: '0.75rem' }}>{cf.reason}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </section>

                    <section className={styles.card}>
                        <div>
                            <h2 className={styles.cardTitle}>Upcoming Automatic DRIP Hazards</h2>
                            <p className={styles.cardSub}>
                                Symbols with upcoming ex-dividend dates or recent DRIP reinvestments that can unintentionally trigger a 30-day superficial/wash-sale conflict.
                            </p>
                        </div>
                        {!data || data.dripHazards.length === 0 ? (
                            <div className={styles.emptyState}>No automatic DRIP hazards detected.</div>
                        ) : (
                            <div className={styles.tableWrap}>
                                <table className={styles.table}>
                                    <thead>
                                        <tr>
                                            <th>Symbol</th>
                                            <th>Ex-Dividend Date</th>
                                            <th>Details</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data.dripHazards.map((hz, i) => (
                                            <tr key={`${hz.symbol}-${hz.exDividendDate ?? 'none'}-${i}`}>
                                                <td><strong>{hz.symbol}</strong></td>
                                                <td style={{ whiteSpace: 'nowrap' }}>{hz.exDividendDate ?? '—'}</td>
                                                <td>{hz.note}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </section>
                </div>
            ) : (
                <section className={styles.card}>
                    <div>
                        <h2 className={styles.cardTitle}>Asset Location &amp; Foreign Withholding Tax (FWT) Auditor</h2>
                        <p className={styles.cardSub}>
                            Dollar-weighted optimality score across wrappers. Always redirect <strong>new contributions first</strong> before selling appreciated taxable positions.
                        </p>
                    </div>
                    <div className={styles.simBox}>
                        <div className={styles.simRow}>
                            <span><strong>Efficiency Score:</strong> {data?.assetLocation.efficiencyScore ?? 100} / 100</span>
                            <span className={styles.warning}>
                                Est. Annual Leak: <strong>{format(data?.assetLocation.totalAnnualLeakDisplay ?? 0)}/yr</strong>
                            </span>
                        </div>
                        <div className={styles.scoreBarTrack}>
                            <div
                                className={styles.scoreBarFill}
                                style={{ width: `${data?.assetLocation.efficiencyScore ?? 100}%` }}
                            />
                        </div>
                    </div>

                    <details className={styles.detailsGuide}>
                        <summary>Plain-English Guide: Why Account Placement Matters (CA / US / IN)</summary>
                        <ul>
                            <li><strong>Canada RRSP Treaty XXI:</strong> US-listed ETFs (like VTI/VOO/SCHD) pay 0% US dividend withholding tax inside RRSP/LIRA, whereas Canadian wrappers holding US stocks (VFV.TO) lose 15% Level-1 FWT, and US-listed ETFs in TFSA lose 15% permanently.</li>
                            <li><strong>United States FTC:</strong> International ETFs (like VXUS) allow claiming a Foreign Tax Credit in taxable accounts, while bonds/REITs are typically better sheltered in 401(k)/IRA.</li>
                            <li><strong>India NRE vs NRO:</strong> Debt interest is taxed at marginal slab rates (and NRO carries 30% TDS), whereas NRE interest is tax-exempt for eligible NRIs.</li>
                        </ul>
                    </details>

                    {!data || data.assetLocation.items.length === 0 ? (
                        <div className={styles.emptyState}>No holdings available for asset location audit.</div>
                    ) : (
                        <div className={styles.tableWrap}>
                            <table className={styles.table}>
                                <thead>
                                    <tr>
                                        <th>Status</th>
                                        <th>Holding / Account</th>
                                        <th className={styles.numRight}>Value</th>
                                        <th className={styles.numRight}>Yield</th>
                                        <th className={styles.numRight}>Est. Leak / Yr</th>
                                        <th>Guidance</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {data.assetLocation.items.map((item, i) => (
                                        <tr key={`${item.symbol}-${item.accountLabel}-${i}`}>
                                            <td>
                                                <span
                                                    className={`${styles.badge} ${
                                                        item.status === 'OPTIMAL'
                                                            ? styles.badgeOptimal
                                                            : item.status === 'LEAK'
                                                              ? styles.badgeCritical
                                                              : styles.badgeWarning
                                                    }`}
                                                >
                                                    {item.status}
                                                </span>
                                            </td>
                                            <td>
                                                <strong>{item.symbol}</strong>
                                                <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                                                    {item.accountLabel} ({item.accountType})
                                                </div>
                                            </td>
                                            <td className={styles.numRight}>{format(item.valueDisplay)}</td>
                                            <td className={styles.numRight}>{item.dividendYieldPct.toFixed(2)}%</td>
                                            <td className={`${styles.numRight} ${item.estimatedAnnualLeakDisplay > 0 ? styles.warning : ''}`}>
                                                {item.estimatedAnnualLeakDisplay > 0 ? format(item.estimatedAnnualLeakDisplay) : '—'}
                                            </td>
                                            <td style={{ fontSize: '0.75rem', maxWidth: '380px' }}>
                                                <div>{item.summary}</div>
                                                {item.status !== 'OPTIMAL' && (
                                                    <div style={{ color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                                                        <em>{item.recommendation}</em>
                                                    </div>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </section>
            )}
        </div>
    );
}
