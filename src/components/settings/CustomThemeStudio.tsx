'use client';

import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
    MdArrowBack,
    MdAutoFixHigh,
    MdCheckCircle,
    MdContentCopy,
    MdRestartAlt,
    MdSave,
    MdWarning,
} from 'react-icons/md';
import { useTheme } from '@/context/ThemeContext';
import {
    THEME_PRESETS,
    auditThemeContrast,
    autoFixThemeColors,
    buildResolvedTokens,
    deriveColorsFromCoreInput,
    normalizeHex,
    relativeLuminance,
    serializeCustomThemeForExport,
    tokensToCssVars,
    type CustomThemeDefinition,
    type ThemeDefinition,
    type ThemeDensity,
    type ThemeFontId,
    type ThemePolarity,
    type ThemeRadius,
} from '@/lib/themes';
import { computeChoroplethShade } from '@/lib/world-map';
import styles from './CustomThemeStudio.module.css';

interface CustomThemeStudioProps {
    initialTheme?: ThemeDefinition;
    isEditingExisting?: boolean;
    onBack: () => void;
    onSaved?: (saved: CustomThemeDefinition) => void;
}

const FONT_CHOICES: Array<{ id: ThemeFontId; label: string; desc: string; stack: string }> = [
    {
        id: 'sans',
        label: 'System Sans',
        desc: 'Clean & neutral',
        stack: 'var(--font-sans), Inter, -apple-system, BlinkMacSystemFont, sans-serif',
    },
    {
        id: 'serif',
        label: 'Editorial Serif',
        desc: 'Classic private bank',
        stack: "Georgia, 'Iowan Old Style', 'Times New Roman', serif",
    },
    {
        id: 'mono',
        label: 'Financial Mono',
        desc: 'Crisp terminal grid',
        stack: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
    },
    {
        id: 'rounded',
        label: 'Rounded Soft',
        desc: 'Friendly & modern',
        stack: "ui-rounded, 'SF Pro Rounded', system-ui, sans-serif",
    },
];

const DENSITY_CHOICES: Array<{ id: ThemeDensity; label: string }> = [
    { id: 'compact', label: 'Compact' },
    { id: 'comfortable', label: 'Normal' },
    { id: 'spacious', label: 'Relaxed' },
];

const RADIUS_CHOICES: Array<{ id: ThemeRadius; label: string }> = [
    { id: 'sharp', label: 'Sharp 8px' },
    { id: 'balanced', label: 'Norm 14px' },
    { id: 'soft', label: 'Soft 20px' },
];

interface DraftState {
    id: string;
    name: string;
    polarity: ThemePolarity;
    primary: string;
    background: string;
    cardBg: string;
    sidebarBg: string;
    heroEnd: string;
    positive: string;
    negative: string;
    font: ThemeFontId;
    density: ThemeDensity;
    radius: ThemeRadius;
}

function makeDraftFromTheme(
    source: ThemeDefinition,
    preserveId: boolean,
    fallbackFont: ThemeFontId,
    fallbackDensity: ThemeDensity,
    fallbackRadius: ThemeRadius,
): DraftState {
    return {
        id: preserveId && !source.isPreset ? source.id : `custom-${Date.now().toString(36)}`,
        name: preserveId && !source.isPreset ? source.name : `Custom ${source.name}`,
        polarity: source.polarity,
        primary: source.colors.primary,
        background: source.colors.background,
        cardBg: source.colors.cardBg,
        sidebarBg: source.colors.sidebarBg,
        heroEnd: source.colors.heroEnd,
        positive: source.colors.positive,
        negative: source.colors.negative,
        font: source.font ?? fallbackFont,
        density: source.density ?? fallbackDensity,
        radius: source.radius ?? fallbackRadius,
    };
}

interface ColorSlotRowProps {
    label: string;
    hint: string;
    value: string;
    onChange: (hex: string) => void;
}

