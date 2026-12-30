'use client';

import Link from 'next/link';
import { useSession } from 'next-auth/react';
import styles from './page.module.css';
import { useTheme } from '@/context/ThemeContext';
import { useDate, type DateFormat } from '@/context/DateContext';
import { useCurrency } from '@/context/CurrencyContext';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import { getAppVersionInfo } from '@/lib/app-version';
import { getVisibleSettingsSections } from '@/lib/settings-nav';
import {
    MdArrowForward,
    MdDarkMode,
    MdLightMode,
    MdPalette,
    MdSettingsBrightness,
} from 'react-icons/md';

interface SessionUser {
    role?: string;
}

export default function SettingsHubPage() {
    const { data: session } = useSession();
    const role = (session?.user as SessionUser | undefined)?.role || 'VIEWER';
    const { theme, mode, resolvedThemeName, setMode } = useTheme();
    const { dateFormat, setDateFormat, formatDate } = useDate();
    const { currency, setCurrency, format } = useCurrency();

    const sampleDatePreview = formatDate(new Date());
    const sampleCurrencyPreview = format(12345.67);
    const appVersion = getAppVersionInfo();
    const directoryItems = getVisibleSettingsSections(role).filter((s) => s.id !== 'general');

    return (
        <div className={styles.stack}>
            <section className={styles.rowListCard} aria-label="General preferences">
                <div className={styles.rowListCardHeader}>
                    <div className={styles.cardTitleGroup}>
                        <h2 className={styles.cardTitle}>Workspace Preferences</h2>
                        <p className={styles.cardSubheading}>
                            Display formatting, color mode, and default reporting units.
                        </p>
                    </div>
                    <Link href="/settings/appearance" className={styles.studioLinkBtn}>
                        <MdPalette size={15} aria-hidden="true" />
                        <span>Themes &amp; Studio</span>
                    </Link>
                </div>

                <div className={styles.rowItem}>
                    <div className={styles.rowLabelCol}>
                        <span className={styles.rowTitle}>Color Mode</span>
                        <span className={styles.rowHint}>
                            Active theme: <span className={styles.rowPreviewValue}>{resolvedThemeName}</span>
                            {' · '}
                            {mode === 'system' ? `Following System (${theme})` : `${mode} mode`}
                        </span>
                    </div>
                    <div className={styles.appearanceControls}>
                        <div
                            className={`${styles.rowToggle} ${styles.rowToggleThree}`}
                            role="group"
                            aria-label="Color mode"
                        >
                            <button
                                type="button"
                                className={styles.modeBtn}
                                aria-pressed={mode === 'system'}
                                onClick={() => setMode('system')}
                            >
                                <MdSettingsBrightness size={15} aria-hidden="true" />
                                System
                            </button>
                            <button
                                type="button"
                                className={styles.modeBtn}
                                aria-pressed={mode === 'light'}
                                onClick={() => setMode('light')}
                            >
                                <MdLightMode size={15} aria-hidden="true" />
                                Light
                            </button>
                            <button
                                type="button"
                                className={styles.modeBtn}
                                aria-pressed={mode === 'dark'}
                                onClick={() => setMode('dark')}
                            >
                                <MdDarkMode size={15} aria-hidden="true" />
                                Dark
                            </button>
                        </div>
                    </div>
                </div>

                <div className={styles.rowItem}>
                    <div className={styles.rowLabelCol}>
                        <label htmlFor="dateFormatSelect" className={styles.rowTitle}>
                            Date Format
                        </label>
                        <span className={styles.rowHint}>
                            Preview: <span className={styles.rowPreviewValue}>{sampleDatePreview}</span>
                        </span>
                    </div>
                    <div className={styles.rowControl}>
                        <select
                            id="dateFormatSelect"
                            value={dateFormat}
                            onChange={(e) => setDateFormat(e.target.value as DateFormat)}
                            className={styles.rowSelect}
                        >
                            <option value="MM/DD/YYYY">MM/DD/YYYY (US)</option>
                            <option value="DD/MM/YYYY">DD/MM/YYYY (UK / India)</option>
                            <option value="YYYY-MM-DD">YYYY-MM-DD (ISO)</option>
                            <option value="MMM DD, YYYY">MMM DD, YYYY (Medium)</option>
                        </select>
                    </div>
                </div>

                <div className={styles.rowItem}>
                    <div className={styles.rowLabelCol}>
                        <label htmlFor="defaultCurrencySelect" className={styles.rowTitle}>
                            Default Display Currency
                        </label>
                        <span className={styles.rowHint}>
                            Preview: <span className={styles.rowPreviewValue}>{sampleCurrencyPreview}</span>
                        </span>
                    </div>
                    <div className={styles.rowControl}>
                        <select
                            id="defaultCurrencySelect"
                            value={currency}
                            onChange={(e) => setCurrency(e.target.value)}
                            className={styles.rowSelect}
                        >
                            {SUPPORTED_CURRENCIES.map((c) => (
                                <option key={c.code} value={c.code}>
                                    {c.code} ({c.symbol}) · {c.name}
                                </option>
                            ))}
                        </select>
                    </div>
                </div>

                <div className={styles.rowItem}>
                    <div className={styles.rowLabelCol}>
                        <span className={styles.rowTitle}>Application Version</span>
                        <span className={styles.rowHint}>
                            {appVersion.channel === 'latest'
                                ? 'Bleeding-edge build from main'
                                : appVersion.channel === 'stable'
                                    ? 'Stable tagged release'
                                    : 'Current Ascend build'}
                        </span>
                    </div>
                    <div className={styles.rowControl}>
                        <span className={styles.rowPreviewValue}>{appVersion.displayLabel}</span>
                    </div>
                </div>
            </section>

            <section className={styles.card} aria-label="Settings directory">
                <div className={styles.cardHeader}>
                    <div className={styles.cardTitleGroup}>
                        <h2 className={styles.cardTitle}>Configuration Directory</h2>
                        <p className={styles.cardSubheading}>
                            Organized by Workspace, Portfolio &amp; Tax, and Administration for faster navigation.
                        </p>
                    </div>
                </div>
                <div className={styles.settingsDirectoryGrid}>
                    {directoryItems.map((item) => (
                        <Link key={item.id} href={item.href} className={styles.directoryTile}>
                            <div className={styles.directoryTileTop}>
                                <span className={styles.directoryGroupTag}>{item.groupLabel}</span>
                                <MdArrowForward size={15} className={styles.directoryArrow} aria-hidden="true" />
                            </div>
                            <span className={styles.directoryTitle}>{item.name}</span>
                            <span className={styles.directoryDesc}>{item.description}</span>
                        </Link>
                    ))}
                </div>
            </section>
        </div>
    );
}
