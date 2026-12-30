'use client';

import React, { useEffect, useRef, useState } from 'react';
import { MdClose, MdFilterAltOff } from 'react-icons/md';
import { SlidingIndicator } from '@/components/MotionPrimitives';
import type { RebalanceMode } from '@/lib/rebalance-planner';
import type { RebalanceDimension } from '@/lib/rebalance-extensions';
import styles from '../page.module.css';

const TOLERANCE_PRESETS = [0, 0.5, 1, 2, 5];
const CASH_PRESETS = [500, 1000, 2500, 5000];

export interface IdleCashAccountItem {
    accountId: string;
    accountName: string;
    accountType: string;
    platformName: string;
    taxStatus: 'TAX_FREE' | 'TAX_DEFERRED' | 'TAXABLE';
    cashDisplay: number;
    nativeBalances: Record<string, number>;
}

const SCOPE_OPTIONS: ReadonlyArray<{ id: RebalanceDimension; label: string; title: string }> = [
    { id: 'TICKER', label: 'Ticker', title: 'Rebalance individual ticker weights' },
    { id: 'CATEGORY', label: 'Asset Type', title: 'Rebalance by asset class / investment type' },
    { id: 'LOOKTHROUGH_GEO', label: 'Geo (X-Ray)', title: 'Look-through geographic rebalancing' },
    { id: 'LOOKTHROUGH_SECTOR', label: 'Sector (X-Ray)', title: 'Look-through sector rebalancing' },
    { id: 'UNDERLYING_ASSET_CLASS', label: 'Asset Class', title: 'Look-through Equity / Fixed Income / Cash rebalancing' },
];

interface StrategyCommandBarProps {
    rebalanceMode: RebalanceMode;
    onChangeMode: (mode: RebalanceMode) => void;
    newCash: number;
    onChangeNewCash: (amount: number) => void;
    idleCashDisplay?: number;
    idleCashByAccount?: IdleCashAccountItem[];
    currency: string;
    dimension: RebalanceDimension;
    onChangeDimension: (dimension: RebalanceDimension) => void;
    tolerancePercent: number;
    onChangeTolerance: (band: number) => void;
    wholeShares: boolean;
    onChangeWholeShares: (whole: boolean) => void;
    excludeSymbols: string;
    onChangeExcludeSymbols: (val: string) => void;
    excludedSet: Set<string>;
    portfolioSymbols: string[];
    onToggleExcludeChip: (symbol: string) => void;
    formatCurrency: (val: number, options?: Intl.NumberFormatOptions) => string;
}