function ColorSlotRow({ label, hint, value, onChange }: ColorSlotRowProps) {
    const [textVal, setTextVal] = useState(value);
    const [prevPropValue, setPrevPropValue] = useState(value);

    if (prevPropValue !== value) {
        setPrevPropValue(value);
        setTextVal(value);
    }

    return (
        <div className={styles.slotRow}>
            <div className={styles.slotMeta}>
                <span className={styles.slotName}>{label}</span>
                <span className={styles.slotHint}>{hint}</span>
            </div>
            <div className={styles.pickerGroup}>
                <input
                    type="color"
                    className={styles.colorSwatchInput}
                    value={value}
                    aria-label={`${label} color picker`}
                    onChange={(e) => {
                        setTextVal(e.target.value);
                        onChange(e.target.value);
                    }}
                />
                <input
                    type="text"
                    className={styles.hexInput}
                    value={textVal}
                    maxLength={7}
                    aria-label={`${label} hex value`}
                    onChange={(e) => {
                        const raw = e.target.value;
                        setTextVal(raw);
                        const norm = normalizeHex(raw);
                        if (norm) onChange(norm);
                    }}
                    onBlur={() => {
                        const norm = normalizeHex(textVal);
                        setTextVal(norm ?? value);
                    }}
                />
            </div>
        </div>
    );
}

