export type ThemeMode = 'system' | 'light' | 'dark';
export type ThemePolarity = 'light' | 'dark';
export type ThemePresetId =
    | 'daylight-slate'
    | 'obsidian-carbon'
    | 'solarized'
    | 'nordic-frost'
    | 'warm-paper'
    | 'bloomberg-amber';

export type ThemeFontId = 'sans' | 'serif' | 'mono' | 'rounded';
export type ThemeDensity = 'compact' | 'comfortable' | 'spacious';
export type ThemeRadius = 'sharp' | 'balanced' | 'soft';
export type ThemeMotion = 'system' | 'standard' | 'reduced';

export interface ThemeColors {
    background: string;
    cardBg: string;
    sidebarBg: string;
    primary: string;
    heroStart: string;
    heroEnd: string;
    textPrimary: string;
    textSecondary: string;
    cardBorder: string;
    positive: string;
    negative: string;
    warning?: string;
}

export interface ThemeDefinition {
    id: string;
    name: string;
    description: string;
    polarity: ThemePolarity;
    isPreset: boolean;
    colors: ThemeColors;
    font?: ThemeFontId;
    density?: ThemeDensity;
    radius?: ThemeRadius;
}

export interface CustomThemeDefinition extends ThemeDefinition {
    isPreset: false;
    updatedAt: number;
}

export interface ThemePreferenceV2 {
    version: 2;
    mode: ThemeMode;
    activeThemeId: string;
    lightPresetId: string;
    darkPresetId: string;
    font: ThemeFontId;
    density: ThemeDensity;
    radius: ThemeRadius;
    motion: ThemeMotion;
    customThemes: CustomThemeDefinition[];
    updatedAt: number;
}

export interface ResolvedThemeTokens extends ThemeColors {
    polarity: ThemePolarity;
    onPrimary: '#ffffff' | '#09090b';
    primaryHover: string;
    primarySoft: string;
    primaryBorder: string;
    primaryText: string;
    heroText: '#ffffff' | '#09090b';
    heroShadowColor: string;
    textTertiary: string;
    textMuted: string;
    sidebarBorder: string;
    navBg: string;
    navBorder: string;
    inputBg: string;
    hoverBg: string;
    warning: string;
    chartPrimary: string;
    radiusCardPx: number;
    radiusControlPx: number;
}

export interface ContrastAuditItem {
    id: 'text-canvas' | 'text-card' | 'button-label' | 'accent-card';
    label: string;
    ratio: number;
    minRatio: number;
    pass: boolean;
}

export interface ResolvedThemeState {
    polarity: ThemePolarity;
    themeId: string;
    themeName: string;
    isCustom: boolean;
    tokens: ResolvedThemeTokens;
    font: ThemeFontId;
    density: ThemeDensity;
    radius: ThemeRadius;
    motion: ThemeMotion;
}

export const THEME_STORAGE_KEY = 'ascend_theme_v2';
export const THEME_VARS_CACHE_KEY = 'ascend_theme_vars_v2';
export const LEGACY_THEME_KEY = 'theme';
export const MAX_CUSTOM_THEMES = 12;

