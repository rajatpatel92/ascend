'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
    MdAdd,
    MdAutoFixHigh,
    MdBalance,
    MdClose,
    MdDeleteOutline,
    MdDownload,
    MdFastForward,
    MdPlayArrow,
    MdSave
} from 'react-icons/md';
import styles from '../page.module.css';
import { useModalBehavior } from '@/hooks/useModalBehavior';
import type { TargetConfig } from '@/lib/rebalance-planner';
import {
    validateGlidePathSchedule,
    type CategoryTargetConfig,
    type LookThroughTargetEntry,
    type RebalanceDimension,
    type RebalanceProfile
} from '@/lib/rebalance-extensions';
import {
    LOOK_THROUGH_PRESETS,
    getCanonicalBucketsForDimension,
    type LookThroughRebalanceDimension,
} from '@/lib/look-through-rebalancer';

function isLookThroughDimension(d: RebalanceDimension): d is LookThroughRebalanceDimension {
    return d === 'LOOKTHROUGH_GEO' || d === 'LOOKTHROUGH_SECTOR' || d === 'UNDERLYING_ASSET_CLASS';
}

function getDimensionLabel(d: RebalanceDimension): string {
    switch (d) {
        case 'CATEGORY': return 'Asset Type';
        case 'LOOKTHROUGH_GEO': return 'Geo (X-Ray)';
        case 'LOOKTHROUGH_SECTOR': return 'Sector (X-Ray)';
        case 'UNDERLYING_ASSET_CLASS': return 'Asset Class (X-Ray)';
        default: return 'Ticker';
    }
}

interface SearchSuggestion {
    symbol: string;
    name: string;
}

interface RebalancerConfigPanelProps {
    isOpen: boolean;
    onClose: () => void;
    dimension: RebalanceDimension;
    onChangeDimension: (dimension: RebalanceDimension) => void;
    targets: TargetConfig[];
    categoryTargets: CategoryTargetConfig[];
    lookThroughTargets: Record<string, LookThroughTargetEntry[]>;
    candidateTickers: Record<string, string>;
    concentrationCapEnabled: boolean;
    includeUnvestedEquity: boolean;
    maxSingleStockPercent: number;
    onChangeLookThroughTargets: (next: Record<string, LookThroughTargetEntry[]>) => void;
    onChangeCandidateTickers: (next: Record<string, string>) => void;
    onChangeConcentrationCapEnabled: (enabled: boolean) => void;
    onChangeIncludeUnvestedEquity: (enabled: boolean) => void;
    onChangeMaxSingleStockPercent: (pct: number) => void;
    onSeedLookThroughFromCurrent: (dim: LookThroughRebalanceDimension) => void;
    portfolioSymbols: string[];
    availableInvestmentTypes: string[];
    profiles: RebalanceProfile[];
    activeProfileId: string;
    bindFiltersToProfile: boolean;
    onToggleBindFilters: (bound: boolean) => void;
    onSelectProfile: (profileId: string) => void;
    onSaveAsNewProfile: (name: string) => void;
    onDeleteProfile: (profileId: string) => void;
    isSaving: boolean;
    isApplyingGlide: boolean;
    onChangeTargets: (targets: TargetConfig[]) => void;
    onChangeCategoryTargets: (targets: CategoryTargetConfig[]) => void;
    onSeedFromHoldings: () => void;
    onEqualWeight: () => void;
    onApplyCategoryTemplate: (template: '80_20' | '60_40') => void;
    onNormalizeTargets: () => void;
    onSimulateGlideStep: () => void;
    onApplyGlideStepNow: () => void;
    onSaveTargets: () => void;
}

