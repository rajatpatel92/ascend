/* eslint-disable @typescript-eslint/no-explicit-any */
'use client';

import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import styles from './TopMoversModal.module.css';
import { useCurrency } from '@/context/CurrencyContext';
import Link from 'next/link';

let cachedDisplayTransitionSupport: boolean | undefined;

function canTransitionDisplay(): boolean {
    if (cachedDisplayTransitionSupport !== undefined) return cachedDisplayTransitionSupport;
    if (
        typeof window === 'undefined' ||
        !window.CSS?.supports?.('transition-behavior', 'allow-discrete') ||
        !document.body
    ) {
        return false;
    }
    const probe = document.createElement('div');
    probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
    document.body.appendChild(probe);
    const initialDisplay = getComputedStyle(probe).display;
    probe.style.display = 'none';
    cachedDisplayTransitionSupport = initialDisplay === 'block' && getComputedStyle(probe).display === 'block';
    probe.remove();
    return cachedDisplayTransitionSupport;
}

function supportsTopLayerExit(): boolean {
    return (
        typeof window !== 'undefined' &&
        Boolean(window.CSS?.supports?.('overlay', 'auto')) &&
        canTransitionDisplay()
    );
}

export type MoverPeriod = '1D' | '1W' | '1M' | 'YTD';

interface TopMoversModalProps {
    isOpen: boolean;
    onClose: () => void;
    constituents: any[];
    portfolioTotalValue: number; // Already in target display currency
    portfolioDayChange?: number; // Already in target display currency
    period?: MoverPeriod;
}

type SortField = 'symbol' | 'price' | 'changePercent' | 'impactAbs' | 'impactPercent';
type SortDirection = 'asc' | 'desc';

function getPeriodChange(constituent: any, period: MoverPeriod) {
    switch (period) {
        case '1W':
            return constituent.change1W;
        case '1M':
            return constituent.change1M;
        case 'YTD':
            return constituent.changeYTD;
        case '1D':
        default:
            return constituent.dayChange;
    }
}