export const THEME_PRESETS: readonly ThemeDefinition[] = [
    {
        id: 'daylight-slate',
        name: 'Daylight Slate',
        description: 'Crisp institutional slate and royal blue (default light)',
        polarity: 'light',
        isPreset: true,
        colors: {
            background: '#f8fafc',
            cardBg: '#ffffff',
            sidebarBg: '#ffffff',
            primary: '#2563eb',
            heroStart: '#2563eb',
            heroEnd: '#1e3a8a',
            textPrimary: '#0f172a',
            textSecondary: '#475569',
            cardBorder: '#e2e8f0',
            positive: '#059669',
            negative: '#dc2626',
            warning: '#d97706',
        },
    },
    {
        id: 'obsidian-carbon',
        name: 'Obsidian Carbon',
        description: 'Deep OLED charcoal and electric blue (default dark)',
        polarity: 'dark',
        isPreset: true,
        colors: {
            background: '#09090b',
            cardBg: '#121215',
            sidebarBg: '#050506',
            primary: '#3b82f6',
            heroStart: '#1d4ed8',
            heroEnd: '#1e3a8a',
            textPrimary: '#f4f4f5',
            textSecondary: '#a1a1aa',
            cardBorder: '#27272a',
            positive: '#10b981',
            negative: '#ef4444',
            warning: '#fbbf24',
        },
    },
    {
        id: 'solarized',
        name: 'Solarized',
        description: 'Precision low-glare deep teal palette with cyan accents',
        polarity: 'dark',
        isPreset: true,
        colors: {
            background: '#002b36',
            cardBg: '#073642',
            sidebarBg: '#00212b',
            primary: '#2aa198',
            heroStart: '#2aa198',
            heroEnd: '#0e4d5c',
            textPrimary: '#eee8d5',
            textSecondary: '#93a1a1',
            cardBorder: '#144552',
            positive: '#9ab51e',
            negative: '#f87171',
            warning: '#b58900',
        },
    },
    {
        id: 'nordic-frost',
        name: 'Nordic Frost',
        description: 'Cool Arctic slate with luminous sky-blue highlights',
        polarity: 'dark',
        isPreset: true,
        colors: {
            background: '#171d27',
            cardBg: '#202836',
            sidebarBg: '#121720',
            primary: '#38bdf8',
            heroStart: '#0284c7',
            heroEnd: '#1e3a5f',
            textPrimary: '#f1f5f9',
            textSecondary: '#94a3b8',
            cardBorder: '#2e3a4d',
            positive: '#34d399',
            negative: '#fb7185',
            warning: '#fbbf24',
        },
    },
    {
        id: 'warm-paper',
        name: 'Warm Paper',
        description: 'Editorial alabaster paper with deep pine-teal accents',
        polarity: 'light',
        isPreset: true,
        colors: {
            background: '#f7f5f0',
            cardBg: '#ffffff',
            sidebarBg: '#f1eee7',
            primary: '#0f766e',
            heroStart: '#0f766e',
            heroEnd: '#134e4a',
            textPrimary: '#1c1917',
            textSecondary: '#57534e',
            cardBorder: '#e5e0d5',
            positive: '#059669',
            negative: '#dc2626',
            warning: '#d97706',
        },
    },
    {
        id: 'bloomberg-amber',
        name: 'Bloomberg Terminal Amber',
        description: 'High-contrast market desk obsidian and terminal amber',
        polarity: 'dark',
        isPreset: true,
        colors: {
            background: '#0a0a0c',
            cardBg: '#141418',
            sidebarBg: '#070709',
            primary: '#f59e0b',
            heroStart: '#b45309',
            heroEnd: '#451a03',
            textPrimary: '#fafaf9',
            textSecondary: '#a8a29e',
            cardBorder: '#292524',
            positive: '#22c55e',
            negative: '#ef4444',
            warning: '#f59e0b',
        },
    },
];

const PRESET_MAP = new Map<string, ThemeDefinition>(THEME_PRESETS.map((p) => [p.id, p]));

const VALID_MODES = new Set<ThemeMode>(['system', 'light', 'dark']);
const VALID_FONTS = new Set<ThemeFontId>(['sans', 'serif', 'mono', 'rounded']);
const VALID_DENSITIES = new Set<ThemeDensity>(['compact', 'comfortable', 'spacious']);
const VALID_RADII = new Set<ThemeRadius>(['sharp', 'balanced', 'soft']);
const VALID_MOTIONS = new Set<ThemeMotion>(['system', 'standard', 'reduced']);

const RADIUS_VALUES: Record<ThemeRadius, { card: number; control: number }> = {
    sharp: { card: 8, control: 6 },
    balanced: { card: 14, control: 10 },
    soft: { card: 20, control: 14 },
};

/**
 * Strictly validates and canonicalizes a 6-digit hex color string (#rrggbb).
 * Rejects any non-hex syntax to prevent CSS injection via imported JSON or API payloads.
 */
