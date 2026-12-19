'use client';

import { useEffect, useState } from 'react';
import { MdOpenInNew } from 'react-icons/md';
import styles from './DemoBanner.module.css';

interface DemoBannerProps {
    enabled: boolean;
    websiteUrl: string;
}

interface DemoStatusPayload {
    enabled: boolean;
    resetIntervalHours?: number;
    nextResetAt?: string | null;
}

function formatRemaining(nextResetAt: string | null | undefined, nowMs: number): string | null {
    if (!nextResetAt) return null;
    const targetMs = Date.parse(nextResetAt);
    if (!Number.isFinite(targetMs)) return null;
    const diffSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
    if (diffSec === 0) return 'shortly';
    const totalMin = Math.ceil(diffSec / 60);
    if (totalMin < 60) return `in ${totalMin}m`;
    const hours = Math.floor(totalMin / 60);
    const mins = totalMin % 60;
    return mins > 0 ? `in ${hours}h ${mins}m` : `in ${hours}h`;
}

export default function DemoBanner({ enabled, websiteUrl }: DemoBannerProps) {
    const [status, setStatus] = useState<DemoStatusPayload | null>(null);
    const [nowMs, setNowMs] = useState(() => Date.now());

    useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        let active = true;

        let latestNextResetMs: number | null = null;

        const fetchStatus = async (signal?: AbortSignal) => {
            try {
                const res = await fetch('/api/demo/status', { signal, cache: 'no-store' });
                if (!res.ok || signal?.aborted || !active) return;
                const data = (await res.json()) as DemoStatusPayload;
                if (active && !signal?.aborted && data?.enabled) {
                    const parsed = data.nextResetAt ? Date.parse(data.nextResetAt) : NaN;
                    latestNextResetMs = Number.isFinite(parsed) ? parsed : null;
                    setStatus(data);
                    setNowMs(Date.now());
                }
            } catch {
                // Non-critical informational banner
            }
        };

        const initialTimer = window.setTimeout(() => {
            void fetchStatus(controller.signal);
        }, 0);

        const tickId = window.setInterval(() => {
            const current = Date.now();
            setNowMs(current);
            if (latestNextResetMs !== null && current >= latestNextResetMs) {
                void fetchStatus(controller.signal);
            }
        }, 30_000);

        const handleVisibility = () => {
            if (document.visibilityState === 'visible') {
                void fetchStatus(controller.signal);
            }
        };
        document.addEventListener('visibilitychange', handleVisibility);

        return () => {
            active = false;
            window.clearTimeout(initialTimer);
            controller.abort();
            window.clearInterval(tickId);
            document.removeEventListener('visibilitychange', handleVisibility);
        };
    }, [enabled]);

    if (!enabled) return null;

    const remaining = formatRemaining(status?.nextResetAt, nowMs);
    const resetHours = status?.resetIntervalHours ?? 1;
    const resetSummary = remaining
        ? `Resets ${remaining}`
        : `Resets every ${resetHours === 1 ? 'hour' : `${resetHours} hours`}`;

    return (
        <div className={styles.banner} role="status">
            <div className={styles.left}>
                <span className={styles.dot} aria-hidden="true" />
                <span className={styles.strong}>Demo Mode</span>
                <span className={styles.muted}>
                    Shared sandbox · Pre-cached sample data · {resetSummary}
                </span>
            </div>
            <a
                href={websiteUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={styles.link}
            >
                Self-Host Ascend
                <MdOpenInNew size={14} aria-hidden="true" />
            </a>
        </div>
    );
}