export default function TopMoversModal({
    isOpen,
    onClose,
    constituents,
    portfolioTotalValue,
    period = '1D'
}: TopMoversModalProps) {
    const { format, convert } = useCurrency();
    const dialogRef = useRef<HTMLDialogElement>(null);
    const isClosingRef = useRef(false);
    const [hasContent, setHasContent] = useState(isOpen);
    const [sortField, setSortField] = useState<SortField>('impactPercent');
    const [sortDirection, setSortDirection] = useState<SortDirection>('desc');

    if (isOpen && !hasContent) {
        setHasContent(true);
    }
    const shouldRenderContent = isOpen || hasContent;

    const closeWithAnimation = useCallback(async (dialog: HTMLDialogElement) => {
        if (!dialog.open || isClosingRef.current) return;
        isClosingRef.current = true;

        try {
            if (!supportsTopLayerExit()) {
                dialog.setAttribute('data-closing', '');
                const animations = dialog.getAnimations({ subtree: true });
                if (animations.length > 0) {
                    await Promise.race([
                        Promise.allSettled(animations.map((a) => a.finished)),
                        new Promise((resolve) => setTimeout(resolve, 400)),
                    ]);
                }
                if (!dialog.hasAttribute('data-closing')) return;
                dialog.removeAttribute('data-closing');
            }

            if (dialog.open) {
                dialog.close();
            }
        } finally {
            isClosingRef.current = false;
        }
    }, []);

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;

        if (isOpen) {
            isClosingRef.current = false;
            dialog.removeAttribute('data-closing');
            if (!dialog.open) {
                dialog.showModal();
            }
        } else if (dialog.open) {
            void closeWithAnimation(dialog);
        }
    }, [isOpen, closeWithAnimation]);

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;

        const handleCancel = (e: Event) => {
            e.preventDefault();
            onClose();
        };

        dialog.addEventListener('cancel', handleCancel);
        return () => dialog.removeEventListener('cancel', handleCancel);
    }, [onClose]);

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;

        const isOutside = (e: PointerEvent) => {
            const rect = dialog.getBoundingClientRect();
            return (
                e.clientX < rect.left ||
                e.clientX > rect.right ||
                e.clientY < rect.top ||
                e.clientY > rect.bottom
            );
        };

        let pressedOutside = false;
        const onPointerDown = (e: PointerEvent) => {
            pressedOutside = isOutside(e);
        };
        const onPointerUp = (e: PointerEvent) => {
            if (pressedOutside && isOutside(e)) {
                onClose();
            }
            pressedOutside = false;
        };

        dialog.addEventListener('pointerdown', onPointerDown);
        dialog.addEventListener('pointerup', onPointerUp);
        return () => {
            dialog.removeEventListener('pointerdown', onPointerDown);
            dialog.removeEventListener('pointerup', onPointerUp);
        };
    }, [onClose]);

    const sortedConstituents = useMemo(() => {
        if (!shouldRenderContent) return [];
        const baseVal = portfolioTotalValue > 0 ? portfolioTotalValue : 1;

        const data = constituents
            .filter(c => {
                const changeObj = getPeriodChange(c, period);
                return changeObj && Math.abs(changeObj.percent) > 0.001;
            })
            .map(c => {
                const changeObj = getPeriodChange(c, period);
                const hasConversionRate = typeof c.conversionRate === 'number' && Number.isFinite(c.conversionRate);

                const priceTarget = hasConversionRate ? c.price * c.conversionRate : convert(c.price, c.currency);
                const avgPriceTarget = hasConversionRate ? c.avgPrice * c.conversionRate : convert(c.avgPrice, c.currency);
                const impactAbsTarget =
                    period === '1D' && typeof changeObj.absoluteTarget === 'number'
                        ? changeObj.absoluteTarget
                        : hasConversionRate
                            ? changeObj.absolute * c.conversionRate
                            : convert(changeObj.absolute, c.currency);

                const impactPercent = portfolioTotalValue > 0 ? (impactAbsTarget / baseVal) * 100 : 0;

                const denom = 1 + (changeObj.percent / 100);
                const prevPriceTarget = denom > 0 ? priceTarget / denom : priceTarget;
                const priceChangePerShareTarget = denom > 0 ? priceTarget - prevPriceTarget : 0;

                return {
                    ...c,
                    priceTarget,
                    avgPriceTarget,
                    changePercent: changeObj.percent,
                    impactAbsTarget,
                    impactPercent,
                    priceChangePerShareTarget
                };
            });

        return data.sort((a, b) => {
            let valA: string | number;
            let valB: string | number;

            switch (sortField) {
                case 'symbol':
                    valA = a.symbol;
                    valB = b.symbol;
                    break;
                case 'price':
                    valA = a.priceTarget;
                    valB = b.priceTarget;
                    break;
                case 'changePercent':
                    valA = a.changePercent;
                    valB = b.changePercent;
                    break;
                case 'impactAbs':
                    valA = Math.abs(a.impactAbsTarget);
                    valB = Math.abs(b.impactAbsTarget);
                    break;
                case 'impactPercent':
                default:
                    valA = a.impactPercent;
                    valB = b.impactPercent;
                    break;
            }

            if (valA < valB) return sortDirection === 'asc' ? -1 : 1;
            if (valA > valB) return sortDirection === 'asc' ? 1 : -1;
            return 0;
        });
    }, [shouldRenderContent, constituents, sortField, sortDirection, portfolioTotalValue, period, convert]);

    const handleSort = (field: SortField) => {
        if (sortField === field) {
            setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
        } else {
            setSortField(field);
            setSortDirection('desc');
        }
    };

    const getAriaSort = (field: SortField): 'ascending' | 'descending' | 'none' => {
        if (sortField !== field) return 'none';
        return sortDirection === 'asc' ? 'ascending' : 'descending';
    };

    const renderSortIcon = (field: SortField) => {
        if (sortField !== field) return null;
        return <span className={styles.sortArrow} aria-hidden="true">{sortDirection === 'asc' ? '↑' : '↓'}</span>;
    };

    const formatPercent = (val: number) => {
        const sign = val > 0 ? '+' : '';
        return `${sign}${val.toFixed(2)}%`;
    };

    const getColorClass = (val: number) => {
        if (val > 0) return styles.positive;
        if (val < 0) return styles.negative;
        return styles.neutral;
    };

    const handleDialogClose = useCallback(() => {
        setHasContent(false);
        onClose();
    }, [onClose]);

    return (
        <dialog
            ref={dialogRef}
            aria-labelledby="top-movers-dialog-title"
            {...({ closedby: 'closerequest' } as any)}
            className={styles.modal}
            onClose={handleDialogClose}
        >
            <div className={styles.header}>
                <h2 id="top-movers-dialog-title" className={styles.title}>
                    Portfolio Movers Details ({period})
                </h2>
                <button
                    type="button"
                    className={styles.closeButton}
                    aria-label="Close modal"
                    onClick={onClose}
                >
                    &times;
                </button>
            </div>

            {shouldRenderContent && (
                <div className={styles.content}>
                    <table className={styles.tableContainer}>
                        <thead>
                            <tr>
                                <th scope="col" aria-sort={getAriaSort('symbol')} className={styles.tableHeader}>
                                    <button
                                        type="button"
                                        className={styles.sortBtn}
                                        onClick={() => handleSort('symbol')}
                                    >
                                        <span>Asset</span>
                                        {renderSortIcon('symbol')}
                                    </button>
                                </th>
                                <th scope="col" aria-sort={getAriaSort('price')} className={`${styles.tableHeader} ${styles.alignRight}`}>
                                    <button
                                        type="button"
                                        className={`${styles.sortBtn} ${styles.sortBtnRight}`}
                                        onClick={() => handleSort('price')}
                                    >
                                        <span>Price</span>
                                        {renderSortIcon('price')}
                                    </button>
                                </th>
                                <th scope="col" aria-sort={getAriaSort('changePercent')} className={`${styles.tableHeader} ${styles.alignRight}`}>
                                    <button
                                        type="button"
                                        className={`${styles.sortBtn} ${styles.sortBtnRight}`}
                                        onClick={() => handleSort('changePercent')}
                                    >
                                        <span>Change ({period})</span>
                                        {renderSortIcon('changePercent')}
                                    </button>
                                </th>
                                <th scope="col" aria-sort={getAriaSort('impactPercent')} className={`${styles.tableHeader} ${styles.alignRight}`}>
                                    <button
                                        type="button"
                                        className={`${styles.sortBtn} ${styles.sortBtnRight}`}
                                        onClick={() => handleSort('impactPercent')}
                                    >
                                        <span>Portfolio Impact</span>
                                        {renderSortIcon('impactPercent')}
                                    </button>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {sortedConstituents.length === 0 ? (
                                <tr>
                                    <td colSpan={4} className={styles.emptyCell}>
                                        No price movement recorded for the selected period ({period}).
                                    </td>
                                </tr>
                            ) : (
                                sortedConstituents.map(c => {
                                    const priceDisp = format(c.priceTarget);
                                    const avgPriceDisp = format(c.avgPriceTarget);
                                    const changeAbsDisp = format(c.priceChangePerShareTarget);
                                    const impactAbsDisp = format(c.impactAbsTarget);

                                    return (
                                        <tr key={c.symbol} className={styles.row}>
                                            <td className={styles.cell}>
                                                <Link
                                                    href={{
                                                        pathname: `/analysis/${c.symbol}`,
                                                        query: { from: 'dashboard' }
                                                    }}
                                                    onClick={() => {
                                                        sessionStorage.setItem('navContext', 'dashboard');
                                                        onClose();
                                                    }}
                                                    className={styles.symbolLink}
                                                >
                                                    <span className={styles.symbol}>{c.symbol}</span>
                                                    <span className={styles.name}>{c.name}</span>
                                                </Link>
                                            </td>
                                            <td className={`${styles.cell} ${styles.alignRight}`}>
                                                <div className={styles.value}>
                                                    {priceDisp}
                                                </div>
                                                <div className={`${styles.neutral} ${styles.subMetric}`}>
                                                    Avg: {avgPriceDisp}
                                                </div>
                                            </td>
                                            <td className={`${styles.cell} ${styles.alignRight}`}>
                                                <div className={`${styles.value} ${getColorClass(c.changePercent)}`}>
                                                    {formatPercent(c.changePercent)}
                                                </div>
                                                <div className={`${getColorClass(c.changePercent) || styles.neutral} ${styles.subMetric}`}>
                                                    {c.priceChangePerShareTarget > 0 ? '+' : ''}{changeAbsDisp}
                                                </div>
                                            </td>
                                            <td className={`${styles.cell} ${styles.alignRight}`}>
                                                <div className={`${styles.value} ${getColorClass(c.impactPercent)}`}>
                                                    {formatPercent(c.impactPercent)}
                                                </div>
                                                <div className={`${getColorClass(c.impactPercent) || styles.neutral} ${styles.subMetric}`}>
                                                    {c.impactAbsTarget > 0 ? '+' : ''}{impactAbsDisp}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>
            )}
        </dialog>
    );
}
