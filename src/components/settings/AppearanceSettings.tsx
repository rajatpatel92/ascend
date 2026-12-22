'use client';

import { useState } from 'react';
import {
    MdAdd,
    MdCheck,
    MdContentCopy,
    MdDarkMode,
    MdDeleteOutline,
    MdEdit,
    MdFileUpload,
    MdLightMode,
    MdSettingsBrightness,
} from 'react-icons/md';
import { useTheme } from '@/context/ThemeContext';
import {
    THEME_PRESETS,
    buildResolvedTokens,
    parseImportedCustomTheme,
    serializeCustomThemeForExport,
    type CustomThemeDefinition,
    type ThemeDefinition,
    type ThemeDensity,
    type ThemeFontId,
    type ThemeMotion,
    type ThemeRadius,
} from '@/lib/themes';
import CustomThemeStudio from './CustomThemeStudio';
import { SlidingIndicator } from '@/components/MotionPrimitives';
import styles from './AppearanceSettings.module.css';

type StudioTarget =
    | { kind: 'new'; starter: ThemeDefinition }
    | { kind: 'edit'; existing: CustomThemeDefinition };

const FONT_OPTIONS: Array<{ id: ThemeFontId; label: string; family: string }> = [
    { id: 'sans', label: 'System Sans', family: 'var(--font-sans), Inter, sans-serif' },
    { id: 'serif', label: 'Editorial Serif', family: "Georgia, 'Times New Roman', serif" },
    { id: 'mono', label: 'Financial Mono', family: 'ui-monospace, Menlo, monospace' },
    { id: 'rounded', label: 'Rounded Soft', family: 'ui-rounded, system-ui, sans-serif' },
];

const DENSITY_OPTIONS: Array<{ id: ThemeDensity; label: string }> = [
    { id: 'compact', label: 'Compact' },
    { id: 'comfortable', label: 'Normal' },
    { id: 'spacious', label: 'Relaxed' },
];

const RADIUS_OPTIONS: Array<{ id: ThemeRadius; label: string }> = [
    { id: 'sharp', label: '8px' },
    { id: 'balanced', label: '14px' },
    { id: 'soft', label: '20px' },
];

const MOTION_OPTIONS: Array<{ id: ThemeMotion; label: string }> = [
    { id: 'system', label: 'System' },
    { id: 'standard', label: 'Standard' },
    { id: 'reduced', label: 'Reduced' },
];

