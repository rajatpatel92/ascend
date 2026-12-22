'use client';

import React from 'react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { MdWarningAmber } from 'react-icons/md';
import type { OwnerAccountTypeRoomSummary, TaxStatus } from '@/lib/contribution-limits';
import { getTaxStatusLabel } from '@/lib/rebalance-extensions';
import styles from '../page.module.css';

interface ContributionRoomStripProps {
    roomSummaries: OwnerAccountTypeRoomSummary[];
    formatCurrency: (val: number, options?: Intl.NumberFormatOptions) => string;
}

function getTaxTierClassName(status: TaxStatus): string {
    if (status === 'TAX_FREE') return styles.taxTierFree;
    if (status === 'TAX_DEFERRED') return styles.taxTierDeferred;
    return styles.taxTierTaxable;
}

function formatDeadlineShort(isoDate: string | null): string | null {
    if (!isoDate || isoDate.length < 10) return null;
    const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (Number.isNaN(dt.getTime())) return null;
    return dt.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC'
    });
}

export default function ContributionRoomStrip({
    roomSummaries,
    formatCurrency
}: ContributionRoomStripProps) {
    const { data: session } = useSession();
    const isAdmin = (session?.user as { role?: string } | undefined)?.role === 'ADMIN';

    // Include explicit $0 limits too so admins & users see why buys spill out of that wrapper
    const limited = roomSummaries.filter((s) => s.hasLimit);
    if (limited.length === 0) return null;

    const currentYear = new Date().getUTCFullYear();

    return (
        <section className={styles.roomStripSection} aria-label="Yearly contribution room tracker">
            <div className={styles.roomStripHeader}>
                <div className={styles.roomStripTitleRow}>
                    <h2 className={styles.roomStripTitle}>Yearly Contribution Room</h2>
                    <span className={styles.roomStripSub}>
                        Per-owner net external inflows YTD + planned rebalance buys
                    </span>
                </div>
                {isAdmin ? (
                    <Link href="/settings/data" className={styles.roomSettingsLink}>
                        Manage limits in Settings &rarr;
                    </Link>
                ) : (
                    <span className={styles.roomStripSub}>Managed by Admin in Settings</span>
                )}
            </div>

            <div className={styles.roomGrid}>
                {limited.map((s) => {
                    const isZeroLimit = s.limitDisplay <= 0.01;
                    const totalLimit = Math.max(s.limitDisplay, 0.01);
                    const usedPct = isZeroLimit ? 100 : Math.min(100, (s.usedDisplay / totalLimit) * 100);
                    const plannedPct = isZeroLimit
                        ? 0
                        : Math.min(Math.max(0, 100 - usedPct), (s.plannedContributionDisplay / totalLimit) * 100);
                    const primaryExhausted = s.remainingAfterDisplay <= 0.01;
                    const hasOpenOverlap = Boolean(
                        s.overlappingNextWindow && s.overlappingNextWindow.remainingDisplay > 0.01
                    );
                    const graceDeadline =
                        s.windowEnd && s.taxYear !== null && Number(s.windowEnd.slice(0, 4)) > s.taxYear
                            ? formatDeadlineShort(s.windowEnd)
                            : null;

                    return (
                        <article
                            key={s.bucketKey}
                            className={`${styles.roomCard} ${s.isCapReached ? styles.roomCardCapped : ''}`}
                        >
                            <div className={styles.roomCardTop}>
                                <div className={styles.roomCardNameWrap}>
                                    <span className={styles.roomCardName}>
                                        {s.ownerName} &bull; {s.accountType}
                                        {s.taxYear ? ` (${s.taxYear})` : ''}
                                    </span>
                                    <span className={`${styles.taxTierBadge} ${getTaxTierClassName(s.taxStatus)}`}>
                                        {getTaxStatusLabel(s.taxStatus)}
                                    </span>
                                </div>
                                {s.isCapReached ? (
                                    <span className={`${styles.statusPill} ${styles.statusWarning}`}>
                                        {isZeroLimit ? '$0 Limit' : 'Cap Reached'}
                                    </span>
                                ) : primaryExhausted && hasOpenOverlap && s.overlappingNextWindow ? (
                                    <span className={`${styles.statusPill} ${styles.statusInfo}`}>
                                        {s.taxYear} Full &bull; {s.overlappingNextWindow.taxYear} Open
                                    </span>
                                ) : (
                                    <span className={`${styles.statusPill} ${styles.statusPositive}`}>
                                        {formatCurrency(s.remainingAfterDisplay, { maximumFractionDigits: 0 })} left
                                    </span>
                                )}
                            </div>

                            <div
                                className={styles.roomTrack}
                                role="progressbar"
                                aria-label={`${s.ownerName} ${s.accountType} contribution room`}
                                aria-valuemin={0}
                                aria-valuemax={Math.round(Math.max(0, s.limitDisplay))}
                                aria-valuenow={Math.round(s.usedDisplay + s.plannedContributionDisplay)}
                            >
                                <div className={styles.roomTrackUsed} style={{ width: `${usedPct}%` }} />
                                {plannedPct > 0 && (
                                    <div className={styles.roomTrackPlanned} style={{ width: `${plannedPct}%` }} />
                                )}
                            </div>

                            <div className={styles.roomCardMeta}>
                                <span>
                                    Used: <strong>{formatCurrency(s.usedDisplay, { maximumFractionDigits: 0 })}</strong>
                                    {s.plannedContributionDisplay > 0.01 && (
                                        <> + Plan: <strong className={styles.positiveText}>{formatCurrency(s.plannedContributionDisplay, { maximumFractionDigits: 0 })}</strong></>
                                    )}
                                </span>
                                <span>
                                    Limit: <strong>{formatCurrency(s.limitDisplay, { maximumFractionDigits: 0 })}</strong>
                                </span>
                            </div>

                            {(graceDeadline || s.overlappingNextWindow || s.isStaleLimit) && (
                                <div className={styles.roomCardFoot}>
                                    {graceDeadline && (
                                        <span className={styles.roomDeadlineTag}>
                                            Deadline: {graceDeadline}
                                        </span>
                                    )}
                                    {s.overlappingNextWindow && (
                                        <span className={styles.roomOverlapTag}>
                                            +{s.overlappingNextWindow.taxYear}: {formatCurrency(s.overlappingNextWindow.remainingDisplay, { maximumFractionDigits: 0 })} open
                                        </span>
                                    )}
                                    {s.isStaleLimit && (
                                        isAdmin ? (
                                            <Link href="/settings/data" className={styles.roomStaleTag}>
                                                <MdWarningAmber size={12} aria-hidden="true" />
                                                Update for {currentYear}
                                            </Link>
                                        ) : (
                                            <span className={styles.roomStaleTag}>
                                                <MdWarningAmber size={12} aria-hidden="true" />
                                                Stale limit ({currentYear} pending Admin)
                                            </span>
                                        )
                                    )}
                                </div>
                            )}
                        </article>
                    );
                })}
            </div>
        </section>
    );
}
