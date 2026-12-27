'use client';

import { useCallback, useEffect, useState } from 'react';
import styles from '../../page.module.css';
import { MdAdd, MdSync } from 'react-icons/md';

interface AccountOption {
    id: string;
    name: string;
    displayName?: string | null;
    type: string;
    currency: string;
}

interface IbkrFlexConfigItem {
    id: string;
    name: string;
    accountId: string | null;
    queryId: string;
    tokenLastFour: string;
    autoSyncEnabled: boolean;
    lastSyncAt?: string | null;
    lastSyncStatus?: string | null;
    lastSyncError?: string | null;
    account?: AccountOption | null;
}

interface Props {
    accounts: AccountOption[];
    onSynced?: () => void;
}

export default function IbkrFlexCard({ accounts, onSynced }: Props) {
    const [configs, setConfigs] = useState<IbkrFlexConfigItem[]>([]);
    const [disabledReason, setDisabledReason] = useState<string | null>(null);
    const [name, setName] = useState('');
    const [queryId, setQueryId] = useState('');
    const [token, setToken] = useState('');
    const [accountId, setAccountId] = useState('');
    const [autoSyncEnabled, setAutoSyncEnabled] = useState(false);
    const [syncingId, setSyncingId] = useState<string | null>(null);
    const [banner, setBanner] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

    const loadConfigs = useCallback(async (signal?: AbortSignal) => {
        try {
            const res = await fetch('/api/integrations/ibkr-flex', { signal, cache: 'no-store' });
            if (res.status === 403) {
                const err = await res.json().catch(() => ({}));
                setDisabledReason(err.error || 'IBKR Flex integration is disabled in demo mode.');
                return;
            }
            if (res.ok) {
                const data = await res.json();
                if (Array.isArray(data)) setConfigs(data);
            }
        } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') return;
        }
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            await loadConfigs(controller.signal);
        };
        void run();
        return () => controller.abort();
    }, [loadConfigs]);

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        setBanner(null);
        try {
            const res = await fetch('/api/integrations/ibkr-flex', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: name.trim(),
                    queryId: queryId.trim(),
                    token: token.trim(),
                    accountId: accountId || null,
                    autoSyncEnabled,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setBanner({ kind: 'error', text: data.error || 'Failed to save IBKR Flex config.' });
                return;
            }
            setName('');
            setQueryId('');
            setToken('');
            setAutoSyncEnabled(false);
            setBanner({ kind: 'success', text: `Saved IBKR Flex configuration "${data.name}". Token encrypted with AES-256-GCM.` });
            await loadConfigs();
        } catch {
            setBanner({ kind: 'error', text: 'Network error while saving IBKR Flex config.' });
        }
    };

    const handleSync = async (id: string) => {
        setSyncingId(id);
        setBanner(null);
        try {
            const res = await fetch(`/api/integrations/ibkr-flex/${id}/sync`, { method: 'POST' });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setBanner({ kind: 'error', text: data.error || 'IBKR Flex sync failed.' });
            } else {
                setBanner({
                    kind: 'success',
                    text: `Synced ${data.insertedCount} new activit${data.insertedCount === 1 ? 'y' : 'ies'} (${data.skippedDuplicates} duplicates skipped).`,
                });
                onSynced?.();
            }
            await loadConfigs();
        } catch {
            setBanner({ kind: 'error', text: 'Network error during IBKR Flex sync.' });
        } finally {
            setSyncingId(null);
        }
    };

    const handleDelete = async (id: string) => {
        if (!confirm('Remove this IBKR Flex configuration?')) return;
        setBanner(null);
        try {
            const res = await fetch(`/api/integrations/ibkr-flex/${id}/sync`, { method: 'DELETE' });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                setBanner({ kind: 'error', text: err.error || 'Failed to delete configuration.' });
                return;
            }
            setBanner({ kind: 'success', text: 'IBKR Flex configuration removed.' });
            await loadConfigs();
        } catch {
            setBanner({ kind: 'error', text: 'Network error while deleting configuration.' });
        }
    };

    return (
        <section className={styles.card} aria-label="IBKR Flex Web Service Auto-Sync">
            <div className={styles.cardHeader}>
                <div className={styles.cardTitleGroup}>
                    <h2 className={styles.cardTitle}>
                        <MdSync size={20} aria-hidden="true" />
                        IBKR Flex Auto-Sync (Free Direct)
                    </h2>
                    <p className={styles.cardSubheading}>
                        Connect directly to Interactive Brokers’ free Flex Web Service with AES-256-GCM encrypted tokens and zero third-party aggregators.
                    </p>
                </div>
                <span className={`${styles.statusPill} ${styles.statusNeutral}`}>
                    {configs.length} Connected
                </span>
            </div>

            {banner && (
                <div role={banner.kind === 'error' ? 'alert' : 'status'} className={banner.kind === 'error' ? styles.errorBanner : styles.successBanner}>
                    <span>{banner.text}</span>
                </div>
            )}

            {disabledReason ? (
                <div className={styles.emptyState}>{disabledReason}</div>
            ) : (
                <>
                    <form onSubmit={handleSave} className={styles.formColumnWrap}>
                        <div className={styles.accountFormGrid}>
                            <div className={styles.field}>
                                <label htmlFor="ibkr-name" className={styles.label}>Label</label>
                                <input
                                    id="ibkr-name"
                                    type="text"
                                    required
                                    value={name}
                                    onChange={(e) => setName(e.target.value)}
                                    placeholder="e.g. IBKR Margin CA"
                                    className={styles.input}
                                />
                            </div>
                            <div className={styles.field}>
                                <label htmlFor="ibkr-query-id" className={styles.label}>Flex Query ID</label>
                                <input
                                    id="ibkr-query-id"
                                    type="text"
                                    required
                                    value={queryId}
                                    onChange={(e) => setQueryId(e.target.value)}
                                    placeholder="e.g. 987654"
                                    className={styles.input}
                                />
                            </div>
                            <div className={styles.field}>
                                <label htmlFor="ibkr-token" className={styles.label}>Flex Token</label>
                                <input
                                    id="ibkr-token"
                                    type="password"
                                    required
                                    autoComplete="off"
                                    value={token}
                                    onChange={(e) => setToken(e.target.value)}
                                    placeholder="Stored encrypted at rest"
                                    className={styles.input}
                                />
                            </div>
                            <div className={styles.field}>
                                <label htmlFor="ibkr-account" className={styles.label}>Target Account</label>
                                <select
                                    id="ibkr-account"
                                    value={accountId}
                                    onChange={(e) => setAccountId(e.target.value)}
                                    className={styles.select}
                                >
                                    <option value="">Select Account</option>
                                    {accounts.map((acc) => (
                                        <option key={acc.id} value={acc.id}>
                                            {acc.displayName || acc.name} ({acc.type} · {acc.currency})
                                        </option>
                                    ))}
                                </select>
                            </div>
                        </div>
                        <div className={styles.accountFormFooter} style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
                            <label className={styles.checkboxWrap}>
                                <input
                                    type="checkbox"
                                    checked={autoSyncEnabled}
                                    onChange={(e) => setAutoSyncEnabled(e.target.checked)}
                                />
                                <span>Daily 05:00</span>
                            </label>
                            <button type="submit" className={styles.button}>
                                <MdAdd size={18} aria-hidden="true" />
                                Save
                            </button>
                        </div>
                    </form>

                    {configs.length > 0 && (
                        <ul className={styles.list}>
                            {configs.map((cfg) => (
                                <li key={cfg.id} className={styles.item}>
                                    <div className={styles.accountInfo}>
                                        <span className={styles.accountName} style={{ flexWrap: 'wrap' }}>
                                            <span>{cfg.name}</span>
                                            <span className={`${styles.statusPill} ${styles.statusNeutral}`}>
                                                Query #{cfg.queryId}
                                            </span>
                                            <span className={`${styles.statusPill} ${styles.statusInfo}`}>
                                                ••••{cfg.tokenLastFour}
                                            </span>
                                            {cfg.autoSyncEnabled && (
                                                <span className={`${styles.statusPill} ${styles.statusPositive}`}>
                                                    Daily Sync
                                                </span>
                                            )}
                                        </span>
                                        <span className={styles.accountMeta}>
                                            {cfg.account ? `${cfg.account.displayName || cfg.account.name} (${cfg.account.type})` : 'Unassigned'}
                                            {cfg.lastSyncAt ? ` • Last sync: ${new Date(cfg.lastSyncAt).toLocaleString()} (${cfg.lastSyncStatus || 'UNKNOWN'})` : ' • Never synced'}
                                            {cfg.lastSyncError ? ` • ${cfg.lastSyncError}` : ''}
                                        </span>
                                    </div>
                                    <div className={styles.itemActions}>
                                        <button
                                            type="button"
                                            className={styles.editButton}
                                            disabled={syncingId === cfg.id}
                                            onClick={() => handleSync(cfg.id)}
                                        >
                                            {syncingId === cfg.id ? 'Syncing...' : 'Sync Now'}
                                        </button>
                                        <button
                                            type="button"
                                            className={styles.deleteButton}
                                            onClick={() => handleDelete(cfg.id)}
                                        >
                                            Delete
                                        </button>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    )}
                </>
            )}
        </section>
    );
}
