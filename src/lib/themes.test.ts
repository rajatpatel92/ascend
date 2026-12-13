import test from 'node:test';
import assert from 'node:assert/strict';
import {
    THEME_PRESETS,
    auditThemeContrast,
    autoFixThemeColors,
    buildResolvedTokens,
    contrastRatio,
    createDefaultThemePreference,
    deriveColorsFromCoreInput,
    normalizeHex,
    parseImportedCustomTheme,
    pickContrastingText,
    resolveThemeTokens,
    sanitizeThemePreference,
    serializeCustomThemeForExport,
    tokensToCssVars,
} from './themes.ts';

test('all 6 built-in presets pass WCAG 2.1 AA contrast audit', () => {
    assert.equal(THEME_PRESETS.length, 6);
    const ids = THEME_PRESETS.map((p) => p.id);
    assert.deepEqual(ids, [
        'daylight-slate',
        'obsidian-carbon',
        'solarized',
        'nordic-frost',
        'warm-paper',
        'bloomberg-amber',
    ]);

    for (const preset of THEME_PRESETS) {
        const resolved = buildResolvedTokens(preset.colors, preset.polarity);
        const checks = auditThemeContrast(resolved);
        for (const check of checks) {
            assert.equal(
                check.pass,
                true,
                `${preset.id} failed ${check.id}: ${check.ratio.toFixed(2)} < ${check.minRatio}`,
            );
        }
    }
});

test('pickContrastingText picks dark ink for bright accents like Bloomberg Amber', () => {
    assert.equal(pickContrastingText('#f59e0b'), '#09090b');
    assert.equal(pickContrastingText('#38bdf8'), '#09090b');
    assert.equal(pickContrastingText('#2563eb'), '#ffffff');
    assert.equal(pickContrastingText('#0f766e'), '#ffffff');
    assert.ok(contrastRatio('#09090b', '#f59e0b') >= 4.5);
});

test('autoFixThemeColors repairs failing low-contrast custom palettes', () => {
    const broken = {
        background: '#475569',
        cardBg: '#334155',
        sidebarBg: '#475569',
        primary: '#3b4a5e',
        heroStart: '#3b4a5e',
        heroEnd: '#1e293b',
        textPrimary: '#64748b',
        textSecondary: '#475569',
        cardBorder: '#3f4d61',
        positive: '#10b981',
        negative: '#ef4444',
    };

    const brokenResolved = buildResolvedTokens(broken, 'light');
    assert.ok(auditThemeContrast(brokenResolved).some((c) => !c.pass));

    const fixed = autoFixThemeColors(broken, 'light');
    const fixedResolved = buildResolvedTokens(fixed, 'light');
    for (const check of auditThemeContrast(fixedResolved)) {
        assert.equal(check.pass, true, `Auto-fix failed ${check.id}: ${check.ratio}`);
    }
});

test('sanitizeThemePreference rejects CSS injection payloads and caps custom themes', () => {
    const hostile = {
        mode: 'invalid-mode',
        activeThemeId: 'javascript:alert(1)',
        lightPresetId: 'obsidian-carbon', // wrong polarity for lightPresetId!
        darkPresetId: 'solarized',
        font: 'comic-sans',
        density: 'ultra',
        radius: 'circle',
        motion: 'bounce',
        customThemes: Array.from({ length: 20 }, (_, i) => ({
            id: `custom-${i}`,
            name: `Theme <script>${i}\u0007`,
            polarity: 'dark',
            colors: {
                primary: i === 0 ? 'red; background: url(https://evil.test)' : '#22c55e',
                background: '#09090b',
                cardBg: '#121215',
                sidebarBg: '#050506',
                heroEnd: '#064e3b',
            },
        })),
        updatedAt: 123456,
    };

    const clean = sanitizeThemePreference(hostile);
    assert.equal(clean.mode, 'system');
    assert.equal(clean.lightPresetId, 'daylight-slate');
    assert.equal(clean.darkPresetId, 'solarized');
    assert.equal(clean.font, 'sans');
    assert.equal(clean.density, 'comfortable');
    assert.equal(clean.radius, 'balanced');
    assert.equal(clean.motion, 'system');
    assert.equal(clean.customThemes.length, 12);
    assert.equal(clean.customThemes[0].name, 'Theme script0');
    assert.match(clean.customThemes[0].colors.primary, /^#[0-9a-f]{6}$/);
});

test('parseImportedCustomTheme validates JSON cleanly and round-trips exports', () => {
    const badJson = parseImportedCustomTheme('{not json');
    assert.ok('error' in badJson);

    const missingHex = parseImportedCustomTheme(
        JSON.stringify({
            name: 'Injection',
            polarity: 'dark',
            colors: {
                primary: 'rgb(0,0,0); --x: 1',
                background: '#000000',
                cardBg: '#111111',
            },
        }),
    );
    assert.ok('error' in missingHex);

    assert.equal(normalizeHex('  #3B82F6 '), '#3b82f6');
    assert.equal(normalizeHex('#fff'), null);

    const base = createDefaultThemePreference('dark');
    const derivedColors = deriveColorsFromCoreInput({
        polarity: 'dark',
        primary: '#f59e0b',
        background: '#0a0a0c',
        cardBg: '#141418',
        sidebarBg: '#070709',
        heroEnd: '#451a03',
    });
    assert.equal(derivedColors.heroStart, '#f59e0b');
    const custom = {
        id: 'my-amber',
        name: 'My Amber Desk',
        description: 'Custom desk',
        polarity: 'dark' as const,
        isPreset: false as const,
        colors: derivedColors,
        updatedAt: 1000,
    };
    const exported = serializeCustomThemeForExport(custom);
    const reimported = parseImportedCustomTheme(exported);
    assert.ok(!('error' in reimported));
    if (!('error' in reimported)) {
        assert.equal(reimported.name, 'My Amber Desk');
        assert.equal(reimported.colors.primary, THEME_PRESETS[5].colors.primary);
    }
    assert.equal(base.mode, 'dark');
});

test('resolveThemeTokens pairs light/dark presets in system mode and produces safe CSS vars', () => {
    const pref = sanitizeThemePreference({
        mode: 'system',
        lightPresetId: 'warm-paper',
        darkPresetId: 'bloomberg-amber',
        font: 'mono',
        density: 'compact',
        radius: 'sharp',
        motion: 'reduced',
    });

    const lightResolved = resolveThemeTokens(pref, false);
    assert.equal(lightResolved.polarity, 'light');
    assert.equal(lightResolved.themeId, 'warm-paper');
    assert.equal(lightResolved.font, 'mono');
    assert.equal(lightResolved.density, 'compact');
    assert.equal(lightResolved.motion, 'reduced');
    assert.equal(lightResolved.tokens.radiusCardPx, 8);

    const standardPref = sanitizeThemePreference({ motion: 'standard' });
    assert.equal(standardPref.motion, 'standard');
    assert.equal(createDefaultThemePreference('light').motion, 'system');

    const darkResolved = resolveThemeTokens(pref, true);
    assert.equal(darkResolved.polarity, 'dark');
    assert.equal(darkResolved.themeId, 'bloomberg-amber');
    assert.equal(darkResolved.tokens.onPrimary, '#09090b');

    const cssVars = tokensToCssVars(darkResolved);
    for (const [k, v] of Object.entries(cssVars)) {
        assert.ok(k.startsWith('--'));
        assert.match(v, /^#[0-9a-f]{6}$|^rgba?\([0-9.,\s]+\)$|^\d+px$/);
    }
});
