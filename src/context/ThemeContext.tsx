'use client';

import React, {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from 'react';
import { useSession } from 'next-auth/react';
import {
    LEGACY_THEME_KEY,
    MAX_CUSTOM_THEMES,
    THEME_PRESETS,
    THEME_STORAGE_KEY,
    THEME_VARS_CACHE_KEY,
    buildResolvedTokens,
    createDefaultThemePreference,
    findThemeById,
    getAllThemes,
    resolveThemeTokens,
    sanitizeCustomTheme,
    sanitizeThemePreference,
    tokensToCssVars,
    type CustomThemeDefinition,
    type ResolvedThemeState,
    type ResolvedThemeTokens,
    type ThemeDefinition,
    type ThemeDensity,
    type ThemeFontId,
    type ThemeMode,
    type ThemeMotion,
    type ThemePolarity,
    type ThemePreferenceV2,
    type ThemeRadius,
} from '@/lib/themes';

export type Theme = ThemePolarity;

export interface ThemePreviewOverride {
    theme: ThemeDefinition;
    font?: ThemeFontId;
    density?: ThemeDensity;
    radius?: ThemeRadius;
}

interface ThemeContextType {
    // Backward-compatible polarity surface
    theme: ThemePolarity;
    toggleTheme: () => void;
    setTheme: (theme: ThemePolarity) => void;

    // Extended multi-theme surface
    mode: ThemeMode;
    systemIsDark: boolean;
    preference: ThemePreferenceV2;
    resolvedThemeId: string;
    resolvedThemeName: string;
    resolvedTokens: ResolvedThemeTokens;
    font: ThemeFontId;
    density: ThemeDensity;
    radius: ThemeRadius;
    motion: ThemeMotion;
    resolvedMotion: 'standard' | 'reduced';
    allThemes: ThemeDefinition[];
    isPreviewActive: boolean;

    setMode: (mode: ThemeMode) => void;
    setActiveTheme: (themeId: string) => void;
    setSystemPair: (lightPresetId: string, darkPresetId: string) => void;
    setTypography: (font: ThemeFontId) => void;
    setDensity: (density: ThemeDensity) => void;
    setRadius: (radius: ThemeRadius) => void;
    setMotion: (motion: ThemeMotion) => void;
    saveCustomTheme: (theme: CustomThemeDefinition, applyNow?: boolean) => void;
    deleteCustomTheme: (themeId: string) => void;
    applyPreviewTheme: (preview: ThemePreviewOverride | null) => void;
    replacePreference: (pref: ThemePreferenceV2) => void;
}

const THEME_CHANGE_EVENT = 'ascend-theme-change';
const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';
const REDUCED_MOTION_MEDIA_QUERY = '(prefers-reduced-motion: reduce)';
const DEFAULT_PREF_JSON = JSON.stringify(createDefaultThemePreference('light'));

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

let cachedRawStorage: string | null | undefined;
let cachedLegacyStorage: string | null | undefined;
let cachedNormalizedJson = DEFAULT_PREF_JSON;

function readSerializedPrefFromStorage(): string {
    if (typeof window === 'undefined') return DEFAULT_PREF_JSON;

    let rawV2: string | null = null;
    let rawLegacy: string | null = null;
    try {
        rawV2 = localStorage.getItem(THEME_STORAGE_KEY);
        rawLegacy = localStorage.getItem(LEGACY_THEME_KEY);
    } catch {
        return cachedNormalizedJson;
    }

    if (rawV2 === cachedRawStorage && rawLegacy === cachedLegacyStorage) {
        return cachedNormalizedJson;
    }

    cachedRawStorage = rawV2;
    cachedLegacyStorage = rawLegacy;

    if (rawV2) {
        try {
            const parsed = JSON.parse(rawV2);
            const sanitized = sanitizeThemePreference(parsed);
            cachedNormalizedJson = JSON.stringify(sanitized);
            return cachedNormalizedJson;
        } catch {
            // Fall through to legacy migration
        }
    }

    const migrated = createDefaultThemePreference(rawLegacy);
    cachedNormalizedJson = JSON.stringify(migrated);
    return cachedNormalizedJson;
}

function getServerPrefJsonSnapshot(): string {
    return DEFAULT_PREF_JSON;
}

function getClientSystemDarkSnapshot(): boolean {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia(DARK_MEDIA_QUERY).matches;
}

function getServerSystemDarkSnapshot(): boolean {
    return false;
}

function subscribeTheme(onStoreChange: () => void): () => void {
    const handleStorage = (event: StorageEvent) => {
        if (
            event.key === THEME_STORAGE_KEY ||
            event.key === LEGACY_THEME_KEY ||
            event.key === null
        ) {
            onStoreChange();
        }
    };

    const handleThemeChange = () => {
        onStoreChange();
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener(THEME_CHANGE_EVENT, handleThemeChange);

    return () => {
        window.removeEventListener('storage', handleStorage);
        window.removeEventListener(THEME_CHANGE_EVENT, handleThemeChange);
    };
}

function subscribeSystemDark(onStoreChange: () => void): () => void {
    const mediaQuery =
        typeof window !== 'undefined' && window.matchMedia
            ? window.matchMedia(DARK_MEDIA_QUERY)
            : null;
    if (!mediaQuery) return () => {};
    mediaQuery.addEventListener('change', onStoreChange);
    return () => mediaQuery.removeEventListener('change', onStoreChange);
}

function getClientSystemReducedMotionSnapshot(): boolean {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia(REDUCED_MOTION_MEDIA_QUERY).matches;
}

function getServerSystemReducedMotionSnapshot(): boolean {
    return false;
}

function subscribeSystemReducedMotion(onStoreChange: () => void): () => void {
    const mediaQuery =
        typeof window !== 'undefined' && window.matchMedia
            ? window.matchMedia(REDUCED_MOTION_MEDIA_QUERY)
            : null;
    if (!mediaQuery) return () => {};
    mediaQuery.addEventListener('change', onStoreChange);
    return () => mediaQuery.removeEventListener('change', onStoreChange);
}

function writePreferenceToStorage(nextPref: ThemePreferenceV2, systemIsDark: boolean): void {
    const serialized = JSON.stringify(nextPref);
    cachedRawStorage = serialized;
    cachedNormalizedJson = serialized;

    const resolved = resolveThemeTokens(nextPref, systemIsDark);
    const vars = tokensToCssVars(resolved);
    cachedLegacyStorage = resolved.polarity;

    try {
        localStorage.setItem(THEME_STORAGE_KEY, serialized);
        localStorage.setItem(LEGACY_THEME_KEY, resolved.polarity);
        localStorage.setItem(
            THEME_VARS_CACHE_KEY,
            JSON.stringify({
                polarity: resolved.polarity,
                themeId: resolved.themeId,
                font: resolved.font,
                density: resolved.density,
                colorScheme: nextPref.mode === 'system' ? 'light dark' : resolved.polarity,
                themeColor: resolved.tokens.background,
                vars,
            }),
        );
    } catch {
        // Ignore restricted storage environments
    }

    window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}

function applyResolvedStateToDom(
    resolved: ResolvedThemeState,
    mode: ThemeMode,
    resolvedMotion: 'standard' | 'reduced',
): void {
    const root = document.documentElement;
    root.setAttribute('data-theme', resolved.polarity);
    root.setAttribute('data-theme-preset', resolved.themeId);
    root.setAttribute('data-font', resolved.font);
    root.setAttribute('data-density', resolved.density);
    root.setAttribute('data-motion', resolvedMotion);

    const vars = tokensToCssVars(resolved);
    for (const [prop, val] of Object.entries(vars)) {
        root.style.setProperty(prop, val);
    }

    const colorSchemeContent = mode === 'system' ? 'light dark' : resolved.polarity;
    let colorSchemeMeta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (!colorSchemeMeta) {
        colorSchemeMeta = document.createElement('meta');
        colorSchemeMeta.name = 'color-scheme';
        document.head.appendChild(colorSchemeMeta);
    }
    colorSchemeMeta.content = colorSchemeContent;

    const themeColor = resolved.tokens.background;
    const themeColorMetas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
    themeColorMetas.forEach((meta) => {
        meta.content = themeColor;
    });

    if (!document.querySelector('meta[name="theme-color"]:not([media])')) {
        const meta = document.createElement('meta');
        meta.name = 'theme-color';
        meta.setAttribute('data-theme-sync', 'true');
        meta.content = themeColor;
        document.head.appendChild(meta);
    }
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
    const { data: session, status } = useSession();
    const sessionUserId = (session?.user as { id?: string } | undefined)?.id ?? null;
    const syncedUserIdRef = useRef<string | null>(null);
    const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const rawPrefJson = useSyncExternalStore(
        subscribeTheme,
        readSerializedPrefFromStorage,
        getServerPrefJsonSnapshot,
    );
    const systemIsDark = useSyncExternalStore(
        subscribeSystemDark,
        getClientSystemDarkSnapshot,
        getServerSystemDarkSnapshot,
    );
    const systemPrefersReducedMotion = useSyncExternalStore(
        subscribeSystemReducedMotion,
        getClientSystemReducedMotionSnapshot,
        getServerSystemReducedMotionSnapshot,
    );

    const preference = useMemo<ThemePreferenceV2>(
        () => JSON.parse(rawPrefJson) as ThemePreferenceV2,
        [rawPrefJson],
    );

    const [previewOverride, setPreviewOverride] = useState<ThemePreviewOverride | null>(null);

    const resolved = useMemo<ResolvedThemeState>(() => {
        if (previewOverride) {
            const radius = previewOverride.radius ?? preference.radius;
            return {
                polarity: previewOverride.theme.polarity,
                themeId: previewOverride.theme.id,
                themeName: previewOverride.theme.name,
                isCustom: !previewOverride.theme.isPreset,
                tokens: buildResolvedTokens(
                    previewOverride.theme.colors,
                    previewOverride.theme.polarity,
                    radius,
                ),
                font: previewOverride.font ?? preference.font,
                density: previewOverride.density ?? preference.density,
                radius,
                motion: preference.motion,
            };
        }
        return resolveThemeTokens(preference, systemIsDark);
    }, [preference, systemIsDark, previewOverride]);

    const resolvedMotion: 'standard' | 'reduced' =
        preference.motion === 'reduced'
            ? 'reduced'
            : preference.motion === 'standard'
              ? 'standard'
              : systemPrefersReducedMotion
                ? 'reduced'
                : 'standard';

    useEffect(() => {
        applyResolvedStateToDom(
            resolved,
            previewOverride ? resolved.polarity : preference.mode,
            resolvedMotion,
        );
    }, [resolved, preference.mode, previewOverride, resolvedMotion]);

    // Refresh the pre-paint var cache whenever OS polarity shifts in system mode
    useEffect(() => {
        if (previewOverride) return;
        try {
            const resolvedSys = resolveThemeTokens(preference, systemIsDark);
            localStorage.setItem(
                THEME_VARS_CACHE_KEY,
                JSON.stringify({
                    polarity: resolvedSys.polarity,
                    themeId: resolvedSys.themeId,
                    font: resolvedSys.font,
                    density: resolvedSys.density,
                    colorScheme: preference.mode === 'system' ? 'light dark' : resolvedSys.polarity,
                    themeColor: resolvedSys.tokens.background,
                    vars: tokensToCssVars(resolvedSys),
                }),
            );
        } catch {
            // Ignore storage errors
        }
    }, [preference, systemIsDark, previewOverride]);

    const replacePreference = useCallback((nextPref: ThemePreferenceV2) => {
        const sanitized = sanitizeThemePreference(nextPref);
        writePreferenceToStorage(sanitized, getClientSystemDarkSnapshot());
    }, []);

    const scheduleServerSync = useCallback(
        (prefToSave: ThemePreferenceV2) => {
            if (status !== 'authenticated' || !sessionUserId) return;
            if (saveTimerRef.current) {
                clearTimeout(saveTimerRef.current);
            }
            saveTimerRef.current = setTimeout(() => {
                saveTimerRef.current = null;
                void fetch('/api/user/theme', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(prefToSave),
                }).catch(() => {
                    // Ignore network errors cleanly when offline
                });
            }, 500);
        },
        [status, sessionUserId],
    );

    useEffect(() => {
        return () => {
            if (saveTimerRef.current) {
                clearTimeout(saveTimerRef.current);
            }
        };
    }, []);

    // Sync per-user theme preference on authenticated session load
    useEffect(() => {
        if (status !== 'authenticated' || !sessionUserId) {
            if (status === 'unauthenticated') {
                syncedUserIdRef.current = null;
            }
            return;
        }
        if (syncedUserIdRef.current === sessionUserId) return;

        const controller = new AbortController();

        void (async () => {
            try {
                const res = await fetch('/api/user/theme', {
                    signal: controller.signal,
                    cache: 'no-store',
                });
                if (!res.ok) return;
                const payload = (await res.json()) as { preference?: ThemePreferenceV2 | null };
                if (controller.signal.aborted) return;

                syncedUserIdRef.current = sessionUserId;

                let hasLocalV2 = false;
                try {
                    hasLocalV2 = Boolean(localStorage.getItem(THEME_STORAGE_KEY));
                } catch {
                    hasLocalV2 = false;
                }

                const localPref = JSON.parse(readSerializedPrefFromStorage()) as ThemePreferenceV2;
                const serverPref = payload.preference ? sanitizeThemePreference(payload.preference) : null;

                if (serverPref && (!hasLocalV2 || serverPref.updatedAt > localPref.updatedAt)) {
                    replacePreference(serverPref);
                } else if (
                    hasLocalV2 &&
                    localPref.updatedAt > 0 &&
                    (!serverPref || localPref.updatedAt > serverPref.updatedAt)
                ) {
                    void fetch('/api/user/theme', {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(localPref),
                    }).catch(() => {});
                }
            } catch {
                // Ignore transient/offline fetch failures
            }
        })();

        return () => {
            controller.abort();
        };
    }, [status, sessionUserId, replacePreference]);

    const updatePreference = useCallback(
        (updater: (prev: ThemePreferenceV2) => ThemePreferenceV2) => {
            const current = JSON.parse(readSerializedPrefFromStorage()) as ThemePreferenceV2;
            const next = sanitizeThemePreference({
                ...updater(current),
                updatedAt: Date.now(),
            });
            writePreferenceToStorage(next, getClientSystemDarkSnapshot());
            scheduleServerSync(next);
        },
        [scheduleServerSync],
    );

    const setMode = useCallback(
        (mode: ThemeMode) => {
            updatePreference((prev) => {
                let activeThemeId = prev.activeThemeId;
                if (mode === 'light') {
                    const curr = findThemeById(prev, activeThemeId);
                    if (!curr || curr.polarity !== 'light') {
                        activeThemeId = prev.lightPresetId;
                    }
                } else if (mode === 'dark') {
                    const curr = findThemeById(prev, activeThemeId);
                    if (!curr || curr.polarity !== 'dark') {
                        activeThemeId = prev.darkPresetId;
                    }
                }
                return { ...prev, mode, activeThemeId };
            });
        },
        [updatePreference],
    );

    const setTheme = useCallback(
        (nextPolarity: ThemePolarity) => {
            setMode(nextPolarity);
        },
        [setMode],
    );

    const toggleTheme = useCallback(() => {
        const currentSysDark = getClientSystemDarkSnapshot();
        const current = resolveThemeTokens(
            JSON.parse(readSerializedPrefFromStorage()) as ThemePreferenceV2,
            currentSysDark,
        );
        const nextPolarity: ThemePolarity = current.polarity === 'light' ? 'dark' : 'light';
        setMode(nextPolarity);
    }, [setMode]);

    const setActiveTheme = useCallback(
        (themeId: string) => {
            updatePreference((prev) => {
                const target = findThemeById(prev, themeId);
                if (!target) return prev;
                const next: ThemePreferenceV2 = {
                    ...prev,
                    mode: target.polarity,
                    activeThemeId: target.id,
                    lightPresetId: target.polarity === 'light' ? target.id : prev.lightPresetId,
                    darkPresetId: target.polarity === 'dark' ? target.id : prev.darkPresetId,
                };
                if (target.font) next.font = target.font;
                if (target.density) next.density = target.density;
                if (target.radius) next.radius = target.radius;
                return next;
            });
        },
        [updatePreference],
    );

    const setSystemPair = useCallback(
        (lightPresetId: string, darkPresetId: string) => {
            updatePreference((prev) => {
                const lightTheme = findThemeById(prev, lightPresetId);
                const darkTheme = findThemeById(prev, darkPresetId);
                return {
                    ...prev,
                    lightPresetId:
                        lightTheme && lightTheme.polarity === 'light'
                            ? lightTheme.id
                            : prev.lightPresetId,
                    darkPresetId:
                        darkTheme && darkTheme.polarity === 'dark'
                            ? darkTheme.id
                            : prev.darkPresetId,
                };
            });
        },
        [updatePreference],
    );

    const setTypography = useCallback(
        (font: ThemeFontId) => {
            updatePreference((prev) => ({ ...prev, font }));
        },
        [updatePreference],
    );

    const setDensity = useCallback(
        (density: ThemeDensity) => {
            updatePreference((prev) => ({ ...prev, density }));
        },
        [updatePreference],
    );

    const setRadius = useCallback(
        (radius: ThemeRadius) => {
            updatePreference((prev) => ({ ...prev, radius }));
        },
        [updatePreference],
    );

    const setMotion = useCallback(
        (motion: ThemeMotion) => {
            updatePreference((prev) => ({ ...prev, motion }));
        },
        [updatePreference],
    );

    const saveCustomTheme = useCallback(
        (theme: CustomThemeDefinition, applyNow = true) => {
            updatePreference((prev) => {
                const sanitized = sanitizeCustomTheme({ ...theme, updatedAt: Date.now() });
                if (!sanitized) return prev;

                const idx = prev.customThemes.findIndex((t) => t.id === sanitized.id);
                const nextCustoms =
                    idx >= 0
                        ? prev.customThemes.map((t, i) => (i === idx ? sanitized : t))
                        : [sanitized, ...prev.customThemes].slice(0, MAX_CUSTOM_THEMES);

                if (!applyNow) {
                    return { ...prev, customThemes: nextCustoms };
                }

                return {
                    ...prev,
                    mode: sanitized.polarity,
                    activeThemeId: sanitized.id,
                    lightPresetId:
                        sanitized.polarity === 'light' ? sanitized.id : prev.lightPresetId,
                    darkPresetId:
                        sanitized.polarity === 'dark' ? sanitized.id : prev.darkPresetId,
                    font: sanitized.font ?? prev.font,
                    density: sanitized.density ?? prev.density,
                    radius: sanitized.radius ?? prev.radius,
                    customThemes: nextCustoms,
                };
            });
        },
        [updatePreference],
    );

    const deleteCustomTheme = useCallback(
        (themeId: string) => {
            updatePreference((prev) => {
                const nextCustoms = prev.customThemes.filter((t) => t.id !== themeId);
                const nextLight =
                    prev.lightPresetId === themeId ? 'daylight-slate' : prev.lightPresetId;
                const nextDark =
                    prev.darkPresetId === themeId ? 'obsidian-carbon' : prev.darkPresetId;
                const nextActive =
                    prev.activeThemeId === themeId
                        ? prev.mode === 'light'
                            ? nextLight
                            : nextDark
                        : prev.activeThemeId;

                return {
                    ...prev,
                    lightPresetId: nextLight,
                    darkPresetId: nextDark,
                    activeThemeId: nextActive,
                    customThemes: nextCustoms,
                };
            });
        },
        [updatePreference],
    );

    const applyPreviewTheme = useCallback((preview: ThemePreviewOverride | null) => {
        setPreviewOverride(preview);
    }, []);

    const allThemes = useMemo<ThemeDefinition[]>(
        () => (preference.customThemes.length > 0 ? getAllThemes(preference) : [...THEME_PRESETS]),
        [preference],
    );

    return (
        <ThemeContext.Provider
            value={{
                theme: resolved.polarity,
                toggleTheme,
                setTheme,
                mode: preference.mode,
                systemIsDark,
                preference,
                resolvedThemeId: resolved.themeId,
                resolvedThemeName: resolved.themeName,
                resolvedTokens: resolved.tokens,
                font: resolved.font,
                density: resolved.density,
                radius: resolved.radius,
                motion: preference.motion,
                resolvedMotion,
                allThemes,
                isPreviewActive: Boolean(previewOverride),
                setMode,
                setActiveTheme,
                setSystemPair,
                setTypography,
                setDensity,
                setRadius,
                setMotion,
                saveCustomTheme,
                deleteCustomTheme,
                applyPreviewTheme,
                replacePreference,
            }}
        >
            {children}
        </ThemeContext.Provider>
    );
}

export function useTheme() {
    const context = useContext(ThemeContext);
    if (context === undefined) {
        throw new Error('useTheme must be used within a ThemeProvider');
    }
    return context;
}
