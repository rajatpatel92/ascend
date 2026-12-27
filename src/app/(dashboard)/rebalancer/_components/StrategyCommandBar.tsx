'use client';

import React, { useEffect, useRef, useState } from 'react';
import { MdClose, MdFilterAltOff } from 'react-icons/md';
import { SlidingIndicator } from '@/components/MotionPrimitives';
import type { RebalanceMode } from '@/lib/rebalance-planner';
import type { RebalanceDimension } from '@/lib/rebalance-extensions';
import styles from '../page.module.css';

const TOLERANCE_PRESETS = [0, 0.5, 1, 2, 5];
const CASH_PRESETS = [500, 1000, 2500, 5000];

interface StrategyCommandBarProps {
    rebalanceMode: RebalanceMode;
    onChangeMode: (mode: RebalanceMode) => void;
    newCash: number;
    onChangeNewCash: (amount: number) => void;
    idleCashDisplay?: number;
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
    const [cashDraft, setCashDraft] = useState<string>(String(newCash));
    const excludeContainerRef = useRef<HTMLDivElement>(null);
    const excludeBtnRef = useRef<HTMLButtonElement>(null);
    const excludeInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        setCashDraft(String(newCash));
    }, [newCash]);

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
                            <button
                                type="button"
                                className={styles.cmdChip}
                                aria-pressed={Math.abs(newCash - Math.round(idleCashDisplay * 100) / 100) < 0.01}
                                onClick={() => onChangeNewCash(Math.round(idleCashDisplay * 100) / 100)}
                                title="Fill with positive cash from CASH_TRACKED accounts"
                            >
                                Deploy Idle Account Cash ({formatCurrency(idleCashDisplay, { maximumFractionDigits: 2 })})
                            </button>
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
                <div className={styles.cmdToggle} role="group" aria-label="Rebalance dimension">
                    <button
                        type="button"
                        className={`${styles.cmdToggleBtn} ${styles.modeBtnGliding}`}
                        aria-pressed={dimension === 'TICKER'}
                        onClick={() => onChangeDimension('TICKER')}
                    >
                        {dimension === 'TICKER' && (
                            <SlidingIndicator layoutId="rebalancer-dimension-toggle" className={styles.modePillBg} />
                        )}
                        <span className={styles.pillLabel}>Ticker</span>
                    </button>
                    <button
                        type="button"
                        className={`${styles.cmdToggleBtn} ${styles.modeBtnGliding}`}
                        aria-pressed={dimension === 'CATEGORY'}
                        onClick={() => onChangeDimension('CATEGORY')}
                    >
                        {dimension === 'CATEGORY' && (
                            <SlidingIndicator layoutId="rebalancer-dimension-toggle" className={styles.modePillBg} />
                        )}
                        <span className={styles.pillLabel}>Asset Type</span>
                    </button>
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
