'use client';

import { useCallback, useEffect, useState } from 'react';
import styles from '../../page.module.css';
import { MdAdd, MdPercent } from 'react-icons/md';

interface Props {
    onSuccess: (msg: string) => void;
    onError: (msg: string | null) => void;
}

export default function MerOverridesCard({ onSuccess, onError }: Props) {
    const [overrides, setOverrides] = useState<Record<string, number>>({});
    const [symbol, setSymbol] = useState('');
    const [merPercent, setMerPercent] = useState('');
    const [isBusy, setIsBusy] = useState(false);

    const loadOverrides = useCallback(async (signal?: AbortSignal) => {
        try {
            const res = await fetch('/api/settings/mer-overrides', { signal, cache: 'no-store' });
            if (res.ok) {
                const body = await res.json();
                if (body && body.overrides && typeof body.overrides === 'object') {
                    setOverrides(body.overrides);
                }
            }
        } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') return;
        }
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            await loadOverrides(controller.signal);
        };
        void run();
        return () => controller.abort();
    }, [loadOverrides]);

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!symbol.trim() || !merPercent.trim() || isBusy) return;
        setIsBusy(true);
        onError(null);
        try {
            const res = await fetch('/api/settings/mer-overrides', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    symbol: symbol.trim().toUpperCase(),
                    expenseRatioPercent: Number(merPercent),
                }),
            });
            const body = await res.json().catch(() => ({}));
            if (res.ok) {
                setOverrides(body.overrides || {});
                onSuccess(`Saved MER override for ${symbol.trim().toUpperCase()} (${Number(merPercent).toFixed(2)}%).`);
                setSymbol('');
                setMerPercent('');
            } else {
                onError(body.error || 'Failed to save MER override.');
            }
        } catch {
            onError('Network error while saving MER override.');
        } finally {
            setIsBusy(false);
        }
    };

    const handleRemove = async (sym: string) => {
        onError(null);
        try {
            const res = await fetch('/api/settings/mer-overrides', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ symbol: sym, remove: true }),
            });
            const body = await res.json().catch(() => ({}));
            if (res.ok) {
                setOverrides(body.overrides || {});
                onSuccess(`Removed MER override for ${sym}.`);
            } else {
                onError(body.error || 'Failed to remove MER override.');
            }
        } catch {
            onError('Network error while removing MER override.');
        }
    };

    const entries = Object.entries(overrides).sort(([a], [b]) => a.localeCompare(b));

    return (
        <section className={styles.card} aria-label="ETF and mutual fund MER overrides">
            <div className={styles.cardHeader}>
                <div className={styles.cardTitleGroup}>
                    <h2 className={styles.cardTitle}>
                        <MdPercent size={20} aria-hidden="true" />
                        Fund Expense Ratio (MER) Overrides
                    </h2>
                    <p className={styles.cardSubheading}>
                        Override auto-synced management expense ratios (e.g., for Indian direct mutual funds or Canadian wrappers missing Yahoo metadata). Used in Allocation &rarr; Overlap &amp; Fees.
                    </p>
                </div>
                <span className={`${styles.statusPill} ${styles.statusNeutral}`}>
                    {entries.length} Overrides
                </span>
            </div>

            <form onSubmit={handleSave} className={styles.form}>
                <input
                    type="text"
                    required
                    value={symbol}
                    onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                    placeholder="Symbol (e.g. XEQT.TO, 122639.AMFI)"
                    aria-label="Fund symbol for MER override"
                    className={styles.input}
                    style={{ flex: '2 1 200px' }}
                />
                <input
                    type="number"
                    required
                    min={0}
                    max={5}
                    step="0.01"
                    value={merPercent}
                    onChange={(e) => setMerPercent(e.target.value)}
                    placeholder="MER % (e.g. 0.20)"
                    aria-label="MER percentage"
                    className={styles.input}
                    style={{ flex: '1 1 130px' }}
                />
                <button type="submit" className={styles.button} disabled={isBusy}>
                    <MdAdd size={18} aria-hidden="true" />
                    Save Override
                </button>
            </form>

            {entries.length === 0 ? (
                <div className={styles.emptyState}>
                    No manual MER overrides set. Auto-synced values from Yahoo Finance / issuers are used by default.
                </div>
            ) : (
                <ul className={styles.list}>
                    {entries.map(([sym, dec]) => (
                        <li key={sym} className={styles.item}>
                            <div className={styles.accountInfo}>
                                <span className={styles.accountName}>{sym}</span>
                                <span className={styles.accountMeta}>
                                    {(dec * 100).toFixed(2)}% ({Math.round(dec * 10_000)} bps)
                                </span>
                            </div>
                            <button
                                type="button"
                                className={styles.deleteButton}
                                onClick={() => void handleRemove(sym)}
                            >
                                Remove
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
