'use client';

import React, { createContext, useCallback, useContext, useEffect, useSyncExternalStore } from 'react';

type Theme = 'light' | 'dark';

interface ThemeContextType {
    theme: Theme;
    toggleTheme: () => void;
    setTheme: (theme: Theme) => void;
}

const THEME_CHANGE_EVENT = 'ascend-theme-change';
const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

function getServerSnapshot(): Theme {
    return 'light';
}

function getClientThemeSnapshot(): Theme {
    try {
        const savedTheme = localStorage.getItem('theme');
        if (savedTheme === 'light' || savedTheme === 'dark') {
            return savedTheme;
        }
    } catch {
        // Ignore storage access errors and fall back to OS preference
    }

    if (typeof window !== 'undefined' && window.matchMedia?.(DARK_MEDIA_QUERY).matches) {
        return 'dark';
    }

    return 'light';
}

function subscribeTheme(onStoreChange: () => void): () => void {
    const handleStorage = (event: StorageEvent) => {
        if (event.key === 'theme' || event.key === null) {
            onStoreChange();
        }
    };

    const handleThemeChange = () => {
        onStoreChange();
    };

    const mediaQuery =
        typeof window !== 'undefined' && window.matchMedia
            ? window.matchMedia(DARK_MEDIA_QUERY)
            : null;

    window.addEventListener('storage', handleStorage);
    window.addEventListener(THEME_CHANGE_EVENT, handleThemeChange);
    mediaQuery?.addEventListener('change', handleThemeChange);

    return () => {
        window.removeEventListener('storage', handleStorage);
        window.removeEventListener(THEME_CHANGE_EVENT, handleThemeChange);
        mediaQuery?.removeEventListener('change', handleThemeChange);
    };
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
    const theme = useSyncExternalStore(
        subscribeTheme,
        getClientThemeSnapshot,
        getServerSnapshot,
    );

    useEffect(() => {
        document.documentElement.setAttribute('data-theme', theme);

        const themeColor = theme === 'dark' ? '#09090b' : '#f8fafc';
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
    }, [theme]);

    const setTheme = useCallback((nextTheme: Theme) => {
        try {
            localStorage.setItem('theme', nextTheme);
        } catch {
            // Ignore storage access errors
        }
        window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
    }, []);

    const toggleTheme = useCallback(() => {
        const nextTheme: Theme = getClientThemeSnapshot() === 'light' ? 'dark' : 'light';
        setTheme(nextTheme);
    }, [setTheme]);

    return (
        <ThemeContext.Provider value={{ theme, toggleTheme, setTheme }}>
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