export default function CustomThemeStudio({
    initialTheme,
    isEditingExisting = false,
    onBack,
    onSaved,
}: CustomThemeStudioProps) {
    const { font, density, radius, motion, saveCustomTheme, applyPreviewTheme } = useTheme();
    const starter = initialTheme ?? THEME_PRESETS[2];

    const [draft, setDraft] = useState<DraftState>(() =>
        makeDraftFromTheme(starter, isEditingExisting, font, density, radius),
    );
    const [previewFullApp, setPreviewFullApp] = useState(false);
    const [feedback, setFeedback] = useState<string | null>(null);

    const derivedColors = useMemo(
        () =>
            deriveColorsFromCoreInput({
                polarity: draft.polarity,
                primary: draft.primary,
                background: draft.background,
                cardBg: draft.cardBg,
                sidebarBg: draft.sidebarBg,
                heroEnd: draft.heroEnd,
                positive: draft.positive,
                negative: draft.negative,
            }),
        [draft],
    );

    const previewTokens = useMemo(
        () => buildResolvedTokens(derivedColors, draft.polarity, draft.radius),
        [derivedColors, draft.polarity, draft.radius],
    );

    const contrastChecks = useMemo(() => auditThemeContrast(previewTokens), [previewTokens]);

    const previewStyle = useMemo(() => {
        const cssVars = tokensToCssVars({
            polarity: draft.polarity,
            themeId: draft.id,
            themeName: draft.name,
            isCustom: true,
            tokens: previewTokens,
            font: draft.font,
            density: draft.density,
            radius: draft.radius,
            motion,
        });
        const selectedFont = FONT_CHOICES.find((f) => f.id === draft.font) ?? FONT_CHOICES[0];
        return {
            ...cssVars,
            '--font-active-body': selectedFont.stack,
            '--font-active-display': selectedFont.stack,
        } as CSSProperties;
    }, [draft, previewTokens, motion]);

    useEffect(() => {
        if (!previewFullApp) {
            applyPreviewTheme(null);
            return;
        }
        applyPreviewTheme({
            theme: {
                id: draft.id,
                name: draft.name || 'Custom Theme',
                description: 'Studio live preview',
                polarity: draft.polarity,
                isPreset: false,
                colors: derivedColors,
            },
            font: draft.font,
            density: draft.density,
            radius: draft.radius,
        });
        return () => applyPreviewTheme(null);
    }, [previewFullApp, draft, derivedColors, applyPreviewTheme]);

    const handlePolaritySwitch = (nextPolarity: ThemePolarity) => {
        setDraft((prev) => {
            if (prev.polarity === nextPolarity) return prev;
            const bgLum = relativeLuminance(prev.background);
            if (nextPolarity === 'light' && bgLum < 0.3) {
                return {
                    ...prev,
                    polarity: nextPolarity,
                    background: '#f8fafc',
                    cardBg: '#ffffff',
                    sidebarBg: '#f1f5f9',
                };
            }
            if (nextPolarity === 'dark' && bgLum > 0.3) {
                return {
                    ...prev,
                    polarity: nextPolarity,
                    background: '#09090b',
                    cardBg: '#121215',
                    sidebarBg: '#050506',
                };
            }
            return { ...prev, polarity: nextPolarity };
        });
    };

    const handleAutoFix = () => {
        const fixed = autoFixThemeColors(derivedColors, draft.polarity);
        setDraft((prev) => ({
            ...prev,
            primary: fixed.primary,
            background: fixed.background,
            cardBg: fixed.cardBg,
            sidebarBg: fixed.sidebarBg,
        }));
        setFeedback('Adjusted low-contrast surfaces to pass WCAG 2.1 AA thresholds.');
    };

    const buildCustomThemeObject = (): CustomThemeDefinition => ({
        id: draft.id,
        name: draft.name.trim() || 'Custom Theme',
        description: `${draft.polarity === 'dark' ? 'Dark' : 'Light'} custom studio theme`,
        polarity: draft.polarity,
        isPreset: false,
        colors: derivedColors,
        font: draft.font,
        density: draft.density,
        radius: draft.radius,
        updatedAt: Date.now(),
    });

    const handleSave = () => {
        const saved = buildCustomThemeObject();
        applyPreviewTheme(null);
        saveCustomTheme(saved, true);
        setFeedback(`Saved and applied "${saved.name}".`);
        onSaved?.(saved);
    };

    const handleExport = async () => {
        const json = serializeCustomThemeForExport(buildCustomThemeObject());
        try {
            await navigator.clipboard.writeText(json);
            setFeedback(`Copied JSON for "${draft.name || 'Custom Theme'}" to clipboard.`);
        } catch {
            setFeedback('Clipboard access blocked. Save the theme to export from your library.');
        }
    };

    const handleReset = () => {
        setDraft(makeDraftFromTheme(starter, isEditingExisting, font, density, radius));
        setFeedback('Reset colors to starting point.');
    };

    const mapHigh = computeChoroplethShade(
        100,
        100,
        draft.polarity === 'dark',
        derivedColors.primary,
        derivedColors.cardBg,
    );
    const mapMid = computeChoroplethShade(
        45,
        100,
        draft.polarity === 'dark',
        derivedColors.primary,
        derivedColors.cardBg,
    );
    const mapLow = computeChoroplethShade(
        10,
        100,
        draft.polarity === 'dark',
        derivedColors.primary,
        derivedColors.cardBg,
    );

    return (
        <div className={styles.studioRoot}>
            <div className={styles.topBar}>
                <button type="button" className={styles.backBtn} onClick={onBack}>
                    <MdArrowBack size={16} aria-hidden="true" />
                    <span>Back to Gallery</span>
                </button>

                <label className={styles.fullPreviewToggle}>
                    <input
                        type="checkbox"
                        checked={previewFullApp}
                        onChange={(e) => setPreviewFullApp(e.target.checked)}
                    />
                    <span>Preview live across entire app</span>
                </label>
            </div>

            <div className={styles.splitGrid}>
                {/* Left Controls */}
                <section className={styles.controlsCard} aria-label="Custom theme controls">
                    <div className={styles.sectionHeader}>
                        <h2 className={styles.sectionTitle}>Theme Studio</h2>
                        <select
                            aria-label="Start from preset"
                            className={styles.starterSelect}
                            defaultValue=""
                            onChange={(e) => {
                                const preset = THEME_PRESETS.find((p) => p.id === e.target.value);
                                if (preset) {
                                    setDraft((prev) => ({
                                        ...makeDraftFromTheme(
                                            preset,
                                            false,
                                            prev.font,
                                            prev.density,
                                            prev.radius,
                                        ),
                                        id: prev.id,
                                        name: isEditingExisting ? prev.name : `Custom ${preset.name}`,
                                    }));
                                }
                            }}
                        >
                            <option value="">Load starter preset...</option>
                            {THEME_PRESETS.map((p) => (
                                <option key={p.id} value={p.id}>
                                    {p.name}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className={styles.twoCol}>
                        <label className={styles.fieldGroup}>
                            <span className={styles.fieldLabel}>Theme Name</span>
                            <input
                                type="text"
                                className={styles.textInput}
                                value={draft.name}
                                maxLength={40}
                                onChange={(e) =>
                                    setDraft((prev) => ({ ...prev, name: e.target.value }))
                                }
                            />
                        </label>

                        <div className={styles.fieldGroup}>
                            <span className={styles.fieldLabel}>Base Polarity</span>
                            <div className={styles.segmentedTwo} role="group" aria-label="Base polarity">
                                <button
                                    type="button"
                                    className={styles.segBtn}
                                    aria-pressed={draft.polarity === 'light'}
                                    onClick={() => handlePolaritySwitch('light')}
                                >
                                    Light
                                </button>
                                <button
                                    type="button"
                                    className={styles.segBtn}
                                    aria-pressed={draft.polarity === 'dark'}
                                    onClick={() => handlePolaritySwitch('dark')}
                                >
                                    Dark
                                </button>
                            </div>
                        </div>
                    </div>

                    <div className={styles.fieldGroup}>
                        <span className={styles.fieldLabel}>Core Palette (5 Slots)</span>
                        <div className={styles.slotList}>
                            <ColorSlotRow
                                label="Primary Accent"
                                hint="Buttons, active nav, charts & geo map"
                                value={draft.primary}
                                onChange={(v) => setDraft((prev) => ({ ...prev, primary: v }))}
                            />
                            <ColorSlotRow
                                label="Canvas Background"
                                hint="Page backdrop & mobile status bar"
                                value={draft.background}
                                onChange={(v) => setDraft((prev) => ({ ...prev, background: v }))}
                            />
                            <ColorSlotRow
                                label="Card Surface"
                                hint="KPI tiles, modals & tables"
                                value={draft.cardBg}
                                onChange={(v) => setDraft((prev) => ({ ...prev, cardBg: v }))}
                            />
                            <ColorSlotRow
                                label="Sidebar & Mobile Bar"
                                hint="Navigation chrome & drawers"
                                value={draft.sidebarBg}
                                onChange={(v) => setDraft((prev) => ({ ...prev, sidebarBg: v }))}
                            />
                            <ColorSlotRow
                                label="Hero Gradient End"
                                hint="Blends from Primary on Net Worth hero"
                                value={draft.heroEnd}
                                onChange={(v) => setDraft((prev) => ({ ...prev, heroEnd: v }))}
                            />
                        </div>
                    </div>

                    <div className={styles.fieldGroup}>
                        <span className={styles.fieldLabel}>Typography</span>
                        <div className={styles.fontGrid}>
                            {FONT_CHOICES.map((f) => {
                                const active = draft.font === f.id;
                                return (
                                    <button
                                        key={f.id}
                                        type="button"
                                        className={`${styles.fontBtn} ${active ? styles.fontBtnActive : ''}`}
                                        style={{ fontFamily: f.stack }}
                                        aria-pressed={active}
                                        onClick={() =>
                                            setDraft((prev) => ({ ...prev, font: f.id }))
                                        }
                                    >
                                        <span className={styles.fontTitle}>{f.label}</span>
                                        <span className={styles.fontSub}>{f.desc}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <div className={styles.twoCol}>
                        <div className={styles.fieldGroup}>
                            <span className={styles.fieldLabel}>UI Density</span>
                            <div className={styles.segmentedThree} role="group" aria-label="UI Density">
                                {DENSITY_CHOICES.map((d) => (
                                    <button
                                        key={d.id}
                                        type="button"
                                        className={styles.segBtn}
                                        aria-pressed={draft.density === d.id}
                                        onClick={() =>
                                            setDraft((prev) => ({ ...prev, density: d.id }))
                                        }
                                    >
                                        {d.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div className={styles.fieldGroup}>
                            <span className={styles.fieldLabel}>Corner Radius</span>
                            <div className={styles.segmentedThree} role="group" aria-label="Corner radius">
                                {RADIUS_CHOICES.map((r) => (
                                    <button
                                        key={r.id}
                                        type="button"
                                        className={styles.segBtn}
                                        aria-pressed={draft.radius === r.id}
                                        onClick={() =>
                                            setDraft((prev) => ({ ...prev, radius: r.id }))
                                        }
                                    >
                                        {r.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    </div>

                    <details className={styles.advancedBox}>
                        <summary className={styles.advancedSummary}>
                            Advanced: Gain / Loss Semantic Colors
                        </summary>
                        <div className={styles.advancedBody}>
                            <ColorSlotRow
                                label="Gain / Positive"
                                hint="Positive returns & buy badges"
                                value={draft.positive}
                                onChange={(v) => setDraft((prev) => ({ ...prev, positive: v }))}
                            />
                            <ColorSlotRow
                                label="Loss / Negative"
                                hint="Drawdowns & sell badges"
                                value={draft.negative}
                                onChange={(v) => setDraft((prev) => ({ ...prev, negative: v }))}
                            />
                            <button
                                type="button"
                                className={styles.secondaryBtn}
                                onClick={() =>
                                    setDraft((prev) => ({
                                        ...prev,
                                        positive: prev.polarity === 'dark' ? '#38bdf8' : '#0284c7',
                                        negative: prev.polarity === 'dark' ? '#fb923c' : '#ea580c',
                                    }))
                                }
                            >
                                Apply Colorblind-Safe Gain/Loss (Blue / Orange)
                            </button>
                        </div>
                    </details>

                    {feedback && <div className={styles.feedbackBanner}>{feedback}</div>}

                    <div className={styles.actionsRow}>
                        <button type="button" className={styles.secondaryBtn} onClick={handleReset}>
                            <MdRestartAlt size={16} aria-hidden="true" />
                            <span>Reset</span>
                        </button>
                        <div className={styles.actionGroupRight}>
                            <button
                                type="button"
                                className={styles.secondaryBtn}
                                onClick={handleExport}
                            >
                                <MdContentCopy size={15} aria-hidden="true" />
                                <span>Copy JSON</span>
                            </button>
                            <button
                                type="button"
                                className={styles.primaryBtn}
                                onClick={handleSave}
                            >
                                <MdSave size={16} aria-hidden="true" />
                                <span>Save &amp; Apply</span>
                            </button>
                        </div>
                    </div>
                </section>

                {/* Right: Isolated Live Dashboard Preview + WCAG Guard */}
                <div className={styles.rightColumn}>
                    <div
                        className={styles.previewShell}
                        style={previewStyle}
                        data-theme={draft.polarity}
                        data-density={draft.density}
                        aria-label="Live custom theme preview"
                    >
                        <div className={styles.previewLayout}>
                            <aside className={styles.previewSidebar}>
                                <div>
                                    <div className={styles.previewBrand}>
                                        <span
                                            style={{
                                                display: 'inline-block',
                                                width: 14,
                                                height: 14,
                                                borderRadius: 4,
                                                background: `linear-gradient(135deg, ${derivedColors.primary}, ${derivedColors.positive})`,
                                            }}
                                        />
                                        <span>Ascend</span>
                                    </div>
                                    <div className={styles.previewNav} style={{ marginTop: 12 }}>
                                        <div className={styles.previewNavActive}>Overview</div>
                                        <div className={styles.previewNavItem}>Activities</div>
                                        <div className={styles.previewNavItem}>Rebalancer</div>
                                        <div className={styles.previewNavItem}>FIRE</div>
                                    </div>
                                </div>
                                <div
                                    style={{
                                        fontSize: '0.72rem',
                                        padding: '0.35rem 0.5rem',
                                        borderRadius: 6,
                                        background: previewTokens.cardBg,
                                        border: `1px solid ${previewTokens.cardBorder}`,
                                        whiteSpace: 'nowrap',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                    }}
                                >
                                    {draft.name || 'Custom Theme'}
                                </div>
                            </aside>

                            <div className={styles.previewMain}>
                                <div className={styles.previewHeader}>
                                    <div>
                                        <div className={styles.previewHeading}>Portfolio Overview</div>
                                        <div className={styles.previewSub}>
                                            Live token preview · {draft.polarity} · {draft.density}
                                        </div>
                                    </div>
                                    <div className={styles.previewHeaderBtns}>
                                        <span className={styles.pvSecondaryBtn}>Export</span>
                                        <span className={styles.pvPrimaryBtn}>+ Add Activity</span>
                                    </div>
                                </div>

                                <div className={styles.previewCardsGrid}>
                                    <div className={styles.pvHeroCard}>
                                        <div style={{ fontSize: '0.7rem', fontWeight: 700, opacity: 0.88 }}>
                                            NET WORTH
                                        </div>
                                        <div className={styles.pvHeroAmount}>$142,850.40</div>
                                        <div style={{ fontSize: '0.74rem', opacity: 0.9 }}>
                                            +$24,450 unrealized (+12.4%)
                                        </div>
                                    </div>

                                    <div className={styles.pvCard}>
                                        <div
                                            style={{
                                                display: 'flex',
                                                justifyContent: 'space-between',
                                                alignItems: 'center',
                                            }}
                                        >
                                            <span className={styles.pvCardTitle}>Performance</span>
                                            <span
                                                style={{
                                                    fontSize: '0.72rem',
                                                    fontWeight: 700,
                                                    color: derivedColors.positive,
                                                }}
                                            >
                                                +$15,740 YTD
                                            </span>
                                        </div>
                                        <svg viewBox="0 0 220 56" style={{ width: '100%', height: 52 }} aria-hidden="true">
                                            <path
                                                d="M0,48 C30,44 60,40 90,32 C125,22 150,30 185,16 C202,10 212,11 220,4 L220,56 L0,56 Z"
                                                fill={previewTokens.primarySoft}
                                            />
                                            <path
                                                d="M0,48 C30,44 60,40 90,32 C125,22 150,30 185,16 C202,10 212,11 220,4"
                                                fill="none"
                                                stroke={derivedColors.primary}
                                                strokeWidth="2.2"
                                            />
                                        </svg>
                                    </div>
                                </div>

                                <div className={styles.previewCardsGrid}>
                                    <div className={styles.pvCard}>
                                        <span className={styles.pvCardTitle}>Geo Choropleth</span>
                                        <svg viewBox="0 0 180 54" style={{ width: '100%', height: 48 }} aria-hidden="true">
                                            <rect x="4" y="6" width="46" height="24" rx="4" fill={mapHigh} />
                                            <rect x="64" y="6" width="38" height="20" rx="4" fill={mapMid} />
                                            <rect x="112" y="8" width="54" height="24" rx="4" fill={mapLow} />
                                            <rect x="26" y="34" width="22" height="15" rx="3" fill={mapLow} />
                                            <rect x="70" y="30" width="28" height="18" rx="3" fill={previewTokens.cardBorder} />
                                        </svg>
                                    </div>

                                    <div className={styles.pvCard}>
                                        <span className={styles.pvCardTitle}>Top Movers</span>
                                        <div className={styles.pvHoldingsRow}>
                                            <span>VOO</span>
                                            <span style={{ color: derivedColors.positive, fontWeight: 700 }}>
                                                +14.20%
                                            </span>
                                        </div>
                                        <div className={styles.pvHoldingsRow}>
                                            <span>VXUS</span>
                                            <span style={{ color: derivedColors.negative, fontWeight: 700 }}>
                                                -1.14%
                                            </span>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Accessibility & Contrast Guard */}
                    <section className={styles.guardCard} aria-label="WCAG Contrast Guard">
                        <div className={styles.guardHeader}>
                            <div>
                                <h3 className={styles.sectionTitle}>Accessibility &amp; Contrast Guard (WCAG 2.1 AA)</h3>
                                <p className={styles.guardSubtitle}>
                                    Verifies text and interactive boundaries remain legible against custom backgrounds.
                                </p>
                            </div>
                            <button
                                type="button"
                                className={styles.primaryBtn}
                                onClick={handleAutoFix}
                            >
                                <MdAutoFixHigh size={16} aria-hidden="true" />
                                <span>Auto-Fix Contrast</span>
                            </button>
                        </div>

                        <div className={styles.auditGrid}>
                            {contrastChecks.map((check) => (
                                <div key={check.id} className={styles.auditTile}>
                                    <div>
                                        <div className={styles.auditLabel}>{check.label}</div>
                                        <div className={styles.auditRatio}>
                                            {check.ratio.toFixed(2)}:1 (min {check.minRatio}:1)
                                        </div>
                                    </div>
                                    <span className={check.pass ? styles.badgePass : styles.badgeWarn}>
                                        {check.pass ? (
                                            <MdCheckCircle size={14} aria-hidden="true" />
                                        ) : (
                                            <MdWarning size={14} aria-hidden="true" />
                                        )}
                                        <span>{check.pass ? 'AA Pass' : 'Low Contrast'}</span>
                                    </span>
                                </div>
                            ))}
                        </div>
                    </section>
                </div>
            </div>
        </div>
    );
}