export default function AppearanceSettings() {
    const {
        mode,
        systemIsDark,
        preference,
        resolvedThemeId,
        font,
        density,
        radius,
        motion,
        resolvedMotion,
        allThemes,
        setMode,
        setActiveTheme,
        setSystemPair,
        setTypography,
        setDensity,
        setRadius,
        setMotion,
        saveCustomTheme,
        deleteCustomTheme,
    } = useTheme();

    const [studioTarget, setStudioTarget] = useState<StudioTarget | null>(null);
    const [importOpen, setImportOpen] = useState(false);
    const [importText, setImportText] = useState('');
    const [feedback, setFeedback] = useState<{ type: 'info' | 'error'; text: string } | null>(null);

    if (studioTarget) {
        return (
            <CustomThemeStudio
                initialTheme={
                    studioTarget.kind === 'edit' ? studioTarget.existing : studioTarget.starter
                }
                isEditingExisting={studioTarget.kind === 'edit'}
                onBack={() => setStudioTarget(null)}
                onSaved={() => setStudioTarget(null)}
            />
        );
    }

    const lightChoices = allThemes.filter((t) => t.polarity === 'light');
    const darkChoices = allThemes.filter((t) => t.polarity === 'dark');

    const handleImportSubmit = () => {
        const parsed = parseImportedCustomTheme(importText);
        if ('error' in parsed) {
            setFeedback({ type: 'error', text: parsed.error });
            return;
        }
        saveCustomTheme(parsed, true);
        setImportText('');
        setImportOpen(false);
        setFeedback({ type: 'info', text: `Imported and applied "${parsed.name}".` });
    };

    const handleCopyJson = async (themeDef: CustomThemeDefinition) => {
        try {
            await navigator.clipboard.writeText(serializeCustomThemeForExport(themeDef));
            setFeedback({ type: 'info', text: `Copied JSON for "${themeDef.name}".` });
        } catch {
            setFeedback({ type: 'error', text: 'Unable to copy to clipboard.' });
        }
    };

    const renderThemeCard = (item: ThemeDefinition, isCustomCard: boolean) => {
        const isActive = resolvedThemeId === item.id;
        const tok = buildResolvedTokens(item.colors, item.polarity, radius);

        return (
            <article
                key={item.id}
                className={styles.presetCard}
                style={{
                    backgroundColor: tok.cardBg,
                    color: tok.textPrimary,
                    borderColor: isActive ? tok.primary : tok.cardBorder,
                    boxShadow: isActive ? `0 0 0 2px ${tok.primary}` : undefined,
                }}
            >
                <div
                    className={styles.miniMockup}
                    style={{
                        backgroundColor: tok.background,
                        borderColor: tok.cardBorder,
                    }}
                    aria-hidden="true"
                >
                    <div
                        className={styles.miniSidebar}
                        style={{
                            backgroundColor: tok.sidebarBg,
                            borderColor: tok.sidebarBorder,
                        }}
                    >
                        <div className={styles.miniBarActive} style={{ backgroundColor: tok.primary }} />
                        <div
                            className={styles.miniBarMuted}
                            style={{ backgroundColor: tok.textSecondary, opacity: 0.35 }}
                        />
                        <div
                            className={styles.miniBarMuted}
                            style={{ backgroundColor: tok.textSecondary, opacity: 0.25, width: '70%' }}
                        />
                    </div>
                    <div className={styles.miniMain}>
                        <div
                            className={styles.miniHero}
                            style={{
                                background: `linear-gradient(135deg, ${tok.heroStart}, ${tok.heroEnd})`,
                                color: tok.heroText,
                            }}
                        >
                            <span>$142k</span>
                            <span>+12.4%</span>
                        </div>
                        <div className={styles.miniRows}>
                            <div
                                className={styles.miniTile}
                                style={{
                                    backgroundColor: tok.cardBg,
                                    borderColor: tok.cardBorder,
                                }}
                            >
                                <span style={{ color: tok.textSecondary }}>DAY</span>
                                <span style={{ color: tok.positive }}>+1.4%</span>
                            </div>
                            <div
                                className={styles.miniTile}
                                style={{
                                    backgroundColor: tok.cardBg,
                                    borderColor: tok.cardBorder,
                                }}
                            >
                                <span style={{ color: tok.textSecondary }}>LOSS</span>
                                <span style={{ color: tok.negative }}>-0.4%</span>
                            </div>
                        </div>
                    </div>
                </div>

                <div className={styles.presetMeta}>
                    <div className={styles.presetTitleRow}>
                        <span className={styles.presetName}>{item.name}</span>
                        <span
                            className={styles.presetBadge}
                            style={{
                                backgroundColor: tok.primarySoft,
                                color: tok.primaryText,
                            }}
                        >
                            {item.polarity}
                        </span>
                    </div>
                    <span className={styles.presetDesc} style={{ color: tok.textSecondary }}>
                        {item.description}
                    </span>
                </div>

                <div className={styles.cardActions}>
                    <button
                        type="button"
                        className={styles.cardBtnPrimary}
                        style={{
                            backgroundColor: isActive ? tok.primarySoft : tok.primary,
                            color: isActive ? tok.primaryText : tok.onPrimary,
                            borderColor: isActive ? tok.primaryBorder : 'transparent',
                        }}
                        aria-pressed={isActive}
                        onClick={() => setActiveTheme(item.id)}
                    >
                        {isActive && <MdCheck size={14} aria-hidden="true" />}
                        <span>{isActive ? 'Active' : 'Apply'}</span>
                    </button>

                    {!isCustomCard ? (
                        <button
                            type="button"
                            className={styles.cardBtnSecondary}
                            style={{
                                backgroundColor: tok.background,
                                borderColor: tok.cardBorder,
                                color: tok.textPrimary,
                            }}
                            onClick={() => setStudioTarget({ kind: 'new', starter: item })}
                        >
                            <MdEdit size={13} aria-hidden="true" />
                            <span>Customize</span>
                        </button>
                    ) : (
                        <>
                            <button
                                type="button"
                                className={styles.cardBtnSecondary}
                                style={{
                                    backgroundColor: tok.background,
                                    borderColor: tok.cardBorder,
                                    color: tok.textPrimary,
                                }}
                                onClick={() =>
                                    setStudioTarget({
                                        kind: 'edit',
                                        existing: item as CustomThemeDefinition,
                                    })
                                }
                            >
                                <MdEdit size={13} aria-hidden="true" />
                                <span>Edit</span>
                            </button>
                            <button
                                type="button"
                                className={styles.cardBtnSecondary}
                                style={{
                                    backgroundColor: tok.background,
                                    borderColor: tok.cardBorder,
                                    color: tok.textPrimary,
                                }}
                                aria-label={`Copy JSON for ${item.name}`}
                                title="Copy JSON"
                                onClick={() => handleCopyJson(item as CustomThemeDefinition)}
                            >
                                <MdContentCopy size={13} aria-hidden="true" />
                            </button>
                            <button
                                type="button"
                                className={styles.cardBtnSecondary}
                                style={{
                                    backgroundColor: tok.background,
                                    borderColor: tok.cardBorder,
                                    color: tok.negative,
                                }}
                                aria-label={`Delete ${item.name}`}
                                title="Delete theme"
                                onClick={() => deleteCustomTheme(item.id)}
                            >
                                <MdDeleteOutline size={14} aria-hidden="true" />
                            </button>
                        </>
                    )}
                </div>
            </article>
        );
    };

    return (
        <div className={styles.container}>
            <div className={styles.topControlsGrid}>
                {/* Color Mode & System Day/Night Pairing */}
                <section className={styles.sectionCard} aria-label="Color mode">
                <div className={styles.modeBar}>
                    <div>
                        <h2 className={styles.sectionTitle}>Color Mode &amp; System Schedule</h2>
                        <p className={styles.sectionSubtitle}>
                            Choose automatic OS switching with separate Light/Dark presets or pin a fixed mode.
                        </p>
                    </div>

                    <div className={styles.modeGroup} role="group" aria-label="Color mode selector">
                        <button
                            type="button"
                            className={styles.modeBtn}
                            aria-pressed={mode === 'system'}
                            onClick={() => setMode('system')}
                        >
                            <MdSettingsBrightness size={16} aria-hidden="true" />
                            <span>System ({systemIsDark ? 'Dark' : 'Light'})</span>
                        </button>
                        <button
                            type="button"
                            className={styles.modeBtn}
                            aria-pressed={mode === 'light'}
                            onClick={() => setMode('light')}
                        >
                            <MdLightMode size={16} aria-hidden="true" />
                            <span>Light</span>
                        </button>
                        <button
                            type="button"
                            className={styles.modeBtn}
                            aria-pressed={mode === 'dark'}
                            onClick={() => setMode('dark')}
                        >
                            <MdDarkMode size={16} aria-hidden="true" />
                            <span>Dark</span>
                        </button>
                    </div>
                </div>

                <div className={`${styles.pairRow} ${mode !== 'system' ? styles.pairDisabled : ''}`}>
                    <label className={styles.pairLabel}>
                        <span>Daytime (System Light) Preset</span>
                        <select
                            className={styles.pairSelect}
                            disabled={mode !== 'system'}
                            value={preference.lightPresetId}
                            onChange={(e) => setSystemPair(e.target.value, preference.darkPresetId)}
                        >
                            {lightChoices.map((t) => (
                                <option key={t.id} value={t.id}>
                                    {t.name}
                                </option>
                            ))}
                        </select>
                    </label>

                    <label className={styles.pairLabel}>
                        <span>Nighttime (System Dark) Preset</span>
                        <select
                            className={styles.pairSelect}
                            disabled={mode !== 'system'}
                            value={preference.darkPresetId}
                            onChange={(e) => setSystemPair(preference.lightPresetId, e.target.value)}
                        >
                            {darkChoices.map((t) => (
                                <option key={t.id} value={t.id}>
                                    {t.name}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>
            </section>

            {/* Typography, Density, Shape & Motion */}
            <section className={styles.sectionCard} aria-label="Typography, density, shape, and motion">
                <div>
                    <h2 className={styles.sectionTitle}>Typography, Density &amp; Motion</h2>
                    <p className={styles.sectionSubtitle}>
                        Applies globally across dashboards, tables, and mobile PWA views.
                    </p>
                </div>

                <div className={styles.prefGrid}>
                    <div className={styles.prefBlock}>
                        <span className={styles.prefLabel}>Typography</span>
                        <div className={styles.fontChips} role="group" aria-label="Font family">
                            {FONT_OPTIONS.map((f) => (
                                <button
                                    key={f.id}
                                    type="button"
                                    className={styles.fontChip}
                                    style={{ fontFamily: f.family }}
                                    aria-pressed={font === f.id}
                                    onClick={() => setTypography(f.id)}
                                >
                                    {f.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className={styles.prefBlock}>
                        <span className={styles.prefLabel}>UI Density</span>
                        <div className={styles.segThree} role="group" aria-label="UI Density">
                            {DENSITY_OPTIONS.map((d) => (
                                <button
                                    key={d.id}
                                    type="button"
                                    className={styles.segBtn}
                                    aria-pressed={density === d.id}
                                    onClick={() => setDensity(d.id)}
                                >
                                    {density === d.id && (
                                        <SlidingIndicator
                                            layoutId="appearance-density"
                                            className={styles.segPillBg}
                                        />
                                    )}
                                    <span className={styles.segLabel}>{d.label}</span>
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className={styles.prefBlock}>
                        <span className={styles.prefLabel}>Corner Radius</span>
                        <div className={styles.segThree} role="group" aria-label="Corner radius">
                            {RADIUS_OPTIONS.map((r) => (
                                <button
                                    key={r.id}
                                    type="button"
                                    className={styles.segBtn}
                                    aria-pressed={radius === r.id}
                                    onClick={() => setRadius(r.id)}
                                >
                                    {radius === r.id && (
                                        <SlidingIndicator
                                            layoutId="appearance-radius"
                                            className={styles.segPillBg}
                                        />
                                    )}
                                    <span className={styles.segLabel}>{r.label}</span>
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className={styles.prefBlock}>
                        <span className={styles.prefLabel}>Motion</span>
                        <div className={styles.segThree} role="group" aria-label="Motion preference">
                            {MOTION_OPTIONS.map((m) => (
                                <button
                                    key={m.id}
                                    type="button"
                                    className={styles.segBtn}
                                    aria-pressed={motion === m.id}
                                    onClick={() => setMotion(m.id)}
                                >
                                    {motion === m.id && (
                                        <SlidingIndicator
                                            layoutId="appearance-motion"
                                            className={styles.segPillBg}
                                        />
                                    )}
                                    <span className={styles.segLabel}>{m.label}</span>
                                </button>
                            ))}
                        </div>
                        {motion === 'system' && (
                            <span className={styles.prefHint}>
                                Following OS preference ({resolvedMotion})
                            </span>
                        )}
                    </div>
                </div>
            </section>
            </div>

            {/* Pre-Configured Themes */}
            <section className={styles.sectionCard} aria-label="Pre-configured themes">
                <div className={styles.sectionHeader}>
                    <div>
                        <h2 className={styles.sectionTitle}>Pre-Configured Themes</h2>
                        <p className={styles.sectionSubtitle}>
                            Curated WCAG AA finance palettes ready for one-click switching.
                        </p>
                    </div>
                    <button
                        type="button"
                        className={styles.primaryBtn}
                        onClick={() => setStudioTarget({ kind: 'new', starter: THEME_PRESETS[2] })}
                    >
                        <MdAdd size={17} aria-hidden="true" />
                        <span>Create Custom Theme</span>
                    </button>
                </div>

                <div className={styles.presetGrid}>
                    {THEME_PRESETS.map((preset) => renderThemeCard(preset, false))}
                </div>
            </section>

            {/* Saved Custom Themes */}
            <section className={styles.sectionCard} aria-label="Saved custom themes">
                <div className={styles.sectionHeader}>
                    <div>
                        <h2 className={styles.sectionTitle}>
                            My Custom Themes ({preference.customThemes.length})
                        </h2>
                        <p className={styles.sectionSubtitle}>
                            Synced across desktop and mobile PWA when signed in.
                        </p>
                    </div>
                    <div className={styles.headerActions}>
                        <button
                            type="button"
                            className={styles.secondaryBtn}
                            onClick={() => {
                                setImportOpen((prev) => !prev);
                                setFeedback(null);
                            }}
                        >
                            <MdFileUpload size={16} aria-hidden="true" />
                            <span>Import JSON</span>
                        </button>
                    </div>
                </div>

                {feedback && (
                    <div
                        className={
                            feedback.type === 'error' ? styles.feedbackError : styles.feedbackInfo
                        }
                        role="status"
                    >
                        {feedback.text}
                    </div>
                )}

                {importOpen && (
                    <div className={styles.importBox}>
                        <textarea
                            className={styles.importTextarea}
                            placeholder='Paste exported Ascend theme JSON here...'
                            value={importText}
                            onChange={(e) => setImportText(e.target.value)}
                            aria-label="Custom theme JSON"
                        />
                        <div className={styles.headerActions}>
                            <button
                                type="button"
                                className={styles.primaryBtn}
                                onClick={handleImportSubmit}
                            >
                                Validate &amp; Import
                            </button>
                            <button
                                type="button"
                                className={styles.secondaryBtn}
                                onClick={() => setImportOpen(false)}
                            >
                                Cancel
                            </button>
                        </div>
                    </div>
                )}

                {preference.customThemes.length === 0 ? (
                    <div className={styles.emptyCustom}>
                        No custom themes yet. Click <strong>Customize</strong> on any preset above or{' '}
                        <strong>Create Custom Theme</strong> to design your own.
                    </div>
                ) : (
                    <div className={styles.presetGrid}>
                        {preference.customThemes.map((custom) => renderThemeCard(custom, true))}
                    </div>
                )}
            </section>
        </div>
    );
}
