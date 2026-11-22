'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import {
    MdCheck,
    MdDarkMode,
    MdLightMode,
    MdPalette,
    MdSettingsBrightness,
    MdTune,
} from 'react-icons/md';
import { useTheme } from '@/context/ThemeContext';
import { THEME_PRESETS, type ThemeMode } from '@/lib/themes';
import styles from './ThemeQuickSwitcher.module.css';

interface ThemeQuickSwitcherProps {
    collapsed?: boolean;
    onNavigate?: () => void;
}

const emptySubscribe = () => () => {};

export default function ThemeQuickSwitcher({
    collapsed = false,
    onNavigate,
}: ThemeQuickSwitcherProps) {
    const {
        mode,
        theme,
        resolvedThemeId,
        resolvedThemeName,
        resolvedTokens,
        preference,
        setMode,
        setActiveTheme,
    } = useTheme();

    const [open, setOpen] = useState(false);
    const wrapperRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);

    useEffect(() => {
        if (!open) return;

        const handlePointerDown = (event: MouseEvent) => {
            if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
                setOpen(false);
            }
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                setOpen(false);
                triggerRef.current?.focus();
            }
        };

        document.addEventListener('mousedown', handlePointerDown);
        document.addEventListener('keydown', handleKeyDown, true);
        return () => {
            document.removeEventListener('mousedown', handlePointerDown);
            document.removeEventListener('keydown', handleKeyDown, true);
        };
    }, [open]);

    const modes: Array<{ id: ThemeMode; label: string; icon: React.ReactNode }> = [
        { id: 'system', label: 'Auto', icon: <MdSettingsBrightness size={13} aria-hidden="true" /> },
        { id: 'light', label: 'Light', icon: <MdLightMode size={13} aria-hidden="true" /> },
        { id: 'dark', label: 'Dark', icon: <MdDarkMode size={13} aria-hidden="true" /> },
    ];

    const triggerLabel = mounted
        ? `Appearance: ${resolvedThemeName} (${theme})`
        : 'Theme & Appearance';

    return (
        <div
            ref={wrapperRef}
            className={`${styles.wrapper} ${collapsed ? styles.wrapperCollapsed : ''}`}
        >
            <button
                ref={triggerRef}
                type="button"
                className={styles.trigger}
                onClick={() => setOpen((prev) => !prev)}
                aria-label={triggerLabel}
                title={triggerLabel}
                aria-expanded={open}
                aria-haspopup="dialog"
            >
                <MdPalette size={18} aria-hidden="true" />
                {mounted && (
                    <span
                        className={styles.accentDot}
                        style={{ backgroundColor: resolvedTokens.primary }}
                        aria-hidden="true"
                    />
                )}
            </button>

            {open && (
                <div
                    role="dialog"
                    aria-label="Quick theme switcher"
                    className={`${styles.popover} ${collapsed ? styles.popoverCollapsed : ''}`}
                >
                    <div className={styles.popoverHeader}>
                        <span className={styles.popoverTitle}>Theme &amp; Appearance</span>
                        <span className={styles.polarityTag}>
                            {mode === 'system' ? `Auto · ${theme}` : theme}
                        </span>
                    </div>

                    <div className={styles.modeGroup} role="group" aria-label="Color mode">
                        {modes.map((m) => (
                            <button
                                key={m.id}
                                type="button"
                                className={styles.modePill}
                                aria-pressed={mode === m.id}
                                onClick={() => setMode(m.id)}
                            >
                                {m.icon}
                                <span>{m.label}</span>
                            </button>
                        ))}
                    </div>

                    <div className={styles.listSection}>
                        <div className={styles.sectionLabel}>Presets</div>
                        {THEME_PRESETS.map((preset) => {
                            const active = resolvedThemeId === preset.id;
                            return (
                                <button
                                    key={preset.id}
                                    type="button"
                                    className={`${styles.themeOption} ${active ? styles.themeOptionActive : ''}`}
                                    aria-pressed={active}
                                    onClick={() => setActiveTheme(preset.id)}
                                >
                                    <span className={styles.optionLeft}>
                                        <span
                                            className={styles.optionSwatch}
                                            style={{ backgroundColor: preset.colors.primary }}
                                            aria-hidden="true"
                                        />
                                        <span className={styles.optionName}>{preset.name}</span>
                                    </span>
                                    {active && <MdCheck size={14} aria-hidden="true" />}
                                </button>
                            );
                        })}

                        {preference.customThemes.length > 0 && (
                            <>
                                <div className={styles.sectionLabel}>Custom</div>
                                {preference.customThemes.map((custom) => {
                                    const active = resolvedThemeId === custom.id;
                                    return (
                                        <button
                                            key={custom.id}
                                            type="button"
                                            className={`${styles.themeOption} ${active ? styles.themeOptionActive : ''}`}
                                            aria-pressed={active}
                                            onClick={() => setActiveTheme(custom.id)}
                                        >
                                            <span className={styles.optionLeft}>
                                                <span
                                                    className={styles.optionSwatch}
                                                    style={{ backgroundColor: custom.colors.primary }}
                                                    aria-hidden="true"
                                                />
                                                <span className={styles.optionName}>{custom.name}</span>
                                            </span>
                                            {active && <MdCheck size={14} aria-hidden="true" />}
                                        </button>
                                    );
                                })}
                            </>
                        )}
                    </div>

                    <Link
                        href="/settings/appearance"
                        className={styles.studioLink}
                        onClick={() => {
                            setOpen(false);
                            onNavigate?.();
                        }}
                    >
                        <MdTune size={15} aria-hidden="true" />
                        <span>Open Theme Studio</span>
                    </Link>
                </div>
            )}
        </div>
    );
}
