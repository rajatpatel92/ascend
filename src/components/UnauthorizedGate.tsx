'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { MdLockOutline, MdLogin } from 'react-icons/md';
import AscendLogo from './AscendLogo';
import { PageTransition } from './MotionPrimitives';
import styles from './UnauthorizedGate.module.css';
import {
    buildLoginUrl,
    clearSessionCaches,
    getAuthReasonMessage,
    type AuthLogoutReason,
} from '@/lib/auth-session';

interface UnauthorizedGateProps {
    reason?: AuthLogoutReason | null;
}

export default function UnauthorizedGate({ reason = 'unauthorized' }: UnauthorizedGateProps) {
    const pathname = usePathname();
    const resolvedReason: AuthLogoutReason = reason ?? 'unauthorized';
    const copy = getAuthReasonMessage(resolvedReason) ?? {
        title: 'Not Logged In',
        message: 'Authentication is required to access Ascend. Please sign in to continue.',
        tone: 'danger' as const,
    };

    useEffect(() => {
        clearSessionCaches();
    }, []);

    const handleSignIn = () => {
        const search = typeof window !== 'undefined' ? window.location.search : '';
        const currentTarget = pathname ? `${pathname}${search}` : null;
        window.location.assign(buildLoginUrl(resolvedReason, currentTarget));
    };

    const badgeToneClass =
        copy.tone === 'warning'
            ? styles.iconBadgeWarning
            : copy.tone === 'info'
              ? styles.iconBadgeInfo
              : '';

    return (
        <div className={styles.container} role="alertdialog" aria-modal="true" aria-labelledby="unauthorized-title" aria-describedby="unauthorized-desc">
            <PageTransition className={styles.card}>
                <div className={styles.logoWrap}>
                    <AscendLogo size="md" subtitle="Portfolio Manager" />
                </div>

                <div className={`${styles.iconBadge} ${badgeToneClass}`} aria-hidden="true">
                    <MdLockOutline size={26} />
                </div>

                <div className={styles.textGroup}>
                    <h1 id="unauthorized-title" className={styles.title}>
                        {copy.title}
                    </h1>
                    <p id="unauthorized-desc" className={styles.message}>
                        {copy.message}
                    </p>
                    <p className={styles.subnote}>
                        Platform navigation and actions are disabled while signed out.
                    </p>
                </div>

                <button
                    type="button"
                    className={styles.signInButton}
                    onClick={handleSignIn}
                >
                    <MdLogin size={18} aria-hidden="true" />
                    <span>Sign In</span>
                </button>
            </PageTransition>
        </div>
    );
}
