'use client';

import { useState } from 'react';
import { useSession } from 'next-auth/react';
import { MdClose } from 'react-icons/md';
import { CollapsibleBanner } from '@/components/MotionPrimitives';
import BenchmarkSettings from '@/components/settings/BenchmarkSettings';
import TaxProxyPairsCard from './_components/TaxProxyPairsCard';
import MerOverridesCard from './_components/MerOverridesCard';
import styles from '../page.module.css';

interface SessionUser {
    role?: string;
}

type TaxSettingsTab = 'proxies' | 'benchmarks' | 'fees';

export default function TaxAndBenchmarksSettingsPage() {
    const { data: session } = useSession();
    const role = (session?.user as SessionUser | undefined)?.role || 'VIEWER';
    const [activeTab, setActiveTab] = useState<TaxSettingsTab>('proxies');
    const [errorBanner, setErrorBanner] = useState<string | null>(null);
    const [successBanner, setSuccessBanner] = useState<string | null>(null);

    if (role === 'VIEWER') {
        return (
            <section className={styles.card}>
                <div className={styles.emptyState}>
                    Only Admin or Editor accounts can configure tax proxy pairs, custom benchmarks, and fund MER overrides.
                </div>
            </section>
        );
    }

    return (
        <div className={styles.stack}>
            <CollapsibleBanner isVisible={Boolean(errorBanner)}>
                <div role="alert" className={styles.errorBanner}>
                    <span>{errorBanner}</span>
                    <button
                        type="button"
                        className={styles.iconDismissBtn}
                        onClick={() => setErrorBanner(null)}
                        aria-label="Dismiss error"
                    >
                        <MdClose size={18} aria-hidden="true" />
                    </button>
                </div>
            </CollapsibleBanner>

            <CollapsibleBanner isVisible={Boolean(successBanner)}>
                <div role="status" className={styles.successBanner}>
                    <span>{successBanner}</span>
                    <button
                        type="button"
                        className={styles.iconDismissBtn}
                        onClick={() => setSuccessBanner(null)}
                        aria-label="Dismiss notification"
                    >
                        <MdClose size={18} aria-hidden="true" />
                    </button>
                </div>
            </CollapsibleBanner>

            <nav className={styles.subTabBar} role="tablist" aria-label="Tax and benchmark settings tabs">
                <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'proxies'}
                    className={`${styles.subTabBtn} ${activeTab === 'proxies' ? styles.subTabBtnActive : ''}`}
                    onClick={() => setActiveTab('proxies')}
                >
                    TLH Proxy Pairs
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'benchmarks'}
                    className={`${styles.subTabBtn} ${activeTab === 'benchmarks' ? styles.subTabBtnActive : ''}`}
                    onClick={() => setActiveTab('benchmarks')}
                >
                    Benchmarks &amp; Blends
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'fees'}
                    className={`${styles.subTabBtn} ${activeTab === 'fees' ? styles.subTabBtnActive : ''}`}
                    onClick={() => setActiveTab('fees')}
                >
                    Fund MER Overrides
                </button>
            </nav>

            {activeTab === 'proxies' && (
                <TaxProxyPairsCard
                    onSuccess={(msg) => setSuccessBanner(msg)}
                    onError={(msg) => setErrorBanner(msg)}
                />
            )}

            {activeTab === 'benchmarks' && <BenchmarkSettings />}

            {activeTab === 'fees' && (
                <MerOverridesCard
                    onSuccess={(msg) => setSuccessBanner(msg)}
                    onError={(msg) => setErrorBanner(msg)}
                />
            )}
        </div>
    );
}