export default function RebalancerConfigPanel({
    isOpen,
    onClose,
    dimension,
    onChangeDimension,
    targets,
    categoryTargets,
    lookThroughTargets,
    candidateTickers,
    concentrationCapEnabled,
    includeUnvestedEquity,
    maxSingleStockPercent,
    onChangeLookThroughTargets,
    onChangeCandidateTickers,
    onChangeConcentrationCapEnabled,
    onChangeIncludeUnvestedEquity,
    onChangeMaxSingleStockPercent,
    onSeedLookThroughFromCurrent,
    portfolioSymbols,
    availableInvestmentTypes,
    profiles,
    activeProfileId,
    bindFiltersToProfile,
    onToggleBindFilters,
    onSelectProfile,
    onSaveAsNewProfile,
    onDeleteProfile,
    isSaving,
    isApplyingGlide,
    onChangeTargets,
    onChangeCategoryTargets,
    onSeedFromHoldings,
    onEqualWeight,
    onApplyCategoryTemplate,
    onNormalizeTargets,
    onSimulateGlideStep,
    onApplyGlideStepNow,
    onSaveTargets
}: RebalancerConfigPanelProps) {
    const [activeSearchIndex, setActiveSearchIndex] = useState<number | null>(null);
    const [searchQuery, setSearchQuery] = useState('');
    const [searchResults, setSearchResults] = useState<SearchSuggestion[]>([]);
    const [isCreatingProfile, setIsCreatingProfile] = useState(false);
    const [newProfileName, setNewProfileName] = useState('');
    const drawerPanelRef = useRef<HTMLElement>(null);
    const closeBtnRef = useRef<HTMLButtonElement>(null);
    const previousFocusRef = useRef<HTMLElement | null>(null);

    const { handleOverlayPointerDown, handleOverlayPointerUp } = useModalBehavior({
        isOpen,
        onClose,
        disabled: isSaving || isApplyingGlide || activeSearchIndex !== null
    });

    // Manage focus into the drawer on open, restore on close, and trap Tab inside
    useEffect(() => {
        if (!isOpen) return;
        previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        closeBtnRef.current?.focus();

        const handleTrapKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && activeSearchIndex !== null) {
                event.preventDefault();
                event.stopPropagation();
                setActiveSearchIndex(null);
                return;
            }
            if (event.key !== 'Tab' || !drawerPanelRef.current) return;
            const focusables = drawerPanelRef.current.querySelectorAll<HTMLElement>(
                'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
            );
            if (focusables.length === 0) return;
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        };

        document.addEventListener('keydown', handleTrapKey);
        return () => {
            document.removeEventListener('keydown', handleTrapKey);
            previousFocusRef.current?.focus();
        };
    }, [isOpen, activeSearchIndex]);

    useEffect(() => {
        if (searchQuery.trim().length <= 1) {
            return;
        }

        const controller = new AbortController();
        const timer = setTimeout(async () => {
            try {
                const res = await fetch(`/api/search?q=${encodeURIComponent(searchQuery.trim())}`, {
                    signal: controller.signal
                });
                const data = await res.json();
                if (Array.isArray(data)) {
                    setSearchResults(data.slice(0, 5));
                }
            } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                console.error('Symbol search failed:', err);
            }
        }, 300);

        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [searchQuery]);

    const visibleSearchResults = searchQuery.trim().length > 1 ? searchResults : [];

    const totalTickerPercent = useMemo(
        () => targets.reduce((sum, t) => sum + (Number.isFinite(t.targetPercentage) ? t.targetPercentage : 0), 0),
        [targets]
    );

    const totalCategoryPercent = useMemo(
        () => categoryTargets.reduce((sum, t) => sum + (Number.isFinite(t.targetPercentage) ? t.targetPercentage : 0), 0),
        [categoryTargets]
    );

    const isLookThrough = isLookThroughDimension(dimension);
    const activeLookThroughRows = useMemo(() => {
        if (!isLookThroughDimension(dimension)) return [];
        const existing = lookThroughTargets[dimension];
        if (Array.isArray(existing) && existing.length > 0) return existing;
        return getCanonicalBucketsForDimension(dimension).map((bucket) => ({
            bucket,
            targetPercentage: 0,
        }));
    }, [dimension, lookThroughTargets]);

    const totalLookThroughPercent = useMemo(
        () => activeLookThroughRows.reduce((sum, r) => sum + (Number.isFinite(r.targetPercentage) ? r.targetPercentage : 0), 0),
        [activeLookThroughRows]
    );

    const activeTotalPercent =
        dimension === 'CATEGORY'
            ? totalCategoryPercent
            : isLookThrough
              ? totalLookThroughPercent
              : totalTickerPercent;

    const duplicateSymbols = useMemo(() => {
        const seen = new Set<string>();
        const dupes = new Set<string>();
        for (const t of targets) {
            const sym = t.symbol.trim().toUpperCase();
            if (!sym) continue;
            if (seen.has(sym)) dupes.add(sym);
            seen.add(sym);
        }
        return Array.from(dupes);
    }, [targets]);

    const duplicateCategories = useMemo(() => {
        const seen = new Set<string>();
        const dupes = new Set<string>();
        for (const ct of categoryTargets) {
            const key = ct.investmentType.trim().toUpperCase();
            if (!key) continue;
            if (seen.has(key)) dupes.add(ct.investmentType.trim());
            seen.add(key);
        }
        return Array.from(dupes);
    }, [categoryTargets]);

    const activeDuplicates =
        dimension === 'CATEGORY'
            ? duplicateCategories
            : isLookThrough
              ? []
              : duplicateSymbols;

    const glideReport = useMemo(() => validateGlidePathSchedule(targets), [targets]);

    const mergedInvestmentTypes = useMemo(() => {
        const set = new Set<string>(availableInvestmentTypes);
        categoryTargets.forEach((ct) => {
            if (ct.investmentType.trim()) set.add(ct.investmentType.trim());
        });
        if (set.size === 0) {
            ['ETF', 'Stock', 'Bond', 'Cash'].forEach((t) => set.add(t));
        }
        return Array.from(set).sort();
    }, [availableInvestmentTypes, categoryTargets]);

    const getFilteredPortfolioSymbols = (query: string) => {
        if (!query) return portfolioSymbols;
        const q = query.toLowerCase();
        return portfolioSymbols.filter((sym) => sym.toLowerCase().includes(q));
    };

    const handleTargetChange = (index: number, field: keyof TargetConfig, value: string) => {
        const next = targets.map((item, i) => {
            if (i !== index) return item;
            if (field === 'symbol') {
                return { ...item, symbol: value.toUpperCase() };
            }
            if (field === 'targetPercentage') {
                const num = parseFloat(value);
                return { ...item, targetPercentage: Number.isNaN(num) ? 0 : Math.max(0, num) };
            }
            const num = parseFloat(value);
            return { ...item, yearlyDriftAdjustment: value.trim() === '' || Number.isNaN(num) ? null : num };
        });
        onChangeTargets(next);
    };

    const handleCategoryChange = (index: number, field: keyof CategoryTargetConfig, value: string) => {
        const next = categoryTargets.map((item, i) => {
            if (i !== index) return item;
            if (field === 'investmentType') {
                return { ...item, investmentType: value };
            }
            const num = parseFloat(value);
            return { ...item, targetPercentage: Number.isNaN(num) ? 0 : Math.max(0, num) };
        });
        onChangeCategoryTargets(next);
    };

    const addTargetRow = () => {
        onChangeTargets([...targets, { symbol: '', targetPercentage: 0, yearlyDriftAdjustment: null }]);
    };

    const removeTargetRow = (index: number) => {
        onChangeTargets(targets.filter((_, i) => i !== index));
    };

    const addCategoryRow = () => {
        const unused = mergedInvestmentTypes.find(
            (typeName) => !categoryTargets.some((ct) => ct.investmentType.toUpperCase() === typeName.toUpperCase())
        );
        onChangeCategoryTargets([
            ...categoryTargets,
            { investmentType: unused || mergedInvestmentTypes[0] || 'ETF', targetPercentage: 0 }
        ]);
    };

    const removeCategoryRow = (index: number) => {
        onChangeCategoryTargets(categoryTargets.filter((_, i) => i !== index));
    };

    const submitNewProfile = () => {
        const trimmed = newProfileName.trim();
        if (!trimmed) return;
        onSaveAsNewProfile(trimmed);
        setNewProfileName('');
        setIsCreatingProfile(false);
    };

    const isSumValid = Math.abs(activeTotalPercent - 100) < 0.05;
    const hasActiveRows = dimension === 'CATEGORY'
        ? categoryTargets.some((c) => c.investmentType.trim() !== '')
        : isLookThrough
          ? activeLookThroughRows.some((r) => r.targetPercentage > 0)
          : targets.some((t) => t.symbol.trim() !== '');

    const updateLookThroughBucket = (bucket: string, val: number) => {
        if (!isLookThroughDimension(dimension)) return;
        const base = activeLookThroughRows.map((r) =>
            r.bucket === bucket ? { ...r, targetPercentage: Math.max(0, Math.min(100, Number.isFinite(val) ? val : 0)) } : r
        );
        onChangeLookThroughTargets({ ...lookThroughTargets, [dimension]: base });
    };

    const normalizeLookThrough = () => {
        if (!isLookThroughDimension(dimension) || totalLookThroughPercent <= 0) return;
        const scaled = activeLookThroughRows.map((r) => ({
            ...r,
            targetPercentage: Math.round((r.targetPercentage / totalLookThroughPercent) * 1000) / 10,
        }));
        const diff = 100 - scaled.reduce((s, r) => s + r.targetPercentage, 0);
        if (scaled.length > 0 && Math.abs(diff) > 0.001) {
            const idx = scaled.findIndex((r) => r.targetPercentage > 0);
            if (idx >= 0) scaled[idx].targetPercentage = Math.round((scaled[idx].targetPercentage + diff) * 10) / 10;
        }
        onChangeLookThroughTargets({ ...lookThroughTargets, [dimension]: scaled });
    };

    return (
        <AnimatePresence initial={false}>
            {isOpen && (
                <motion.div
                    className={styles.drawerOverlay}
                    role="presentation"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.18 }}
                    onPointerDown={handleOverlayPointerDown}
                    onPointerUp={handleOverlayPointerUp}
                >
                    <motion.aside
                        ref={drawerPanelRef}
                        className={styles.drawerPanel}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="target-studio-title"
                        initial={{ x: '100%' }}
                        animate={{ x: 0 }}
                        exit={{ x: '100%' }}
                        transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                    >
                        {/* Sticky Drawer Header */}
                        <div className={styles.drawerHeader}>
                            <div className={styles.drawerHeaderText}>
                                <h2 id="target-studio-title" className={styles.panelHeading}>
                                    Target &amp; Glide Path Studio
                                </h2>
                                <p className={styles.panelSubheading}>
                                    Edit strategy profiles, X-Ray look-through targets, single-stock concentration guardrails, and glide shifts.
                                </p>
                            </div>
                            <button
                                ref={closeBtnRef}
                                type="button"
                                className={styles.iconCloseBtn}
                                onClick={onClose}
                                aria-label="Close Target Studio"
                            >
                                <MdClose size={20} aria-hidden="true" />
                            </button>
                        </div>

                        {/* Scrollable Drawer Body */}
                        <div className={styles.drawerBody}>
                            {/* Profile Switcher & Account Filter Binding Bar */}
                            <div className={styles.profileBar}>
                                <div className={styles.profileBarLeft}>
                                    <label htmlFor="studio-profile-select" className={styles.profileLabel}>
                                        Profile
                                    </label>
                                    <select
                                        id="studio-profile-select"
                                        className={styles.profileSelect}
                                        value={activeProfileId}
                                        onChange={(e) => onSelectProfile(e.target.value)}
                                    >
                                        {profiles.map((p) => (
                                            <option key={p.id} value={p.id}>
                                                {p.name} ({getDimensionLabel(p.dimension)})
                                            </option>
                                        ))}
                                    </select>

                                    {!isCreatingProfile ? (
                                        <button
                                            type="button"
                                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                            onClick={() => setIsCreatingProfile(true)}
                                        >
                                            <MdAdd size={16} aria-hidden="true" />
                                            Save as New
                                        </button>
                                    ) : (
                                        <div className={styles.newProfileForm}>
                                            <input
                                                type="text"
                                                className={styles.compactInput}
                                                value={newProfileName}
                                                placeholder="e.g. TFSA Growth"
                                                aria-label="New profile name"
                                                onChange={(e) => setNewProfileName(e.target.value)}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') {
                                                        e.preventDefault();
                                                        submitNewProfile();
                                                    }
                                                }}
                                            />
                                            <button
                                                type="button"
                                                className={`${styles.primaryBtn} ${styles.compactBtn}`}
                                                onClick={submitNewProfile}
                                                disabled={!newProfileName.trim() || isSaving}
                                            >
                                                Create
                                            </button>
                                            <button
                                                type="button"
                                                className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                                onClick={() => {
                                                    setIsCreatingProfile(false);
                                                    setNewProfileName('');
                                                }}
                                            >
                                                Cancel
                                            </button>
                                        </div>
                                    )}

                                    {profiles.length > 1 && (
                                        <button
                                            type="button"
                                            className={styles.iconDeleteBtn}
                                            onClick={() => onDeleteProfile(activeProfileId)}
                                            disabled={isSaving}
                                            title="Delete selected profile"
                                            aria-label="Delete selected profile"
                                        >
                                            <MdDeleteOutline size={18} aria-hidden="true" />
                                        </button>
                                    )}
                                </div>

                                <label className={styles.bindFilterCheck}>
                                    <input
                                        type="checkbox"
                                        checked={bindFiltersToProfile}
                                        onChange={(e) => onToggleBindFilters(e.target.checked)}
                                    />
                                    <span>Bind current Account &amp; Investment filters to this profile</span>
                                </label>
                            </div>

                            {/* Single-Stock Concentration Guardrail */}
                            <div
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: '0.75rem',
                                    flexWrap: 'wrap',
                                    padding: '0.7rem 0.9rem',
                                    borderRadius: '10px',
                                    border: '1px solid var(--card-border)',
                                    background: 'var(--background)',
                                }}
                            >
                                <label className={styles.bindFilterCheck} style={{ margin: 0 }}>
                                    <input
                                        type="checkbox"
                                        checked={concentrationCapEnabled}
                                        onChange={(e) => onChangeConcentrationCapEnabled(e.target.checked)}
                                    />
                                    <span>
                                        <strong>Single-Stock Concentration Guard</strong> (cap direct + ETF look-through)
                                    </span>
                                </label>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                    <input
                                        type="range"
                                        min={2}
                                        max={50}
                                        step={0.5}
                                        disabled={!concentrationCapEnabled}
                                        value={maxSingleStockPercent}
                                        onChange={(e) => onChangeMaxSingleStockPercent(Number(e.target.value))}
                                        aria-label="Maximum single-stock look-through percentage"
                                    />
                                    <span style={{ fontSize: '0.82rem', fontWeight: 700, minWidth: '46px', textAlign: 'right' }}>
                                        {maxSingleStockPercent.toFixed(1)}%
                                    </span>
                                </div>
                                <label
                                    className={styles.bindFilterCheck}
                                    style={{
                                        margin: 0,
                                        flexBasis: '100%',
                                        paddingTop: '0.45rem',
                                        borderTop: '1px solid var(--card-border)',
                                        opacity: concentrationCapEnabled ? 1 : 0.6,
                                    }}
                                >
                                    <input
                                        type="checkbox"
                                        checked={includeUnvestedEquity}
                                        disabled={!concentrationCapEnabled}
                                        onChange={(e) => onChangeIncludeUnvestedEquity(e.target.checked)}
                                    />
                                    <span>
                                        <strong>Include Unvested Employer Equity</strong> (add unvested RSU/ESPP/option pipeline to cap check without altering liquid Net Worth)
                                    </span>
                                </label>
                            </div>

                            {/* Dimension + Quick Actions */}
                            <div className={styles.studioActions} style={{ flexWrap: 'wrap' }}>
                                <select
                                    aria-label="Target editing dimension"
                                    className={styles.profileSelect}
                                    value={dimension}
                                    onChange={(e) => onChangeDimension(e.target.value as RebalanceDimension)}
                                    style={{ minWidth: '185px' }}
                                >
                                    <option value="TICKER">By Ticker</option>
                                    <option value="CATEGORY">By Asset Type</option>
                                    <option value="LOOKTHROUGH_GEO">By Geography (X-Ray)</option>
                                    <option value="LOOKTHROUGH_SECTOR">By Sector (X-Ray)</option>
                                    <option value="UNDERLYING_ASSET_CLASS">By Asset Class (X-Ray)</option>
                                </select>

                                {isLookThrough && isLookThroughDimension(dimension) ? (
                                    <>
                                        <button
                                            type="button"
                                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                            onClick={() => onSeedLookThroughFromCurrent(dimension)}
                                        >
                                            <MdDownload size={16} aria-hidden="true" />
                                            Seed From Current X-Ray
                                        </button>
                                        {LOOK_THROUGH_PRESETS.filter((p) => p.dimension === dimension).map((preset) => (
                                            <button
                                                key={preset.id}
                                                type="button"
                                                className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                                onClick={() =>
                                                    onChangeLookThroughTargets({
                                                        ...lookThroughTargets,
                                                        [dimension]: [...preset.targets],
                                                    })
                                                }
                                            >
                                                {preset.label}
                                            </button>
                                        ))}
                                    </>
                                ) : (
                                    <>
                                        <button
                                            type="button"
                                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                            onClick={onSeedFromHoldings}
                                            disabled={portfolioSymbols.length === 0}
                                            title="Populate targets from your current portfolio weights"
                                        >
                                            <MdDownload size={16} aria-hidden="true" />
                                            Seed
                                        </button>

                                        <button
                                            type="button"
                                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                            onClick={onEqualWeight}
                                            disabled={portfolioSymbols.length === 0 && !hasActiveRows}
                                            title="Split 100% equally across active rows or current holdings"
                                        >
                                            <MdBalance size={16} aria-hidden="true" />
                                            Equal
                                        </button>

                                        {dimension === 'CATEGORY' && (
                                            <>
                                                <button
                                                    type="button"
                                                    className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                                    onClick={() => onApplyCategoryTemplate('80_20')}
                                                >
                                                    80/20
                                                </button>
                                                <button
                                                    type="button"
                                                    className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                                    onClick={() => onApplyCategoryTemplate('60_40')}
                                                >
                                                    60/40
                                                </button>
                                            </>
                                        )}
                                    </>
                                )}

                                {!isSumValid && activeTotalPercent > 0 && (
                                    <button
                                        type="button"
                                        className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                        onClick={isLookThrough ? normalizeLookThrough : onNormalizeTargets}
                                        title="Proportionally scale targets so they sum to 100%"
                                    >
                                        <MdAutoFixHigh size={16} aria-hidden="true" />
                                        Normalize 100%
                                    </button>
                                )}
                            </div>

                            {activeDuplicates.length > 0 && (
                                <div role="alert" className={styles.errorBanner} style={{ marginBottom: 0 }}>
                                    Duplicate entries detected ({activeDuplicates.join(', ')}). Merge or remove duplicates before saving.
                                </div>
                            )}

                            {hasActiveRows && !isSumValid && activeDuplicates.length === 0 && (
                                <div className={styles.warningBanner}>
                                    <span>
                                        Targets sum to <strong>{activeTotalPercent.toFixed(1)}%</strong> instead of 100%. Use <strong>Normalize 100%</strong> or adjust weights manually.
                                    </span>
                                </div>
                            )}

                            {dimension === 'TICKER' && glideReport.activeCount > 0 && (
                                <div className={styles.glideStatusStrip}>
                                    <div className={styles.glideStatusMeta}>
                                        <span className={`${styles.statusPill} ${styles.statusNeutral}`}>
                                            {glideReport.activeCount} Glide Rule{glideReport.activeCount === 1 ? '' : 's'}
                                        </span>
                                        <span className={styles.glideMetaItem}>
                                            Next: <strong>{glideReport.nextAdjustmentDate ?? 'After Save'}</strong>
                                        </span>
                                        {glideReport.hasNetDriftWarning ? (
                                            <span className={`${styles.statusPill} ${styles.statusWarning}`}>
                                                Net: {glideReport.netAnnualDrift > 0 ? '+' : ''}{glideReport.netAnnualDrift}%/yr
                                            </span>
                                        ) : (
                                            <span className={`${styles.statusPill} ${styles.statusPositive}`}>
                                                Net: 0.0%/yr
                                            </span>
                                        )}
                                    </div>

                                    <div className={styles.glideStatusActions}>
                                        <button
                                            type="button"
                                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                            onClick={onSimulateGlideStep}
                                        >
                                            <MdFastForward size={16} aria-hidden="true" />
                                            Sim +1Y
                                        </button>
                                        <button
                                            type="button"
                                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                            onClick={onApplyGlideStepNow}
                                            disabled={isApplyingGlide}
                                        >
                                            <MdPlayArrow size={16} aria-hidden="true" />
                                            {isApplyingGlide ? 'Applying...' : 'Apply +1Y'}
                                        </button>
                                    </div>
                                </div>
                            )}

                            {isLookThrough && isLookThroughDimension(dimension) ? (
                                <div className={styles.tableResponsive}>
                                    <table className={styles.table}>
                                        <thead>
                                            <tr>
                                                <th>Look-Through Bucket</th>
                                                <th>Target (%)</th>
                                                <th>Candidate Ticker (Optional)</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {activeLookThroughRows.map((row) => (
                                                <tr key={row.bucket}>
                                                    <td>
                                                        <strong>{row.bucket}</strong>
                                                    </td>
                                                    <td>
                                                        <input
                                                            type="number"
                                                            min={0}
                                                            max={100}
                                                            step="0.5"
                                                            className={styles.input}
                                                            value={row.targetPercentage}
                                                            aria-label={`Target percentage for ${row.bucket}`}
                                                            onChange={(e) => updateLookThroughBucket(row.bucket, Number(e.target.value))}
                                                        />
                                                    </td>
                                                    <td>
                                                        <input
                                                            type="text"
                                                            className={styles.input}
                                                            placeholder="e.g. XIC.TO"
                                                            value={candidateTickers[row.bucket] || ''}
                                                            aria-label={`Candidate execution ticker for ${row.bucket}`}
                                                            onChange={(e) =>
                                                                onChangeCandidateTickers({
                                                                    ...candidateTickers,
                                                                    [row.bucket]: e.target.value.toUpperCase(),
                                                                })
                                                            }
                                                        />
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                    <small className={styles.fieldHint} style={{ display: 'block', marginTop: '0.5rem' }}>
                                        The solver optimizes trades across your held ETFs/stocks (and any candidate ticker above) to minimize squared exposure error. Missing fund metadata is isolated into <strong>Unattributed</strong>.
                                    </small>
                                </div>
                            ) : dimension === 'TICKER' ? (
                                <>
                                    <div className={styles.tableResponsive}>
                                        <table className={styles.table}>
                                            <thead>
                                                <tr>
                                                    <th>Symbol</th>
                                                    <th>Target (%)</th>
                                                    <th>Glide (%/yr)*</th>
                                                    <th style={{ width: '44px' }} aria-label="Remove row" />
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {targets.length === 0 ? (
                                                    <tr>
                                                        <td colSpan={4} style={{ textAlign: 'center', color: 'var(--text-secondary)', padding: '1.75rem 1rem' }}>
                                                            No ticker targets defined yet. Click <strong>Seed</strong> or <strong>+ Add Asset</strong>.
                                                        </td>
                                                    </tr>
                                                ) : (
                                                    targets.map((t, i) => {
                                                        const filteredPortSymbols = getFilteredPortfolioSymbols(t.symbol);
                                                        return (
                                                            <tr key={i}>
                                                                <td>
                                                                    <div className={styles.autocompleteWrap}>
                                                                        <input
                                                                            className={styles.input}
                                                                            value={t.symbol}
                                                                            placeholder="e.g. VFV.TO"
                                                                            aria-label={`Symbol row ${i + 1}`}
                                                                            onChange={(e) => {
                                                                                handleTargetChange(i, 'symbol', e.target.value);
                                                                                setSearchQuery(e.target.value);
                                                                            }}
                                                                            onFocus={() => {
                                                                                setActiveSearchIndex(i);
                                                                                setSearchQuery(t.symbol);
                                                                            }}
                                                                            onBlur={() => {
                                                                                setTimeout(() => {
                                                                                    setActiveSearchIndex((curr) => (curr === i ? null : curr));
                                                                                }, 180);
                                                                            }}
                                                                        />
                                                                        {activeSearchIndex === i && (
                                                                            <div className={styles.autocompleteMenu}>
                                                                                {filteredPortSymbols.length > 0 && (
                                                                                    <div>
                                                                                        <div className={styles.autocompleteSectionTitle}>
                                                                                            Portfolio Symbols
                                                                                        </div>
                                                                                        {filteredPortSymbols.map((sym) => (
                                                                                            <button
                                                                                                key={sym}
                                                                                                type="button"
                                                                                                className={styles.autocompleteOption}
                                                                                                onMouseDown={(e) => {
                                                                                                    e.preventDefault();
                                                                                                    handleTargetChange(i, 'symbol', sym);
                                                                                                    setActiveSearchIndex(null);
                                                                                                }}
                                                                                            >
                                                                                                <strong>{sym}</strong>
                                                                                                <span className={styles.autocompleteName}>Held</span>
                                                                                            </button>
                                                                                        ))}
                                                                                    </div>
                                                                                )}

                                                                                {visibleSearchResults.length > 0 && (
                                                                                    <div>
                                                                                        <div className={styles.autocompleteSectionTitle}>
                                                                                            Global Search
                                                                                        </div>
                                                                                        {visibleSearchResults.map((res) => (
                                                                                            <button
                                                                                                key={res.symbol}
                                                                                                type="button"
                                                                                                className={styles.autocompleteOption}
                                                                                                onMouseDown={(e) => {
                                                                                                    e.preventDefault();
                                                                                                    handleTargetChange(i, 'symbol', res.symbol);
                                                                                                    setActiveSearchIndex(null);
                                                                                                }}
                                                                                            >
                                                                                                <strong>{res.symbol}</strong>
                                                                                                <span className={styles.autocompleteName}>{res.name}</span>
                                                                                            </button>
                                                                                        ))}
                                                                                    </div>
                                                                                )}

                                                                                {filteredPortSymbols.length === 0 && visibleSearchResults.length === 0 && (
                                                                                    <div style={{ padding: '0.6rem', fontSize: '0.82rem', color: 'var(--text-secondary)', textAlign: 'center' }}>
                                                                                        No matching symbols
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                        )}
                                                                    </div>
                                                                </td>
                                                                <td>
                                                                    <input
                                                                        type="number"
                                                                        min={0}
                                                                        max={100}
                                                                        step="0.1"
                                                                        className={styles.input}
                                                                        value={t.targetPercentage}
                                                                        aria-label={`Target percentage for ${t.symbol || `row ${i + 1}`}`}
                                                                        onChange={(e) => handleTargetChange(i, 'targetPercentage', e.target.value)}
                                                                    />
                                                                </td>
                                                                <td>
                                                                    <input
                                                                        type="number"
                                                                        step="0.1"
                                                                        className={styles.input}
                                                                        value={t.yearlyDriftAdjustment ?? ''}
                                                                        placeholder="e.g. -0.5"
                                                                        aria-label={`Yearly glide path adjustment for ${t.symbol || `row ${i + 1}`}`}
                                                                        onChange={(e) => handleTargetChange(i, 'yearlyDriftAdjustment', e.target.value)}
                                                                    />
                                                                </td>
                                                                <td>
                                                                    <button
                                                                        type="button"
                                                                        className={styles.iconDeleteBtn}
                                                                        onClick={() => removeTargetRow(i)}
                                                                        aria-label={`Remove ${t.symbol || `row ${i + 1}`}`}
                                                                        title="Remove asset"
                                                                    >
                                                                        <MdDeleteOutline size={18} aria-hidden="true" />
                                                                    </button>
                                                                </td>
                                                            </tr>
                                                        );
                                                    })
                                                )}
                                            </tbody>
                                        </table>
                                    </div>

                                    <div className={styles.studioFooter}>
                                        <button
                                            type="button"
                                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                            onClick={addTargetRow}
                                        >
                                            <MdAdd size={18} aria-hidden="true" />
                                            Add Asset
                                        </button>
                                        <small className={styles.fieldHint}>
                                            *Shifts automatically each year via the scheduled glide-path job.
                                        </small>
                                    </div>
                                </>
                            ) : (
                                <>
                                    <div className={styles.tableResponsive}>
                                        <table className={styles.table}>
                                            <thead>
                                                <tr>
                                                    <th>Asset Type</th>
                                                    <th>Target (%)</th>
                                                    <th style={{ width: '44px' }} aria-label="Remove row" />
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {categoryTargets.length === 0 ? (
                                                    <tr>
                                                        <td colSpan={3} style={{ textAlign: 'center', color: 'var(--text-secondary)', padding: '1.75rem 1rem' }}>
                                                            No Asset Type targets defined yet. Click <strong>Seed</strong>, <strong>80/20</strong>, or <strong>+ Add Asset Type</strong>.
                                                        </td>
                                                    </tr>
                                                ) : (
                                                    categoryTargets.map((ct, i) => (
                                                        <tr key={i}>
                                                            <td>
                                                                <select
                                                                    className={styles.input}
                                                                    value={ct.investmentType}
                                                                    aria-label={`Asset type row ${i + 1}`}
                                                                    onChange={(e) => handleCategoryChange(i, 'investmentType', e.target.value)}
                                                                >
                                                                    {mergedInvestmentTypes.map((typeName) => (
                                                                        <option key={typeName} value={typeName}>
                                                                            {typeName}
                                                                        </option>
                                                                    ))}
                                                                </select>
                                                            </td>
                                                            <td>
                                                                <input
                                                                    type="number"
                                                                    min={0}
                                                                    max={100}
                                                                    step="0.1"
                                                                    className={styles.input}
                                                                    value={ct.targetPercentage}
                                                                    aria-label={`Target percentage for ${ct.investmentType || `row ${i + 1}`}`}
                                                                    onChange={(e) => handleCategoryChange(i, 'targetPercentage', e.target.value)}
                                                                />
                                                            </td>
                                                            <td>
                                                                <button
                                                                    type="button"
                                                                    className={styles.iconDeleteBtn}
                                                                    onClick={() => removeCategoryRow(i)}
                                                                    aria-label={`Remove ${ct.investmentType || `row ${i + 1}`}`}
                                                                    title="Remove asset type"
                                                                >
                                                                    <MdDeleteOutline size={18} aria-hidden="true" />
                                                                </button>
                                                            </td>
                                                        </tr>
                                                    ))
                                                )}
                                            </tbody>
                                        </table>
                                    </div>

                                    <div className={styles.studioFooter}>
                                        <button
                                            type="button"
                                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                            onClick={addCategoryRow}
                                        >
                                            <MdAdd size={18} aria-hidden="true" />
                                            Add Asset Type
                                        </button>
                                        <small className={styles.fieldHint}>
                                            Distributes class trades pro-rata across constituent tickers.
                                        </small>
                                    </div>
                                </>
                            )}
                        </div>

                        {/* Sticky Drawer Footer */}
                        <div className={styles.drawerFooter}>
                            <span
                                className={`${styles.statusPill} ${
                                    isSumValid
                                        ? styles.statusPositive
                                        : activeTotalPercent === 0
                                            ? styles.statusNeutral
                                            : styles.statusWarning
                                }`}
                            >
                                Allocated: {activeTotalPercent.toFixed(1)}%
                            </span>

                            <div className={styles.drawerFooterActions}>
                                <button
                                    type="button"
                                    className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                    onClick={onClose}
                                    disabled={isSaving}
                                >
                                    Close
                                </button>
                                <button
                                    type="button"
                                    className={`${styles.primaryBtn} ${styles.compactBtn}`}
                                    onClick={onSaveTargets}
                                    disabled={isSaving || activeDuplicates.length > 0}
                                >
                                    <MdSave size={16} aria-hidden="true" />
                                    {isSaving ? 'Saving...' : 'Save Profile'}
                                </button>
                            </div>
                        </div>
                    </motion.aside>
                </motion.div>
            )}
        </AnimatePresence>
    );
}
