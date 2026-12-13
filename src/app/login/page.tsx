'use client';

import { Suspense, useState } from 'react';
import { signIn, useSession } from 'next-auth/react';
import { useSearchParams } from 'next/navigation';
import styles from './page.module.css';
import AscendLogo from '@/components/AscendLogo';
import { PageTransition } from '@/components/MotionPrimitives';
import {
    REMEMBER_ME_STORAGE_KEY,
    getAuthReasonMessage,
    normalizeAuthReason,
    recordLastActivity,
    sanitizeRelativeCallbackPath,
} from '@/lib/auth-session';

function LoginForm() {
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [rememberMe, setRememberMe] = useState(false);
    const [error, setError] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const searchParams = useSearchParams();
    const { update } = useSession();

    const reason = normalizeAuthReason(searchParams.get('reason'));
    const callbackUrl = sanitizeRelativeCallbackPath(searchParams.get('callbackUrl'));
    const reasonInfo = getAuthReasonMessage(reason);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (isSubmitting) return;
        setError('');
        setIsSubmitting(true);

        try {
            const result = await signIn('credentials', {
                username,
                password,
                redirect: false,
            });

            if (result?.error) {
                setError('Invalid username or password');
                setIsSubmitting(false);
            } else {
                try {
                    localStorage.setItem(REMEMBER_ME_STORAGE_KEY, String(rememberMe));
                } catch {
                    // Ignore restricted storage errors
                }
                recordLastActivity();
                await update();
                window.location.assign(callbackUrl || '/');
            }
        } catch {
            setError('An error occurred. Please try again.');
            setIsSubmitting(false);
        }
    };

    const noticeToneClass =
        reasonInfo?.tone === 'warning'
            ? styles.noticeWarning
            : reasonInfo?.tone === 'danger'
              ? styles.noticeDanger
              : styles.noticeInfo;

    return (
        <div className={styles.container}>
            <PageTransition className={styles.card}>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: '1.5rem', gap: '0.5rem' }}>
                    <AscendLogo size="lg" subtitle="Portfolio Manager" />
                </div>

                {reasonInfo && (
                    <div className={`${styles.notice} ${noticeToneClass}`} role="status" aria-live="polite">
                        <div className={styles.noticeTitle}>{reasonInfo.title}</div>
                        <div className={styles.noticeMessage}>{reasonInfo.message}</div>
                    </div>
                )}

                <form onSubmit={handleSubmit} className={styles.form}>
                    <div className={styles.inputGroup}>
                        <label htmlFor="username" className={styles.label}>Username</label>
                        <input
                            id="username"
                            type="text"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            className={styles.input}
                            autoComplete="username"
                            required
                        />
                    </div>
                    <div className={styles.inputGroup}>
                        <label htmlFor="password" className={styles.label}>Password</label>
                        <input
                            id="password"
                            type="password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className={styles.input}
                            autoComplete="current-password"
                            required
                        />
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', marginBottom: '0.5rem' }}>
                        <input
                            type="checkbox"
                            id="rememberMe"
                            checked={rememberMe}
                            onChange={(e) => setRememberMe(e.target.checked)}
                            style={{ marginRight: '0.5rem', width: 'auto' }}
                        />
                        <label htmlFor="rememberMe" style={{ fontSize: '0.875rem', color: 'var(--text-secondary)' }}>Remember me</label>
                    </div>

                    {error && <div className={styles.error} role="alert">{error}</div>}
                    <button type="submit" className={styles.button} disabled={isSubmitting}>
                        {isSubmitting ? 'Signing In…' : 'Sign In'}
                    </button>
                </form>
            </PageTransition>
        </div>
    );
}

export default function LoginPage() {
    return (
        <Suspense
            fallback={
                <div className={styles.container}>
                    <div className={styles.card}>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem' }}>
                            <AscendLogo size="lg" subtitle="Portfolio Manager" />
                        </div>
                    </div>
                </div>
            }
        >
            <LoginForm />
        </Suspense>
    );
}
