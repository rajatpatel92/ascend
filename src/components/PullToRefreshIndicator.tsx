'use client';

import type { CSSProperties } from 'react';
import type { PullToRefreshState } from '@/hooks/usePullToRefresh';
import { PULL_REFRESH_THRESHOLD_PX } from '@/lib/pull-to-refresh';
import styles from './PullToRefreshIndicator.module.css';

interface PullToRefreshIndicatorProps {
    pullDistance: number;
    state: PullToRefreshState;
    feedbackMessage: string | null;
}

function getIndicatorLabel(state: PullToRefreshState, feedbackMessage: string | null): string {
    if (state === 'refreshing') {
        return 'Refreshing…';
    }
    if (state === 'ready') {
        return 'Release to refresh';
    }
    if (state === 'pulling') {
        return 'Pull to refresh';
    }
    return feedbackMessage ?? '';
}

export default function PullToRefreshIndicator({
    pullDistance,
    state,
    feedbackMessage,
}: PullToRefreshIndicatorProps) {
    if (state === 'idle' && feedbackMessage === null) {
        return null;
    }

    const label = getIndicatorLabel(state, feedbackMessage);
    const isPulling = state === 'pulling' || state === 'ready';
    const progress = Math.min(1, Math.max(0, pullDistance / PULL_REFRESH_THRESHOLD_PX));
    const translateY = isPulling ? Math.min(48, Math.round(pullDistance * 0.55)) : 8;
    const opacity = isPulling ? Math.min(1, 0.35 + progress * 0.65) : 1;

    const pillStyle: CSSProperties = {
        transform: `translate3d(0, ${translateY}px, 0)`,
        opacity,
    };

    const pillClassName =
        state === 'ready' ? `${styles.pill} ${styles.pillReady}` : styles.pill;

    return (
        <div className={styles.ptrRegion}>
            <div
                className={pillClassName}
                style={pillStyle}
                role="status"
                aria-live="polite"
                aria-atomic="true"
            >
                <span className={styles.iconSlot} aria-hidden="true">
                    {state === 'refreshing' ? (
                        <span className={styles.spinner} />
                    ) : state === 'idle' ? (
                        <span className={styles.statusDot} />
                    ) : (
                        <svg
                            className={styles.arrowIcon}
                            viewBox="0 0 20 20"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        >
                            <path d="M10 4v12" />
                            <path d="M5 11l5 5 5-5" />
                        </svg>
                    )}
                </span>
                <span className={styles.label}>{label}</span>
            </div>
        </div>
    );
}