export default function StrategyCommandBar({
    rebalanceMode,
    onChangeMode,
    newCash,
    onChangeNewCash,
    idleCashDisplay = 0,
    idleCashByAccount = [],
    currency,
    dimension,
    onChangeDimension,
    tolerancePercent,
    onChangeTolerance,
    wholeShares,
    onChangeWholeShares,
    excludeSymbols,
    onChangeExcludeSymbols,
    excludedSet,
    portfolioSymbols,
    onToggleExcludeChip,
    formatCurrency
}: StrategyCommandBarProps) {
    const [isExcludeOpen, setIsExcludeOpen] = useState(false);
    const [isCashOpen, setIsCashOpen] = useState(false);
    const [cashDraft, setCashDraft] = useState<string>(String(newCash));
    const excludeContainerRef = useRef<HTMLDivElement>(null);
    const excludeBtnRef = useRef<HTMLButtonElement>(null);
    const excludeInputRef = useRef<HTMLInputElement>(null);
    const cashContainerRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        setCashDraft(String(newCash));
    }, [newCash]);

    useEffect(() => {
        if (!isCashOpen) return;
        const handleOutside = (e: MouseEvent) => {
            if (cashContainerRef.current && !cashContainerRef.current.contains(e.target as Node)) {
                setIsCashOpen(false);
            }
        };
        const handleEsc = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setIsCashOpen(false);
        };
        document.addEventListener('mousedown', handleOutside);
        document.addEventListener('keydown', handleEsc);
        return () => {
            document.removeEventListener('mousedown', handleOutside);
            document.removeEventListener('keydown', handleEsc);
        };
    }, [isCashOpen]);

    useEffect(() => {
        if (!isExcludeOpen) return;
        excludeInputRef.current?.focus();

        const handleClickOutside = (event: MouseEvent) => {
            if (
                excludeContainerRef.current &&
                !excludeContainerRef.current.contains(event.target as Node)
            ) {
                setIsExcludeOpen(false);
            }
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setIsExcludeOpen(false);
                excludeBtnRef.current?.focus();
            }
        };

        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [isExcludeOpen]);

    return (
        <section className={styles.commandBar} aria-label="Rebalance strategy controls">
            {/* Execution Mode */}
            <div className={styles.cmdGroup}>
                <span className={styles.cmdLabel}>Mode</span>
                <div className={styles.cmdToggle} role="group" aria-label="Rebalance execution mode">
                    <button
                        type="button"
                        className={`${styles.cmdToggleBtn} ${styles.modeBtnGliding}`}
                        aria-pressed={rebalanceMode === 'FULL'}
                        onClick={() => onChangeMode('FULL')}
                    >
                        {rebalanceMode === 'FULL' && (
                            <SlidingIndicator layoutId="rebalancer-mode-toggle" className={styles.modePillBg} />
                        )}
                        <span className={styles.pillLabel}>Full (Buy/Sell)</span>
                    </button>
                    <button
                        type="button"
                        className={`${styles.cmdToggleBtn} ${styles.modeBtnGliding}`}
                        aria-pressed={rebalanceMode === 'BUY_ONLY'}
                        onClick={() => onChangeMode('BUY_ONLY')}
                    >
                        {rebalanceMode === 'BUY_ONLY' && (
                            <SlidingIndicator layoutId="rebalancer-mode-toggle" className={styles.modePillBg} />
                        )}
                        <span className={styles.pillLabel}>Buy-Only (+ Cash)</span>
                    </button>
                </div>
            </div>

            {/* Inline New Cash Contribution when Buy-Only is active */}
            {rebalanceMode === 'BUY_ONLY' && (
                <div className={`${styles.cmdGroup} ${styles.cmdCashGroup}`}>
                    <label htmlFor="rebalance-new-cash" className={styles.cmdLabel}>
                        Cash ({currency})
                    </label>
                    <input
                        id="rebalance-new-cash"
                        type="number"
                        min={0}
                        step={100}
                        className={styles.cmdCashInput}
                        value={cashDraft}
                        onChange={(e) => {
                            const raw = e.target.value;
                            setCashDraft(raw);
                            if (raw.trim() === '') {
                                onChangeNewCash(0);
                                return;
                            }
                            const parsed = Number(raw);
                            if (Number.isFinite(parsed) && parsed >= 0) {
                                onChangeNewCash(parsed);
                            }
                        }}
                        onBlur={() => setCashDraft(String(newCash))}
                    />
                    <div className={styles.cmdChipRow} role="group" aria-label="Quick cash presets">
                        {idleCashDisplay > 0.01 && (
                            <div className={styles.cmdExcludeWrap} ref={cashContainerRef}>
                                <button
                                    type="button"
                                    className={`${styles.cmdChip} ${styles.cmdExcludeBtnActive}`}
                                    aria-expanded={isCashOpen}
                                    onClick={() => {
                                        onChangeNewCash(Math.round(idleCashDisplay * 100) / 100);
                                        setIsCashOpen((prev) => !prev);
                                    }}
                                    title="Fill with positive cash from CASH_TRACKED accounts & inspect per-account breakdown"
                                >
                                    Using Tracked Idle Cash ({formatCurrency(idleCashDisplay, { maximumFractionDigits: 0 })})
                                </button>
                                {isCashOpen && idleCashByAccount.length > 0 && (
                                    <div
                                        role="dialog"
                                        aria-label="Tracked idle cash breakdown by account"
                                        className={styles.excludePopover}
                                        style={{ minWidth: '280px' }}
                                    >
                                        <div className={styles.excludePopoverHeader}>
                                            <span className={styles.cmdLabel}>Tracked Idle Cash ($0 Room)</span>
                                            <button
                                                type="button"
                                                className={styles.iconDeleteBtn}
                                                onClick={() => setIsCashOpen(false)}
                                                aria-label="Close idle cash breakdown"
                                            >
                                                <MdClose size={16} aria-hidden="true" />
                                            </button>
                                        </div>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                                            {idleCashByAccount.map((acc) => (
                                                <div
                                                    key={acc.accountId}
                                                    style={{
                                                        display: 'flex',
                                                        justifyContent: 'space-between',
                                                        alignItems: 'center',
                                                        fontSize: '0.78rem',
                                                        padding: '0.35rem 0.5rem',
                                                        borderRadius: '6px',
                                                        border: '1px solid var(--card-border)',
                                                        background: 'var(--background)',
                                                    }}
                                                >
                                                    <div>
                                                        <strong>{acc.accountName}</strong> {acc.accountType}
                                                        <div style={{ fontSize: '0.68rem', color: 'var(--text-secondary)' }}>
                                                            {acc.platformName}
                                                        </div>
                                                    </div>
                                                    <strong>{formatCurrency(acc.cashDisplay, { maximumFractionDigits: 2 })}</strong>
                                                </div>
                                            ))}
                                        </div>
                                        <p className={styles.fieldHint}>
                                            Buys inside these accounts draw from already-deposited cash first and deduct $0 from annual contribution limits.
                                        </p>
                                    </div>
                                )}
                            </div>
                        )}
                        {CASH_PRESETS.map((amt) => (
                            <button
                                key={amt}
                                type="button"
                                className={styles.cmdChip}
                                aria-pressed={newCash === amt}
                                onClick={() => onChangeNewCash(amt)}
                            >
                                +{formatCurrency(amt, { maximumFractionDigits: 0 })}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            <span className={styles.cmdDivider} aria-hidden="true" />

            {/* Scope / Dimension */}
            <div className={styles.cmdGroup}>
                <span className={styles.cmdLabel}>Scope</span>
                <div className={styles.cmdToggle} role="group" aria-label="Rebalance dimension" style={{ flexWrap: 'wrap' }}>
                    {SCOPE_OPTIONS.map((opt) => (
                        <button
                            key={opt.id}
                            type="button"
                            className={`${styles.cmdToggleBtn} ${styles.modeBtnGliding}`}
                            aria-pressed={dimension === opt.id}
                            title={opt.title}
                            onClick={() => onChangeDimension(opt.id)}
                        >
                            {dimension === opt.id && (
                                <SlidingIndicator layoutId="rebalancer-dimension-toggle" className={styles.modePillBg} />
                            )}
                            <span className={styles.pillLabel}>{opt.label}</span>
                        </button>
                    ))}
                </div>
            </div>

            <span className={styles.cmdDivider} aria-hidden="true" />

            {/* Tolerance Band */}
            <div className={styles.cmdGroup}>
                <span className={styles.cmdLabel}>Band</span>
                <div className={styles.cmdChipRow} role="group" aria-label="Drift tolerance band">
                    {TOLERANCE_PRESETS.map((band) => (
                        <button
                            key={band}
                            type="button"
                            className={styles.cmdChip}
                            aria-pressed={tolerancePercent === band}
                            onClick={() => onChangeTolerance(band)}
                        >
                            {band === 0 ? '0%' : `±${band}%`}
                        </button>
                    ))}
                </div>
            </div>

            <span className={styles.cmdDivider} aria-hidden="true" />

            {/* Share Sizing */}
            <div className={styles.cmdGroup}>
                <div className={styles.cmdToggle} role="group" aria-label="Share quantity precision">
                    <button
                        type="button"
                        className={`${styles.cmdToggleBtn} ${styles.modeBtnGliding}`}
                        aria-pressed={!wholeShares}
                        onClick={() => onChangeWholeShares(false)}
                    >
                        {!wholeShares && (
                            <SlidingIndicator layoutId="rebalancer-shares-toggle" className={styles.modePillBg} />
                        )}
                        <span className={styles.pillLabel}>Fractional</span>
                    </button>
                    <button
                        type="button"
                        className={`${styles.cmdToggleBtn} ${styles.modeBtnGliding}`}
                        aria-pressed={wholeShares}
                        onClick={() => onChangeWholeShares(true)}
                    >
                        {wholeShares && (
                            <SlidingIndicator layoutId="rebalancer-shares-toggle" className={styles.modePillBg} />
                        )}
                        <span className={styles.pillLabel}>Whole</span>
                    </button>
                </div>
            </div>

            {/* Anchored Excluded Symbols Popover */}
            <div className={styles.cmdExcludeWrap} ref={excludeContainerRef}>
                <button
                    ref={excludeBtnRef}
                    type="button"
                    className={`${styles.cmdExcludeBtn} ${excludedSet.size > 0 ? styles.cmdExcludeBtnActive : ''}`}
                    aria-expanded={isExcludeOpen}
                    aria-controls="rebalancer-exclude-popover"
                    onClick={() => setIsExcludeOpen((prev) => !prev)}
                >
                    <MdFilterAltOff size={15} aria-hidden="true" />
                    <span>Excluded</span>
                    <span className={styles.cmdExcludeBadge}>{excludedSet.size}</span>
                </button>

                {isExcludeOpen && (
                    <div
                        id="rebalancer-exclude-popover"
                        role="dialog"
                        aria-label="Exclude symbols from rebalance"
                        className={styles.excludePopover}
                    >
                        <div className={styles.excludePopoverHeader}>
                            <span className={styles.cmdLabel}>Exclude Symbols</span>
                            <button
                                type="button"
                                className={styles.iconDeleteBtn}
                                onClick={() => setIsExcludeOpen(false)}
                                aria-label="Close exclude symbols popover"
                            >
                                <MdClose size={16} aria-hidden="true" />
                            </button>
                        </div>

                        <label htmlFor="excludeSymbols" className={styles.srOnly}>
                            Exclude symbols comma separated
                        </label>
                        <input
                            ref={excludeInputRef}
                            id="excludeSymbols"
                            type="text"
                            placeholder="e.g. ZMMK.TO, CASH"
                            value={excludeSymbols}
                            onChange={(e) => onChangeExcludeSymbols(e.target.value)}
                            className={styles.compactInput}
                            style={{ width: '100%' }}
                        />

                        {portfolioSymbols.length > 0 && (
                            <div className={styles.presetRow} aria-label="Quick toggle symbols to exclude">
                                {portfolioSymbols.slice(0, 18).map((sym) => {
                                    const isExcluded = excludedSet.has(sym);
                                    return (
                                        <button
                                            key={sym}
                                            type="button"
                                            className={`${styles.excludeChip} ${isExcluded ? styles.excludeChipActive : ''}`}
                                            aria-pressed={isExcluded}
                                            onClick={() => onToggleExcludeChip(sym)}
                                            title={isExcluded ? `Include ${sym}` : `Exclude ${sym}`}
                                        >
                                            {sym}
                                        </button>
                                    );
                                })}
                                {portfolioSymbols.length > 18 && (
                                    <span className={styles.fieldHint}>
                                        +{portfolioSymbols.length - 18} more (type above to filter)
                                    </span>
                                )}
                            </div>
                        )}

                        <p className={styles.fieldHint}>
                            Excluded assets are omitted from rebalance targets, though YTD contributions inside sheltered accounts still count against yearly limits.
                        </p>
                    </div>
                )}
            </div>
        </section>
    );
}
