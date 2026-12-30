'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import styles from './BenchmarkSettings.module.css';
import { MdAdd, MdDeleteOutline, MdShowChart } from 'react-icons/md';
import { useLiveSync } from '@/hooks/useLiveSync';
import { emitLiveSyncEvent } from '@/lib/live-sync';
import SymbolSearchInput from '@/components/SymbolSearchInput';

interface BenchmarkComponent {
    symbol: string;
    weight: number;
}

interface Benchmark {
    id: string;
    symbol: string;
    name: string;
    components?: BenchmarkComponent[] | null;
    isSystem: boolean;
}

export default function BenchmarkSettings() {
    const [benchmarks, setBenchmarks] = useState<Benchmark[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [mode, setMode] = useState<'SINGLE' | 'BLEND'>('SINGLE');
    const [newSymbol, setNewSymbol] = useState('');
    const [newName, setNewName] = useState('');
    const [blendComponents, setBlendComponents] = useState<Array<{ symbol: string; weight: string }>>([
        { symbol: '^GSPC', weight: '60' },
        { symbol: 'AGG', weight: '40' },
    ]);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const suppressSelfSyncRef = useRef(false);

    const loadBenchmarks = useCallback(async (signal?: AbortSignal) => {
        try {
            const res = await fetch('/api/benchmarks', { signal, cache: 'no-store' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            if (Array.isArray(data)) setBenchmarks(data);
        } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') return;
            console.error('Failed to load benchmarks', error);
            setErrorMessage('Failed to load benchmarks.');
        } finally {
            setIsLoading(false);
        }
    }, []);

    useLiveSync({
        events: ['PORTFOLIO_UPDATED'],
        onSync: () => {
            if (suppressSelfSyncRef.current) return;
            void loadBenchmarks();
        },
    });

    useEffect(() => {
        const controller = new AbortController();
        void loadBenchmarks(controller.signal);
        return () => controller.abort();
    }, [loadBenchmarks]);

    const notifyBenchmarksUpdated = (reason: string) => {
        try {
            suppressSelfSyncRef.current = true;
            emitLiveSyncEvent('PORTFOLIO_UPDATED', { reason });
        } finally {
            suppressSelfSyncRef.current = false;
        }
    };

    const blendWeightSum = blendComponents.reduce((s, c) => {
        const n = Number(c.weight);
        return s + (Number.isFinite(n) ? n : 0);
    }, 0);

    const handleAdd = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!newName.trim()) return;
        if (mode === 'SINGLE' && !newSymbol.trim()) return;
        if (mode === 'BLEND' && Math.abs(blendWeightSum - 100) > 0.05) {
            setErrorMessage(`Component weights must sum to 100% (currently ${blendWeightSum.toFixed(1)}%).`);
            return;
        }

        setIsSubmitting(true);
        setErrorMessage(null);
        try {
            const payload =
                mode === 'BLEND'
                    ? {
                          name: newName.trim(),
                          components: blendComponents.map((c) => ({
                              symbol: c.symbol.trim().toUpperCase(),
                              weight: Number(c.weight),
                          })),
                      }
                    : { symbol: newSymbol.trim(), name: newName.trim() };

            const res = await fetch('/api/benchmarks', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });

            if (res.ok) {
                setNewSymbol('');
                setNewName('');
                await loadBenchmarks();
                notifyBenchmarksUpdated('benchmark-added');
            } else {
                const body = await res.json().catch(() => ({}));
                setErrorMessage(body.error || 'Failed to add benchmark.');
            }
        } catch (error) {
            console.error('Failed to add benchmark', error);
            setErrorMessage('Network error while adding benchmark.');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleDelete = async (id: string) => {
        if (!confirm('Remove this benchmark from comparison charts?')) return;
        setErrorMessage(null);

        try {
            const res = await fetch(`/api/benchmarks/${id}`, {
                method: 'DELETE'
            });

            if (res.ok) {
                await loadBenchmarks();
                notifyBenchmarksUpdated('benchmark-deleted');
            } else {
                setErrorMessage('Failed to delete benchmark.');
            }
        } catch (error) {
            console.error('Failed to delete benchmark', error);
            setErrorMessage('Network error while deleting benchmark.');
        }
    };

    return (
        <section className={styles.card} aria-label="Benchmark configuration">
            <div className={styles.cardHeader}>
                <div className={styles.cardTitleGroup}>
                    <h2 className={styles.cardTitle}>
                        <MdShowChart size={20} aria-hidden="true" />
                        Benchmark Configuration
                    </h2>
                    <p className={styles.cardSubheading}>
                        Track market indices or reference ETFs across Evolution and Comparison charts.
                    </p>
                </div>
                <span className={styles.countPill}>{benchmarks.length} Active</span>
            </div>

            {errorMessage && (
                <div role="alert" className={styles.errorBanner}>
                    {errorMessage}
                </div>
            )}

            <div style={{ display: 'inline-flex', gap: '0.35rem', padding: '0.25rem', borderRadius: '0.6rem', border: '1px solid var(--card-border)', background: 'var(--background)', width: 'fit-content' }} role="group" aria-label="Benchmark type">
                <button
                    type="button"
                    onClick={() => setMode('SINGLE')}
                    style={{
                        padding: '0.35rem 0.75rem',
                        borderRadius: '0.45rem',
                        border: 'none',
                        font: 'inherit',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: mode === 'SINGLE' ? 'var(--primary)' : 'transparent',
                        color: mode === 'SINGLE' ? 'var(--on-primary, #ffffff)' : 'var(--text-secondary)',
                    }}
                >
                    Single Index / ETF
                </button>
                <button
                    type="button"
                    onClick={() => setMode('BLEND')}
                    style={{
                        padding: '0.35rem 0.75rem',
                        borderRadius: '0.45rem',
                        border: 'none',
                        font: 'inherit',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: mode === 'BLEND' ? 'var(--primary)' : 'transparent',
                        color: mode === 'BLEND' ? 'var(--on-primary, #ffffff)' : 'var(--text-secondary)',
                    }}
                >
                    Custom Blended Benchmark
                </button>
            </div>

            <form
                onSubmit={handleAdd}
                className={styles.form}
                style={mode === 'BLEND' ? { flexDirection: 'column', alignItems: 'stretch' } : undefined}
            >
                {mode === 'SINGLE' ? (
                    <>
                        <div className={styles.formGroup}>
                            <label className={styles.label} htmlFor="benchmark-symbol">Symbol (Yahoo Finance)</label>
                            <SymbolSearchInput
                                value={newSymbol}
                                onChange={setNewSymbol}
                                onSelect={(sym, name) => {
                                    setNewSymbol(sym);
                                    setNewName(name);
                                }}
                                placeholder="e.g. ^GSPC, XEQT.TO"
                                required
                            />
                        </div>
                        <div className={styles.formGroup}>
                            <label className={styles.label} htmlFor="benchmark-name">Display Name</label>
                            <input
                                id="benchmark-name"
                                type="text"
                                value={newName}
                                onChange={(e) => setNewName(e.target.value)}
                                placeholder="e.g. S&P 500"
                                className={styles.input}
                                required
                            />
                        </div>
                        <button type="submit" disabled={isSubmitting} className={styles.submitBtn}>
                            <MdAdd size={18} aria-hidden="true" />
                            {isSubmitting ? 'Adding...' : 'Add Benchmark'}
                        </button>
                    </>
                ) : (
                    <>
                        <div className={styles.formGroup}>
                            <label className={styles.label} htmlFor="blend-name">Blend Display Name</label>
                            <input
                                id="blend-name"
                                type="text"
                                value={newName}
                                onChange={(e) => setNewName(e.target.value)}
                                placeholder="e.g. Global Growth 70/20/10"
                                className={styles.input}
                                required
                            />
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            {blendComponents.map((comp, idx) => (
                                <div key={idx} style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                                    <input
                                        type="text"
                                        required
                                        value={comp.symbol}
                                        onChange={(e) => {
                                            const next = [...blendComponents];
                                            next[idx] = { ...comp, symbol: e.target.value.toUpperCase() };
                                            setBlendComponents(next);
                                        }}
                                        placeholder="Symbol (e.g. ^GSPC)"
                                        aria-label={`Blend component ${idx + 1} symbol`}
                                        className={styles.input}
                                        style={{ flex: '2 1 160px' }}
                                    />
                                    <input
                                        type="number"
                                        required
                                        min={0.01}
                                        max={100}
                                        step="0.01"
                                        value={comp.weight}
                                        onChange={(e) => {
                                            const next = [...blendComponents];
                                            next[idx] = { ...comp, weight: e.target.value };
                                            setBlendComponents(next);
                                        }}
                                        aria-label={`Blend component ${idx + 1} weight percent`}
                                        className={styles.input}
                                        style={{ width: '96px', textAlign: 'right' }}
                                    />
                                    <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>%</span>
                                    {blendComponents.length > 2 && (
                                        <button
                                            type="button"
                                            className={styles.deleteBtn}
                                            onClick={() => setBlendComponents(blendComponents.filter((_, i) => i !== idx))}
                                            aria-label="Remove component"
                                        >
                                            <MdDeleteOutline size={18} aria-hidden="true" />
                                        </button>
                                    )}
                                </div>
                            ))}
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                                <button
                                    type="button"
                                    onClick={() => setBlendComponents([...blendComponents, { symbol: '', weight: '0' }])}
                                    disabled={blendComponents.length >= 8}
                                    style={{ font: 'inherit', fontSize: '0.78rem', fontWeight: 600, background: 'transparent', border: '1px solid var(--card-border)', color: 'var(--text-primary)', padding: '0.35rem 0.7rem', borderRadius: '0.5rem', cursor: 'pointer' }}
                                >
                                    + Add Component
                                </button>
                                <span style={{ fontSize: '0.8rem', fontWeight: 600, color: Math.abs(blendWeightSum - 100) <= 0.05 ? 'var(--success)' : 'var(--danger)' }}>
                                    Total: {blendWeightSum.toFixed(1)}% {Math.abs(blendWeightSum - 100) <= 0.05 ? '✓' : '(must equal 100%)'}
                                </span>
                            </div>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button type="submit" disabled={isSubmitting || Math.abs(blendWeightSum - 100) > 0.05} className={styles.submitBtn}>
                                <MdAdd size={18} aria-hidden="true" />
                                {isSubmitting ? 'Saving...' : 'Save Blend'}
                            </button>
                        </div>
                    </>
                )}
            </form>

            <div className={styles.list}>
                <h3 className={styles.listTitle}>Active Benchmarks</h3>
                {isLoading ? (
                    <p className={styles.emptyText}>Loading benchmarks...</p>
                ) : benchmarks.length === 0 ? (
                    <p className={styles.emptyText}>No benchmarks configured yet.</p>
                ) : (
                    <div className={styles.grid}>
                        {benchmarks.map((b) => {
                            const isBlend = Array.isArray(b.components) && b.components.length > 0;
                            return (
                                <div key={b.id} className={styles.item}>
                                    <div className={styles.itemInfo}>
                                        <span className={styles.itemName}>{b.name}</span>
                                        <span className={styles.itemSymbol}>
                                            {isBlend
                                                ? b.components!.map((c) => `${c.weight}% ${c.symbol}`).join(' · ')
                                                : b.symbol}
                                        </span>
                                    </div>
                                    {b.isSystem ? (
                                        <span className={styles.badge}>System</span>
                                    ) : (
                                        <button
                                            type="button"
                                            onClick={() => handleDelete(b.id)}
                                            className={styles.deleteBtn}
                                            title="Remove Benchmark"
                                            aria-label={`Remove ${b.name}`}
                                        >
                                            <MdDeleteOutline size={20} aria-hidden="true" />
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </section>
    );
}
