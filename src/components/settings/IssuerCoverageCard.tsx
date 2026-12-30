'use client';

import { useEffect, useState } from 'react';
import styles from '@/app/(dashboard)/settings/page.module.css';
import { MdLayers } from 'react-icons/md';

interface IssuerAdapterRow {
    id: string;
    label: string;
    region: 'CA' | 'US' | 'IN' | 'GLOBAL';
    examples: string;
    isWave2: boolean;
    matchedFundCount: number;
}

interface IssuerCoverageResponse {
    totalAdapters: number;
    heldFundCount: number;
    coveredFundCount: number;
    coveragePct: number;
    adapters: IssuerAdapterRow[];
    uncoveredFunds: Array<{ symbol: string; name: string; type: string }>;
}

export default function IssuerCoverageCard() {
    const [coverage, setCoverage] = useState<IssuerCoverageResponse | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            try {
                const res = await fetch('/api/settings/issuer-coverage', {
                    signal: controller.signal,
                    cache: 'no-store',
                });
                if (!res.ok) {
                    if (!controller.signal.aborted) {
                        setLoadError('Unable to load issuer coverage.');
                    }
                    return;
                }
                const data = (await res.json()) as IssuerCoverageResponse;
                if (!controller.signal.aborted) {
                    setCoverage(data);
                    setLoadError(null);
                }
            } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                if (!controller.signal.aborted) {
                    setLoadError('Network error while checking issuer coverage.');
                }
            }
        };
        void run();
        return () => controller.abort();
    }, []);

    return (
        <section className={styles.card} aria-label="Direct-issuer look-through coverage">
            <div className={styles.cardHeader}>
                <div className={styles.cardTitleGroup}>
                    <h2 className={styles.cardTitle}>
                        <MdLayers size={20} aria-hidden="true" />
                        Direct-Issuer Look-Through Coverage
                    </h2>
                    <p className={styles.cardSubheading}>
                        {coverage
                            ? `${coverage.totalAdapters} official North American & Indian fund adapters power ETF X-Ray, Overlap & Brinson Attribution.`
                            : 'Official issuer adapters power ETF X-Ray, Overlap Matrix, and Brinson Return Attribution.'}
                    </p>
                </div>
                {coverage && (
                    <span
                        className={`${styles.statusPill} ${
                            coverage.coveragePct >= 80
                                ? styles.statusPositive
                                : coverage.coveragePct >= 50
                                  ? styles.statusWarning
                                  : styles.statusNeutral
                        }`}
                    >
                        {coverage.heldFundCount > 0
                            ? `${coverage.coveredFundCount} / ${coverage.heldFundCount} Held Funds Covered (${coverage.coveragePct}%)`
                            : `${coverage.totalAdapters} Adapters Ready`}
                    </span>
                )}
            </div>

            {loadError && (
                <div role="status" className={styles.errorBanner}>
                    <span>{loadError}</span>
                </div>
            )}

            {coverage && (
                <>
                    <div className={styles.issuerBadgeGrid}>
                        {coverage.adapters.map((adapter) => (
                            <span
                                key={adapter.id}
                                className={`${styles.statusPill} ${
                                    adapter.matchedFundCount > 0
                                        ? styles.statusPositive
                                        : adapter.isWave2
                                          ? styles.statusWarning
                                          : styles.statusNeutral
                                }`}
                                title={`${adapter.region} · Examples: ${adapter.examples}${
                                    adapter.matchedFundCount > 0
                                        ? ` · Matches ${adapter.matchedFundCount} held fund(s)`
                                        : ''
                                }`}
                            >
                                {adapter.isWave2 ? `+ ${adapter.label}` : adapter.label}
                                {adapter.matchedFundCount > 0 ? ` (${adapter.matchedFundCount})` : ''}
                            </span>
                        ))}
                    </div>

                    {coverage.uncoveredFunds.length > 0 && (
                        <details style={{ marginTop: '0.75rem', fontSize: '0.8125rem', color: 'var(--text-secondary)' }}>
                            <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
                                {coverage.uncoveredFunds.length} held fund(s) without direct issuer or cached look-through data
                            </summary>
                            <div
                                style={{
                                    marginTop: '0.5rem',
                                    padding: '0.65rem 0.85rem',
                                    borderRadius: '0.5rem',
                                    border: '1px solid var(--card-border)',
                                    background: 'var(--hover-bg)',
                                    display: 'flex',
                                    flexWrap: 'wrap',
                                    gap: '0.45rem',
                                }}
                            >
                                {coverage.uncoveredFunds.map((f) => (
                                    <span key={f.symbol} className={`${styles.statusPill} ${styles.statusNeutral}`} title={f.name}>
                                        {f.symbol}
                                    </span>
                                ))}
                            </div>
                        </details>
                    )}
                </>
            )}
        </section>
    );
}