export function normalizeHex(input: unknown): string | null {
    if (typeof input !== 'string') return null;
    const match = input.trim().match(/^#?([0-9a-fA-F]{6})$/);
    return match ? `#${match[1].toLowerCase()}` : null;
}

export function hexToRgb(hex: string): [number, number, number] {
    const norm = normalizeHex(hex) ?? '#000000';
    const raw = norm.slice(1);
    return [
        Number.parseInt(raw.slice(0, 2), 16),
        Number.parseInt(raw.slice(2, 4), 16),
        Number.parseInt(raw.slice(4, 6), 16),
    ];
}

export function rgbToHex(r: number, g: number, b: number): string {
    const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
    return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

export function mixHex(hexA: string, hexB: string, t: number): string {
    const ratio = Math.max(0, Math.min(1, t));
    const [r1, g1, b1] = hexToRgb(hexA);
    const [r2, g2, b2] = hexToRgb(hexB);
    return rgbToHex(r1 + (r2 - r1) * ratio, g1 + (g2 - g1) * ratio, b1 + (b2 - b1) * ratio);
}

export function hexToRgba(hex: string, alpha: number): string {
    const [r, g, b] = hexToRgb(hex);
    const a = Math.max(0, Math.min(1, alpha));
    return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
}

/**
 * Computes WCAG 2.1 relative luminance for a hex color.
 */
export function relativeLuminance(hex: string): number {
    const rgb = hexToRgb(hex).map((channel) => {
        const s = channel / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

/**
 * Computes WCAG 2.1 contrast ratio between two hex colors (1 to 21).
 */
export function contrastRatio(hexA: string, hexB: string): number {
    const lumA = relativeLuminance(hexA);
    const lumB = relativeLuminance(hexB);
    const bright = Math.max(lumA, lumB);
    const dark = Math.min(lumA, lumB);
    return (bright + 0.05) / (dark + 0.05);
}

/**
 * Chooses pure white or deep obsidian text to maximize contrast on a solid background.
 */
export function pickContrastingText(bgHex: string): '#ffffff' | '#09090b' {
    const whiteContrast = contrastRatio(bgHex, '#ffffff');
    const darkContrast = contrastRatio(bgHex, '#09090b');
    return whiteContrast >= darkContrast ? '#ffffff' : '#09090b';
}

function ensureTextContrastOnBg(
    desiredHex: string,
    bgHex: string,
    minRatio: number,
    polarity: ThemePolarity,
): string {
    if (contrastRatio(desiredHex, bgHex) >= minRatio) return desiredHex;
    const target = polarity === 'dark' ? '#ffffff' : '#09090b';
    let candidate = desiredHex;
    for (let i = 0; i < 16; i += 1) {
        candidate = mixHex(candidate, target, 0.22);
        if (contrastRatio(candidate, bgHex) >= minRatio) {
            return candidate;
        }
    }
    return pickContrastingText(bgHex);
}

/**
 * Builds derived custom theme surface colors from minimal core inputs.
 */
export function deriveColorsFromCoreInput(input: {
    polarity: ThemePolarity;
    primary: string;
    background: string;
    cardBg: string;
    sidebarBg: string;
    heroEnd: string;
    positive?: string;
    negative?: string;
}): ThemeColors {
    const isDark = input.polarity === 'dark';
    const primary = normalizeHex(input.primary) ?? (isDark ? '#3b82f6' : '#2563eb');
    const background = normalizeHex(input.background) ?? (isDark ? '#09090b' : '#f8fafc');
    const cardBg = normalizeHex(input.cardBg) ?? (isDark ? '#121215' : '#ffffff');
    const sidebarBg = normalizeHex(input.sidebarBg) ?? (isDark ? '#050506' : '#ffffff');
    const heroEnd = normalizeHex(input.heroEnd) ?? (isDark ? '#1e3a8a' : '#1e3a8a');
    const positive = normalizeHex(input.positive) ?? (isDark ? '#10b981' : '#059669');
    const negative = normalizeHex(input.negative) ?? (isDark ? '#ef4444' : '#dc2626');

    const rawTextPrimary = isDark ? '#f4f4f5' : '#0f172a';
    const textPrimary = ensureTextContrastOnBg(rawTextPrimary, cardBg, 7.0, input.polarity);
    const rawTextSecondary = mixHex(textPrimary, cardBg, 0.36);
    const textSecondary = ensureTextContrastOnBg(rawTextSecondary, cardBg, 4.5, input.polarity);
    const cardBorder = mixHex(cardBg, textPrimary, isDark ? 0.16 : 0.13);

    return {
        background,
        cardBg,
        sidebarBg,
        primary,
        heroStart: primary,
        heroEnd,
        textPrimary,
        textSecondary,
        cardBorder,
        positive,
        negative,
        warning: isDark ? '#fbbf24' : '#d97706',
    };
}

/**
 * Expands base theme colors + radius into full semantic UI tokens.
 */
export function buildResolvedTokens(
    colors: ThemeColors,
    polarity: ThemePolarity,
    radius: ThemeRadius = 'balanced',
): ResolvedThemeTokens {
    const isDark = polarity === 'dark';
    const onPrimary = pickContrastingText(colors.primary);
    const heroMid = mixHex(colors.heroStart, colors.heroEnd, 0.55);
    const heroText = pickContrastingText(heroMid);
    const primaryHover = isDark
        ? mixHex(colors.primary, '#ffffff', 0.16)
        : mixHex(colors.primary, '#000000', 0.15);

    const primarySoft = hexToRgba(colors.primary, isDark ? 0.16 : 0.11);
    const primaryBorder = hexToRgba(colors.primary, isDark ? 0.34 : 0.28);
    const primaryText = ensureTextContrastOnBg(colors.primary, colors.cardBg, 4.5, polarity);

    const textTertiary = mixHex(colors.textSecondary, colors.cardBg, 0.28);
    const textMuted = mixHex(colors.textSecondary, colors.cardBg, 0.52);
    const sidebarBorder = mixHex(colors.sidebarBg, colors.textPrimary, isDark ? 0.14 : 0.12);
    const hoverBg = mixHex(colors.cardBg, colors.textPrimary, isDark ? 0.08 : 0.05);
    const inputBg = isDark ? mixHex(colors.cardBg, colors.background, 0.35) : colors.cardBg;
    const radiusSpec = RADIUS_VALUES[radius] ?? RADIUS_VALUES.balanced;

    return {
        ...colors,
        polarity,
        onPrimary,
        primaryHover,
        primarySoft,
        primaryBorder,
        primaryText,
        heroText,
        heroShadowColor: hexToRgba(colors.heroStart, isDark ? 0.32 : 0.22),
        textTertiary,
        textMuted,
        sidebarBorder,
        navBg: hexToRgba(colors.sidebarBg, 0.92),
        navBorder: sidebarBorder,
        inputBg,
        hoverBg,
        warning: colors.warning ?? (isDark ? '#fbbf24' : '#d97706'),
        chartPrimary: colors.primary,
        radiusCardPx: radiusSpec.card,
        radiusControlPx: radiusSpec.control,
    };
}

/**
 * Evaluates key WCAG 2.1 contrast pairs for live studio guardrails.
 */
export function auditThemeContrast(tokens: ResolvedThemeTokens): ContrastAuditItem[] {
    const textCanvasRatio = contrastRatio(tokens.textPrimary, tokens.background);
    const textCardRatio = contrastRatio(tokens.textPrimary, tokens.cardBg);
    const buttonLabelRatio = contrastRatio(tokens.onPrimary, tokens.primary);
    const accentCardRatio = contrastRatio(tokens.primary, tokens.cardBg);

    return [
        {
            id: 'text-canvas',
            label: 'Text on Canvas',
            ratio: textCanvasRatio,
            minRatio: 4.5,
            pass: textCanvasRatio >= 4.5,
        },
        {
            id: 'text-card',
            label: 'Text on Card',
            ratio: textCardRatio,
            minRatio: 4.5,
            pass: textCardRatio >= 4.5,
        },
        {
            id: 'button-label',
            label: 'Button Label (Auto)',
            ratio: buttonLabelRatio,
            minRatio: 4.5,
            pass: buttonLabelRatio >= 4.5,
        },
        {
            id: 'accent-card',
            label: 'Accent on Card',
            ratio: accentCardRatio,
            minRatio: 3.0,
            pass: accentCardRatio >= 3.0,
        },
    ];
}

/**
 * Nudges custom palette colors until all key WCAG 2.1 AA thresholds pass.
 */
export function autoFixThemeColors(input: ThemeColors, polarity: ThemePolarity): ThemeColors {
    const isDark = polarity === 'dark';
    const next: ThemeColors = { ...input };
    const bgTarget = isDark ? '#000000' : '#ffffff';
    const accentTarget = isDark ? '#ffffff' : '#000000';

    next.textPrimary = isDark ? '#f4f4f5' : '#0f172a';

    for (let i = 0; i < 16 && contrastRatio(next.textPrimary, next.background) < 4.5; i += 1) {
        next.background = mixHex(next.background, bgTarget, 0.25);
    }

    for (let i = 0; i < 16 && contrastRatio(next.textPrimary, next.cardBg) < 4.5; i += 1) {
        next.cardBg = mixHex(next.cardBg, bgTarget, 0.25);
    }

    for (let i = 0; i < 16 && contrastRatio(next.textPrimary, next.sidebarBg) < 4.5; i += 1) {
        next.sidebarBg = mixHex(next.sidebarBg, bgTarget, 0.25);
    }

    for (let i = 0; i < 16 && contrastRatio(next.primary, next.cardBg) < 3.2; i += 1) {
        next.primary = mixHex(next.primary, accentTarget, 0.22);
    }

    next.heroStart = next.primary;
    next.textSecondary = ensureTextContrastOnBg(
        mixHex(next.textPrimary, next.cardBg, 0.36),
        next.cardBg,
        4.5,
        polarity,
    );
    next.cardBorder = mixHex(next.cardBg, next.textPrimary, isDark ? 0.16 : 0.13);

    return next;
}

export function createDefaultThemePreference(legacyTheme?: string | null): ThemePreferenceV2 {
    const mode: ThemeMode =
        legacyTheme === 'light' || legacyTheme === 'dark' ? legacyTheme : 'system';
    const activeThemeId = mode === 'dark' ? 'obsidian-carbon' : 'daylight-slate';

    return {
        version: 2,
        mode,
        activeThemeId,
        lightPresetId: 'daylight-slate',
        darkPresetId: 'obsidian-carbon',
        font: 'sans',
        density: 'comfortable',
        radius: 'balanced',
        motion: 'system',
        customThemes: [],
        updatedAt: 0,
    };
}

function sanitizeLabel(raw: unknown, fallback: string, maxLen = 40): string {
    if (typeof raw !== 'string') return fallback;
    const cleaned = raw.replace(/[\u0000-\u001f\u007f<>`]/g, '').trim();
    return cleaned ? cleaned.slice(0, maxLen) : fallback;
}

function sanitizeId(raw: unknown, fallback: string): string {
    if (typeof raw !== 'string') return fallback;
    const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 48);
    return cleaned || fallback;
}

function sanitizeColors(raw: unknown, polarity: ThemePolarity): ThemeColors {
    const fallback = (polarity === 'dark' ? THEME_PRESETS[1] : THEME_PRESETS[0]).colors;
    const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};

    const primary = normalizeHex(obj.primary) ?? fallback.primary;
    const background = normalizeHex(obj.background) ?? fallback.background;
    const cardBg = normalizeHex(obj.cardBg) ?? fallback.cardBg;
    const sidebarBg = normalizeHex(obj.sidebarBg) ?? fallback.sidebarBg;
    const heroStart = normalizeHex(obj.heroStart) ?? primary;
    const heroEnd = normalizeHex(obj.heroEnd) ?? fallback.heroEnd;
    const positive = normalizeHex(obj.positive) ?? fallback.positive;
    const negative = normalizeHex(obj.negative) ?? fallback.negative;
    const warning = normalizeHex(obj.warning) ?? fallback.warning;

    const derived = deriveColorsFromCoreInput({
        polarity,
        primary,
        background,
        cardBg,
        sidebarBg,
        heroEnd,
        positive,
        negative,
    });

    return {
        ...derived,
        heroStart,
        textPrimary: normalizeHex(obj.textPrimary) ?? derived.textPrimary,
        textSecondary: normalizeHex(obj.textSecondary) ?? derived.textSecondary,
        cardBorder: normalizeHex(obj.cardBorder) ?? derived.cardBorder,
        warning,
    };
}

export function sanitizeCustomTheme(raw: unknown, idx = 0): CustomThemeDefinition | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    const polarity: ThemePolarity = obj.polarity === 'light' ? 'light' : 'dark';
    const colors = sanitizeColors(obj.colors, polarity);
    const font = VALID_FONTS.has(obj.font as ThemeFontId) ? (obj.font as ThemeFontId) : undefined;
    const density = VALID_DENSITIES.has(obj.density as ThemeDensity)
        ? (obj.density as ThemeDensity)
        : undefined;
    const radius = VALID_RADII.has(obj.radius as ThemeRadius)
        ? (obj.radius as ThemeRadius)
        : undefined;

    return {
        id: sanitizeId(obj.id, `custom-${idx + 1}`),
        name: sanitizeLabel(obj.name, `Custom Theme ${idx + 1}`),
        description: sanitizeLabel(obj.description, 'Custom user theme', 90),
        polarity,
        isPreset: false,
        colors,
        font,
        density,
        radius,
        updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : 0,
    };
}

/**
 * Validates and normalizes an untrusted ThemePreference payload (from storage, JSON import, or API).
 */
export function sanitizeThemePreference(raw: unknown): ThemePreferenceV2 {
    const base = createDefaultThemePreference();
    if (!raw || typeof raw !== 'object') return base;
    const obj = raw as Record<string, unknown>;

    const mode = VALID_MODES.has(obj.mode as ThemeMode) ? (obj.mode as ThemeMode) : 'system';
    const font = VALID_FONTS.has(obj.font as ThemeFontId) ? (obj.font as ThemeFontId) : 'sans';
    const density = VALID_DENSITIES.has(obj.density as ThemeDensity)
        ? (obj.density as ThemeDensity)
        : 'comfortable';
    const radius = VALID_RADII.has(obj.radius as ThemeRadius) ? (obj.radius as ThemeRadius) : 'balanced';
    const motion = VALID_MOTIONS.has(obj.motion as ThemeMotion) ? (obj.motion as ThemeMotion) : 'system';

    const customThemes: CustomThemeDefinition[] = [];
    const seenIds = new Set<string>();
    if (Array.isArray(obj.customThemes)) {
        for (let i = 0; i < obj.customThemes.length && customThemes.length < MAX_CUSTOM_THEMES; i += 1) {
            const cleaned = sanitizeCustomTheme(obj.customThemes[i], customThemes.length);
            if (cleaned && !PRESET_MAP.has(cleaned.id) && !seenIds.has(cleaned.id)) {
                seenIds.add(cleaned.id);
                customThemes.push(cleaned);
            }
        }
    }

    const findValidTheme = (id: unknown, requiredPolarity?: ThemePolarity): string | null => {
        if (typeof id !== 'string') return null;
        const preset = PRESET_MAP.get(id);
        if (preset && (!requiredPolarity || preset.polarity === requiredPolarity)) {
            return preset.id;
        }
        const custom = customThemes.find((t) => t.id === id);
        if (custom && (!requiredPolarity || custom.polarity === requiredPolarity)) {
            return custom.id;
        }
        return null;
    };

    const lightPresetId = findValidTheme(obj.lightPresetId, 'light') ?? 'daylight-slate';
    const darkPresetId = findValidTheme(obj.darkPresetId, 'dark') ?? 'obsidian-carbon';

    let activeThemeId = findValidTheme(obj.activeThemeId);
    if (!activeThemeId) {
        activeThemeId = mode === 'light' ? lightPresetId : darkPresetId;
    }

    return {
        version: 2,
        mode,
        activeThemeId,
        lightPresetId,
        darkPresetId,
        font,
        density,
        radius,
        motion,
        customThemes,
        updatedAt:
            typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
                ? obj.updatedAt
                : 0,
    };
}

export function getAllThemes(pref: ThemePreferenceV2): ThemeDefinition[] {
    return [...THEME_PRESETS, ...pref.customThemes];
}

export function findThemeById(pref: ThemePreferenceV2, themeId: string): ThemeDefinition | undefined {
    return PRESET_MAP.get(themeId) ?? pref.customThemes.find((t) => t.id === themeId);
}

/**
 * Resolves the concrete theme palette, polarity, and typography/density settings for rendering.
 */
export function resolveThemeTokens(
    pref: ThemePreferenceV2,
    systemIsDark: boolean,
): ResolvedThemeState {
    let selected: ThemeDefinition | undefined;

    if (pref.mode === 'system') {
        const pairedId = systemIsDark ? pref.darkPresetId : pref.lightPresetId;
        selected = findThemeById(pref, pairedId);
        if (!selected || selected.polarity !== (systemIsDark ? 'dark' : 'light')) {
            selected = systemIsDark ? PRESET_MAP.get('obsidian-carbon') : PRESET_MAP.get('daylight-slate');
        }
    } else {
        const candidate = findThemeById(pref, pref.activeThemeId);
        if (candidate && candidate.polarity === pref.mode) {
            selected = candidate;
        } else {
            const fallbackId = pref.mode === 'dark' ? pref.darkPresetId : pref.lightPresetId;
            selected = findThemeById(pref, fallbackId);
        }
    }

    const themeDef =
        selected ??
        (systemIsDark || pref.mode === 'dark'
            ? (PRESET_MAP.get('obsidian-carbon') as ThemeDefinition)
            : (PRESET_MAP.get('daylight-slate') as ThemeDefinition));

    const radius = pref.radius;
    const tokens = buildResolvedTokens(themeDef.colors, themeDef.polarity, radius);

    return {
        polarity: themeDef.polarity,
        themeId: themeDef.id,
        themeName: themeDef.name,
        isCustom: !themeDef.isPreset,
        tokens,
        font: pref.font,
        density: pref.density,
        radius,
        motion: pref.motion,
    };
}

/**
 * Maps resolved tokens to strictly safe CSS custom property values (#rrggbb, rgba(...), Npx).
 */
export function tokensToCssVars(resolved: ResolvedThemeState): Record<string, string> {
    const t = resolved.tokens;
    return {
        '--background': t.background,
        '--foreground': t.textPrimary,
        '--primary': t.primary,
        '--primary-hover': t.primaryHover,
        '--primary-soft': t.primarySoft,
        '--primary-border': t.primaryBorder,
        '--primary-text': t.primaryText,
        '--on-primary': t.onPrimary,
        '--card-bg': t.cardBg,
        '--card-border': t.cardBorder,
        '--sidebar-bg': t.sidebarBg,
        '--sidebar-border': t.sidebarBorder,
        '--text-primary': t.textPrimary,
        '--text-secondary': t.textSecondary,
        '--text-tertiary': t.textTertiary,
        '--text-muted': t.textMuted,
        '--success': t.positive,
        '--danger': t.negative,
        '--warning': t.warning,
        '--positive-text': t.positive,
        '--negative-text': t.negative,
        '--nav-bg': t.navBg,
        '--nav-border': t.navBorder,
        '--input-bg': t.inputBg,
        '--hover-bg': t.hoverBg,
        '--hero-gradient-start': t.heroStart,
        '--hero-gradient-end': t.heroEnd,
        '--hero-text': t.heroText,
        '--hero-shadow-color': t.heroShadowColor,
        '--chart-primary': t.chartPrimary,
        '--radius-card': `${t.radiusCardPx}px`,
        '--radius-control': `${t.radiusControlPx}px`,
    };
}

export function serializeCustomThemeForExport(theme: CustomThemeDefinition): string {
    return JSON.stringify(
        {
            ascendThemeVersion: 2,
            name: theme.name,
            description: theme.description,
            polarity: theme.polarity,
            colors: theme.colors,
            font: theme.font,
            density: theme.density,
            radius: theme.radius,
        },
        null,
        2,
    );
}

/**
 * Validates and imports a user-shared custom theme JSON payload safely.
 */
export function parseImportedCustomTheme(
    jsonText: string,
): CustomThemeDefinition | { error: string } {
    if (typeof jsonText !== 'string' || !jsonText.trim()) {
        return { error: 'Theme JSON is empty.' };
    }
    if (jsonText.length > 16_384) {
        return { error: 'Theme JSON is too large.' };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(jsonText);
    } catch {
        return { error: 'Invalid JSON syntax.' };
    }
    if (!parsed || typeof parsed !== 'object') {
        return { error: 'Theme payload must be a JSON object.' };
    }

    const obj = parsed as Record<string, unknown>;
    if (!obj.colors || typeof obj.colors !== 'object') {
        return { error: 'Theme JSON is missing a valid "colors" object.' };
    }
    const colorsObj = obj.colors as Record<string, unknown>;
    if (!normalizeHex(colorsObj.primary) || !normalizeHex(colorsObj.background) || !normalizeHex(colorsObj.cardBg)) {
        return { error: 'Colors must include valid 6-digit hex values for primary, background, and cardBg.' };
    }

    const custom = sanitizeCustomTheme({
        ...obj,
        id: `custom-${Date.now().toString(36)}`,
        updatedAt: Date.now(),
    });

    if (!custom) {
        return { error: 'Could not parse theme definition.' };
    }

    return custom;
}
