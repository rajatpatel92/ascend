'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import styles from '../../page.module.css';
import { MdAdd, MdHelpOutline, MdRestore, MdSwapHoriz } from 'react-icons/md';

interface TaxProxyPairItem {
    id: string;
    ownerId: string | null;
    sourceSymbol: string;
    proxySymbol: string;
    jurisdiction: 'CA' | 'US' | 'IN';
    reason: string | null;
    isSystem: boolean;
    owner?: { id: string; name: string } | null;
}

interface OwnerOption {
    id: string;
    name: string;
    taxJurisdiction: string;
}

interface Props {
    onSuccess: (msg: string) => void;
    onError: (msg: string | null) => void;
}

const JUR_FILTERS = ['ALL', 'CA', 'US', 'IN'] as const;

export default function TaxProxyPairsCard({ onSuccess, onError }: Props) {
    const [pairs, setPairs] = useState<TaxProxyPairItem[]>([]);
    const [owners, setOwners] = useState<OwnerOption[]>([]);
    const [selectedOwnerId, setSelectedOwnerId] = useState('');
    const [jurFilter, setJurFilter] = useState<(typeof JUR_FILTERS)[number]>('ALL');
    const [sourceSymbol, setSourceSymbol] = useState('');
    const [proxySymbol, setProxySymbol] = useState('');
    const [jurisdiction, setJurisdiction] = useState<'CA' | 'US' | 'IN'>('CA');
    const [reason, setReason] = useState('');
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editDraft, setEditDraft] = useState<{
        sourceSymbol: string;
        proxySymbol: string;
        jurisdiction: 'CA' | 'US' | 'IN';
        reason: string;
    }>({ sourceSymbol: '', proxySymbol: '', jurisdiction: 'CA', reason: '' });
    const [isBusy, setIsBusy] = useState(false);

    const loadPairs = useCallback(async (signal?: AbortSignal) => {
        try {
            const [pairsRes, ownersRes] = await Promise.all([
                fetch('/api/settings/tax-proxies', { signal, cache: 'no-store' }),
                fetch('/api/owners', { signal, cache: 'no-store' }).catch(() => null),
            ]);
            if (pairsRes.ok) {
                const data = await pairsRes.json();
                if (Array.isArray(data)) setPairs(data);
            }
            if (ownersRes && ownersRes.ok) {
                const data = await ownersRes.json();
                if (Array.isArray(data)) setOwners(data);
            }
        } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') return;
        }
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            await loadPairs(controller.signal);
        };
        void run();
        return () => controller.abort();
    }, [loadPairs]);

    const filtered = useMemo(() => {
        if (jurFilter === 'ALL') return pairs;
        return pairs.filter((p) => p.jurisdiction === jurFilter);
    }, [pairs, jurFilter]);

    const handleAdd = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!sourceSymbol.trim() || !proxySymbol.trim() || isBusy) return;
        setIsBusy(true);
        onError(null);
        try {
            const res = await fetch('/api/settings/tax-proxies', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    sourceSymbol: sourceSymbol.trim().toUpperCase(),
                    proxySymbol: proxySymbol.trim().toUpperCase(),
                    jurisdiction,
                    reason: reason.trim() || null,
                    ownerId: selectedOwnerId || null,
                }),
            });
            const body = await res.json().catch(() => ({}));
            if (res.ok) {
                onSuccess(`Added proxy pair ${body.sourceSymbol} → ${body.proxySymbol}.`);
                setSourceSymbol('');
                setProxySymbol('');
                setReason('');
                await loadPairs();
            } else {
                onError(body.error || 'Failed to add proxy pair.');
            }
        } catch {
            onError('Network error while adding proxy pair.');
        } finally {
            setIsBusy(false);
        }
    };

    const handleUpdate = async () => {
        if (!editingId || isBusy) return;
        setIsBusy(true);
        onError(null);
        try {
            const res = await fetch(`/api/settings/tax-proxies/${editingId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(editDraft),
            });
            const body = await res.json().catch(() => ({}));
            if (res.ok) {
                setEditingId(null);
                onSuccess('Proxy pair updated.');
                await loadPairs();
            } else {
                onError(body.error || 'Failed to update proxy pair.');
            }
        } catch {
            onError('Network error while updating proxy pair.');
        } finally {
            setIsBusy(false);
        }
    };

    const handleDelete = async (id: string) => {
        if (!confirm('Remove this tax-loss harvesting proxy pair?')) return;
        onError(null);
        try {
            const res = await fetch(`/api/settings/tax-proxies/${id}`, { method: 'DELETE' });
            if (res.ok) {
                onSuccess('Proxy pair removed.');
                await loadPairs();
            } else {
                const body = await res.json().catch(() => ({}));
                onError(body.error || 'Failed to remove proxy pair.');
            }
        } catch {
            onError('Network error while removing proxy pair.');
        }
    };

    const handleRestoreDefaults = async () => {
        if (isBusy) return;
        setIsBusy(true);
        onError(null);
        try {
            const res = await fetch('/api/settings/tax-proxies', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'restoreDefaults' }),
            });
            const body = await res.json().catch(() => ({}));
            if (res.ok) {
                onSuccess(
                    body.restored > 0
                        ? `Restored ${body.restored} common proxy ETF pair(s).`
                        : 'All common proxy ETF pairs are already present.'
                );
                await loadPairs();
            } else {
                onError(body.error || 'Failed to restore default pairs.');
            }
        } catch {
            onError('Network error while restoring default pairs.');
        } finally {
            setIsBusy(false);
        }
    };

    return (
        <section className={styles.card} aria-label="Tax-loss harvesting proxy ETF pairs">
            <div className={styles.cardHeader}>
                <div className={styles.cardTitleGroup}>
                    <h2 className={styles.cardTitle}>
                        <MdSwapHoriz size={20} aria-hidden="true" />
                        Tax-Loss Harvesting Proxy ETF Pairs
                    </h2>
                    <p className={styles.cardSubheading}>
                        Pre-configured pairs of similar ETFs tracking different indices so Tax Alpha and the Rebalancer can keep you invested during 30-day superficial-loss or wash-sale windows.
                    </p>
                </div>
                <div className={styles.itemActions}>
                    <span className={`${styles.statusPill} ${styles.statusNeutral}`}>
                        {pairs.length} Pairs
                    </span>
                    <button
                        type="button"
                        className={styles.cancelButton}
                        onClick={() => void handleRestoreDefaults()}
                        disabled={isBusy}
                    >
                        <MdRestore size={15} aria-hidden="true" style={{ marginRight: '0.3rem', verticalAlign: 'text-bottom' }} />
                        Restore Common Pairs
                    </button>
                </div>
            </div>

            <form onSubmit={handleAdd} className={styles.formColumnWrap}>
                <div className={styles.accountFormGrid}>
                    <div className={styles.field}>
                        <label htmlFor="proxy-source" className={styles.label}>Sell Symbol (Source)</label>
                        <input
                            id="proxy-source"
                            type="text"
                            required
                            value={sourceSymbol}
                            onChange={(e) => setSourceSymbol(e.target.value.toUpperCase())}
                            placeholder="e.g. VUN.TO"
                            className={styles.input}
                        />
                    </div>
                    <div className={styles.field}>
                        <label htmlFor="proxy-target" className={styles.label}>Replacement Proxy</label>
                        <input
                            id="proxy-target"
                            type="text"
                            required
                            value={proxySymbol}
                            onChange={(e) => setProxySymbol(e.target.value.toUpperCase())}
                            placeholder="e.g. XUU.TO"
                            className={styles.input}
                        />
                    </div>
                    <div className={styles.field}>
                        <label htmlFor="proxy-jur" className={styles.label}>Jurisdiction</label>
                        <select
                            id="proxy-jur"
                            value={jurisdiction}
                            onChange={(e) => setJurisdiction(e.target.value as 'CA' | 'US' | 'IN')}
                            className={styles.select}
                        >
                            <option value="CA">CA (Canada)</option>
                            <option value="US">US (United States)</option>
                            <option value="IN">IN (India)</option>
                        </select>
                    </div>
                    <div className={styles.field}>
                        <label htmlFor="proxy-reason" className={styles.label}>Index / Rationale (Optional)</label>
                        <input
                            id="proxy-reason"
                            type="text"
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder="e.g. CRSP → S&P Total Market"
                            className={styles.input}
                        />
                    </div>
                    {owners.length > 0 && (
                        <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
                            <label htmlFor="proxy-scope" className={styles.label}>Scope (Owner)</label>
                            <select
                                id="proxy-scope"
                                value={selectedOwnerId}
                                onChange={(e) => setSelectedOwnerId(e.target.value)}
                                className={styles.select}
                                style={{ maxWidth: '320px' }}
                            >
                                <option value="">Household Default (All Owners)</option>
                                {owners.map((o) => (
                                    <option key={o.id} value={o.id}>
                                        {o.name} ({o.taxJurisdiction})
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}
                </div>
                <div className={styles.accountFormFooter}>
                    <button type="submit" className={styles.button} disabled={isBusy}>
                        <MdAdd size={18} aria-hidden="true" />
                        Add Proxy Pair
                    </button>
                </div>
            </form>

            <details className={styles.costBasisGuide}>
                <summary className={styles.costBasisGuideSummary}>
                    <MdHelpOutline size={15} aria-hidden="true" />
                    <span>Why use different-index proxy ETF pairs during tax-loss harvesting?</span>
                </summary>
                <p className={styles.costBasisGuideList}>
                    Selling an ETF at a loss and buying back the exact same ticker (or an identical-index clone) within 30 days triggers CRA Superficial Loss (Canada) or IRS Wash-Sale (US) rules that disallow the loss. Swapping into a proxy ETF that tracks a <strong>different underlying index</strong> helps keep your money invested while waiting out the 30-day clock. Informational only — confirm with your tax advisor for edge cases.
                </p>
            </details>

            <div className={styles.filterPillGroup} role="group" aria-label="Filter proxy pairs by jurisdiction">
                {JUR_FILTERS.map((j) => (
                    <button
                        key={j}
                        type="button"
                        className={styles.filterPillBtn}
                        aria-pressed={jurFilter === j}
                        onClick={() => setJurFilter(j)}
                    >
                        {j === 'ALL' ? `All (${pairs.length})` : `${j} (${pairs.filter((p) => p.jurisdiction === j).length})`}
                    </button>
                ))}
            </div>

            {filtered.length === 0 ? (
                <div className={styles.emptyState}>No proxy ETF pairs configured for this filter.</div>
            ) : (
                <ul className={styles.list}>
                    {filtered.map((pair) => (
                        <li key={pair.id} className={styles.item}>
                            {editingId === pair.id ? (
                                <div className={styles.editForm}>
                                    <input
                                        value={editDraft.sourceSymbol}
                                        onChange={(e) => setEditDraft({ ...editDraft, sourceSymbol: e.target.value.toUpperCase() })}
                                        aria-label="Edit source symbol"
                                        className={styles.input}
                                        style={{ flex: '1 1 110px' }}
                                    />
                                    <input
                                        value={editDraft.proxySymbol}
                                        onChange={(e) => setEditDraft({ ...editDraft, proxySymbol: e.target.value.toUpperCase() })}
                                        aria-label="Edit proxy symbol"
                                        className={styles.input}
                                        style={{ flex: '1 1 110px' }}
                                    />
                                    <select
                                        value={editDraft.jurisdiction}
                                        onChange={(e) => setEditDraft({ ...editDraft, jurisdiction: e.target.value as 'CA' | 'US' | 'IN' })}
                                        aria-label="Edit jurisdiction"
                                        className={styles.select}
                                        style={{ flex: '0 1 100px' }}
                                    >
                                        <option value="CA">CA</option>
                                        <option value="US">US</option>
                                        <option value="IN">IN</option>
                                    </select>
                                    <input
                                        value={editDraft.reason}
                                        onChange={(e) => setEditDraft({ ...editDraft, reason: e.target.value })}
                                        aria-label="Edit rationale"
                                        placeholder="Rationale"
                                        className={styles.input}
                                        style={{ flex: '2 1 180px' }}
                                    />
                                    <div className={styles.editActions}>
                                        <button type="button" onClick={() => void handleUpdate()} className={styles.saveButton} disabled={isBusy}>Save</button>
                                        <button type="button" onClick={() => setEditingId(null)} className={styles.cancelButton}>Cancel</button>
                                    </div>
                                </div>
                            ) : (
                                <>
                                    <div className={styles.accountInfo}>
                                        <span className={styles.accountName} style={{ flexWrap: 'wrap' }}>
                                            <span>{pair.sourceSymbol} &rarr; {pair.proxySymbol}</span>
                                            <span className={`${styles.statusPill} ${styles.statusInfo}`}>
                                                {pair.jurisdiction}
                                            </span>
                                            {pair.isSystem && (
                                                <span className={`${styles.statusPill} ${styles.statusNeutral}`}>
                                                    Common
                                                </span>
                                            )}
                                            {pair.owner?.name && (
                                                <span className={`${styles.statusPill} ${styles.statusPositive}`}>
                                                    {pair.owner.name}
                                                </span>
                                            )}
                                        </span>
                                        {pair.reason && (
                                            <span className={styles.accountMeta}>{pair.reason}</span>
                                        )}
                                    </div>
                                    <div className={styles.itemActions}>
                                        <button
                                            type="button"
                                            className={styles.editButton}
                                            onClick={() => {
                                                setEditingId(pair.id);
                                                setEditDraft({
                                                    sourceSymbol: pair.sourceSymbol,
                                                    proxySymbol: pair.proxySymbol,
                                                    jurisdiction: pair.jurisdiction,
                                                    reason: pair.reason || '',
                                                });
                                            }}
                                        >
                                            Edit
                                        </button>
                                        <button
                                            type="button"
                                            className={styles.deleteButton}
                                            onClick={() => void handleDelete(pair.id)}
                                        >
                                            Delete
                                        </button>
                                    </div>
                                </>
                            )}
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
