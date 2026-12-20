'use client';

import { Suspense, useState } from 'react';
import { signIn, useSession } from 'next-auth/react';
import { useSearchParams } from 'next/navigation';
import { MdCheck, MdContentCopy, MdInfoOutline, MdRocketLaunch } from 'react-icons/md';
import styles from './page.module.css';
import AscendLogo from '@/components/AscendLogo';
import { PageTransition } from '@/components/MotionPrimitives';
import { useTheme } from '@/context/ThemeContext';
import type { DemoPublicConfig } from '@/lib/demo-mode';
import {
    REMEMBER_ME_STORAGE_KEY,
    getAuthReasonMessage,
    normalizeAuthReason,
    recordLastActivity,
    sanitizeRelativeCallbackPath,
} from '@/lib/auth-session';

const LOGIN_THEME_PRESETS = [
    { id: 'obsidian-carbon', label: 'Obsidian', name: 'Obsidian Carbon', bg: '#09090b', accent: '#3b82f6' },
    { id: 'daylight-slate', label: 'Daylight', name: 'Daylight Slate', bg: '#f8fafc', accent: '#2563eb' },
    { id: 'bloomberg-amber', label: 'Amber', name: 'Bloomberg Terminal Amber', bg: '#0a0a0c', accent: '#f59e0b' },
] as const;

interface LoginFormProps {
    demoConfig: DemoPublicConfig;
}

function LoginFormInner({ demoConfig }: LoginFormProps) {
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [rememberMe, setRememberMe] = useState(false);
    const [error, setError] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [copiedField, setCopiedField] = useState<'username' | 'password' | null>(null);
    const searchParams = useSearchParams();
    const { update } = useSession();
    const { resolvedThemeId, setActiveTheme } = useTheme();

    const reason = normalizeAuthReason(searchParams.get('reason'));
    const callbackUrl = sanitizeRelativeCallbackPath(searchParams.get('callbackUrl'));
    const reasonInfo = getAuthReasonMessage(reason);

    const handleCopy = async (field: 'username' | 'password', value: string) => {
        try {
            await navigator.clipboard.writeText(value);
            setCopiedField(field);
            window.setTimeout(() => {
                setCopiedField((prev) => (prev === field ? null : prev));
            }, 1800);
        } catch {
            // Clipboard unavailable in restricted browser context
        }
    };

    const handleFillDemo = () => {
        if (!demoConfig.enabled || !demoConfig.username || !demoConfig.password) return;
        setUsername(demoConfig.username);
        setPassword(demoConfig.password);
        setError('');
    };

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
                    localStorage.setItem(
                        REMEMBER_ME_STORAGE_KEY,
                        demoConfig.enabled ? 'false' : String(rememberMe)
                    );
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

    const resetHours = demoConfig.resetIntervalHours ?? 1;
    const resetLabel = resetHours === 1 ? 'every hour' : `every ${resetHours} hours`;

    return (
        <div className={styles.container}>
            <PageTransition className={styles.card}>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: '1.5rem', gap: '0.5rem' }}>
                    <AscendLogo size="lg" subtitle="Portfolio Manager" />
                </div>

                {demoConfig.enabled && demoConfig.username && demoConfig.password && (
                    <section className={styles.demoCard} aria-label="Public demo credentials">
                        <div className={styles.demoHeader}>
                            <span className={styles.demoBadge}>
                                <span className={styles.demoDot} aria-hidden="true" />
                                Public Demo Sandbox
                            </span>
                            <span className={styles.demoResetText}>Resets {resetLabel}</span>
                        </div>

                        <div className={styles.demoCredRow}>
                            <div className={styles.demoCredMeta}>
                                <span className={styles.demoCredLabel}>Username</span>
                                <code className={styles.demoCredValue}>{demoConfig.username}</code>
                            </div>
                            <button
                                type="button"
                                className={styles.demoCopyBtn}
                                onClick={() => void handleCopy('username', demoConfig.username!)}
                                aria-label="Copy demo username"
                            >
                                {copiedField === 'username' ? <MdCheck size={15} /> : <MdContentCopy size={15} />}
                                {copiedField === 'username' ? 'Copied' : 'Copy'}
                            </button>
                        </div>

                        <div className={styles.demoCredRow}>
                            <div className={styles.demoCredMeta}>
                                <span className={styles.demoCredLabel}>Password</span>
                                <code className={styles.demoCredValue}>{demoConfig.password}</code>
                            </div>
                            <button
                                type="button"
                                className={styles.demoCopyBtn}
                                onClick={() => void handleCopy('password', demoConfig.password!)}
                                aria-label="Copy demo password"
                            >
                                {copiedField === 'password' ? <MdCheck size={15} /> : <MdContentCopy size={15} />}
                                {copiedField === 'password' ? 'Copied' : 'Copy'}
                            </button>
                        </div>

                        <button
                            type="button"
                            className={styles.demoFillBtn}
                            onClick={handleFillDemo}
                        >
                            <MdRocketLaunch size={16} aria-hidden="true" />
                            Use Demo Credentials
                        </button>

                        <p className={styles.demoDisclaimer}>
                            <MdInfoOutline size={14} aria-hidden="true" style={{ flexShrink: 0, marginTop: '2px' }} />
                            <span>
                                Shared sandbox with pre-loaded sample data. Changes are reset automatically {resetLabel} — do not enter real financial data.
                            </span>
                        </p>
                    </section>
                )}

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

                    {!demoConfig.enabled && (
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
                    )}

                    {error && <div className={styles.error} role="alert">{error}</div>}
                    <button type="submit" className={styles.button} disabled={isSubmitting}>
                        {isSubmitting ? 'Signing In…' : 'Sign In'}
                    </button>
                </form>

                <div className={styles.themeBar} role="group" aria-label="Preview color theme">
                    <span className={styles.themeBarLabel}>Theme</span>
                    <div className={styles.themeOptions}>
                        {LOGIN_THEME_PRESETS.map((preset) => {
                            const isActive = resolvedThemeId === preset.id;
                            return (
                                <button
                                    key={preset.id}
                                    type="button"
                                    className={`${styles.themeChip} ${isActive ? styles.themeChipActive : ''}`}
                                    aria-pressed={isActive}
                                    aria-label={`Switch to ${preset.name} theme`}
                                    onClick={() => setActiveTheme(preset.id)}
                                >
                                    <span
                                        className={styles.themeSwatch}
                                        style={{ background: preset.bg, borderColor: preset.accent }}
                                        aria-hidden="true"
                                    >
                                        <span className={styles.themeSwatchDot} style={{ background: preset.accent }} />
                                    </span>
                                    {preset.label}
                                </button>
                            );
                        })}
                    </div>
                </div>

                {demoConfig.enabled && (
                    <p className={styles.demoFooterLink}>
                        Want your own private instance?{' '}
                        <a href={demoConfig.websiteUrl} target="_blank" rel="noopener noreferrer">
                            Self-host Ascend
                        </a>
                    </p>
                )}
            </PageTransition>
        </div>
    );
}

export default function LoginForm({ demoConfig }: LoginFormProps) {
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
            <LoginFormInner demoConfig={demoConfig} />
        </Suspense>
    );
}
