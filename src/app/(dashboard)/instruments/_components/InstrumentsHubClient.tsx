'use client';

import { useCallback, useEffect, useRef, type KeyboardEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import EquityCompTab from './EquityCompTab';
import styles from '../page.module.css';

type InstrumentTabId = 'equity-comp' | 'fixed-income' | 'options';

interface TabConfig {
    id: InstrumentTabId;
    label: string;
    shortLabel: string;
}

const TABS: readonly TabConfig[] = [
    { id: 'equity-comp', label: 'Equity Comp (RSU / ESPP / Options)', shortLabel: 'Equity Comp' },
    { id: 'fixed-income', label: 'Fixed-Income Ladder', shortLabel: 'Fixed-Income' },
    { id: 'options', label: 'Options Wheel', shortLabel: 'Options Wheel' },
];

function parseTabParam(raw: string | null): InstrumentTabId {
    if (raw === 'fixed-income' || raw === 'options' || raw === 'equity-comp') {
        return raw;
    }
    return 'equity-comp';
}

export default function InstrumentsHubClient() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const activeTab = parseTabParam(searchParams.get('tab'));
    const tabRefs = useRef<Record<InstrumentTabId, HTMLButtonElement | null>>({
        'equity-comp': null,
        'fixed-income': null,
        options: null,
    });

    const selectTab = useCallback(
        (nextTab: InstrumentTabId) => {
            if (nextTab === activeTab) return;
            const params = new URLSearchParams(searchParams.toString());
            params.set('tab', nextTab);
            router.replace(`/instruments?${params.toString()}`, { scroll: false });
        },
        [activeTab, router, searchParams]
    );

    useEffect(() => {
        const activeEl = tabRefs.current[activeTab];
        if (activeEl && typeof activeEl.scrollIntoView === 'function') {
            activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
    }, [activeTab]);

    const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
        let nextIndex = -1;
        if (event.key === 'ArrowRight') {
            nextIndex = (currentIndex + 1) % TABS.length;
        } else if (event.key === 'ArrowLeft') {
            nextIndex = (currentIndex - 1 + TABS.length) % TABS.length;
        } else if (event.key === 'Home') {
            nextIndex = 0;
        } else if (event.key === 'End') {
            nextIndex = TABS.length - 1;
        }
        if (nextIndex >= 0) {
            event.preventDefault();
            const target = TABS[nextIndex];
            tabRefs.current[target.id]?.focus();
        }
    };

    const pageTitle =
        activeTab === 'fixed-income'
            ? 'Fixed-Income Maturity Ladder'
            : activeTab === 'options'
              ? 'Equity Options Wheel Overlay'
              : 'Employer Equity Compensation Studio';

    const pageSubtitle =
        activeTab === 'fixed-income'
            ? 'Track GICs, Fixed Deposits, T-Bills, Bonds, PPF/EPF, and Sovereign Gold Bonds with accrued interest and maturity rollovers.'
            : activeTab === 'options'
              ? 'Manage Covered Calls and Cash-Secured Puts with annualized wheel yield and CRA/IRS assignment cost-basis folding.'
              : 'Track RSU vesting schedules, ESPP lookback discounts, and ISO/NSO spreads alongside Sell-to-Cover withholding and Concentration Guard risk.';

    return (
        <div className={styles.container}>
            <header className={styles.header}>
                <div className={styles.headerTop}>
                    <div className={styles.titleGroup}>
                        <div className={styles.eyebrowRow}>
                            <span className={styles.eyebrowPill}>
                                <span className={styles.eyebrowDot} aria-hidden="true" />
                                Instruments Hub
                            </span>
                        </div>
                        <h1 className={styles.title}>{pageTitle}</h1>
                        <p className={styles.subtitle}>{pageSubtitle}</p>
                    </div>
                </div>

                <div className={styles.tabBarRow}>
                    <div
                        role="tablist"
                        aria-label="Instruments hub tabs"
                        className={styles.tabList}
                    >
                        {TABS.map((tab, idx) => {
                            const selected = activeTab === tab.id;
                            return (
                                <button
                                    key={tab.id}
                                    ref={(node) => {
                                        tabRefs.current[tab.id] = node;
                                    }}
                                    id={`tab-${tab.id}`}
                                    type="button"
                                    role="tab"
                                    aria-selected={selected}
                                    tabIndex={selected ? 0 : -1}
                                    className={styles.tabBtn}
                                    onClick={() => selectTab(tab.id)}
                                    onKeyDown={(e) => handleTabKeyDown(e, idx)}
                                >
                                    {tab.label}
                                </button>
                            );
                        })}
                    </div>
                </div>
            </header>

            <section
                id="panel-equity-comp"
                role="tabpanel"
                aria-labelledby="tab-equity-comp"
                hidden={activeTab !== 'equity-comp'}
                className={styles.tabPanel}
            >
                {activeTab === 'equity-comp' && <EquityCompTab />}
            </section>

            <section
                id="panel-fixed-income"
                role="tabpanel"
                aria-labelledby="tab-fixed-income"
                hidden={activeTab !== 'fixed-income'}
                tabIndex={activeTab === 'fixed-income' ? 0 : undefined}
                className={styles.tabPanel}
            >
                <div className={styles.placeholderCard}>
                    <span className={`${styles.pillBadge} ${styles.badgePrimary}`}>Coming in Wave 2</span>
                    <h2 className={styles.placeholderTitle}>Fixed-Income Maturity &amp; Coupon Ladder</h2>
                    <p className={styles.placeholderText}>
                        The 12/24/60-month principal and coupon ladder for GICs, Indian FDs, T-Bills, Bonds, PPF/EPF, and Sovereign Gold Bonds with exact day-count accrual and YTM calculations is arriving in the next release wave.
                    </p>
                </div>
            </section>

            <section
                id="panel-options"
                role="tabpanel"
                aria-labelledby="tab-options"
                hidden={activeTab !== 'options'}
                tabIndex={activeTab === 'options' ? 0 : undefined}
                className={styles.tabPanel}
            >
                <div className={styles.placeholderCard}>
                    <span className={`${styles.pillBadge} ${styles.badgePrimary}`}>Coming in Wave 3</span>
                    <h2 className={styles.placeholderTitle}>Equity Options Wheel Overlay</h2>
                    <p className={styles.placeholderText}>
                        Covered Call and Cash-Secured Put tracking with DTE/moneyness monitoring, annualized wheel yield, rolls, and CRA IT-479R / IRS Pub. 550 assignment cost-basis folding is arriving shortly.
                    </p>
                </div>
            </section>
        </div>
    );
}
