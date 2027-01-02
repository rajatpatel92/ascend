'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import styles from './page.module.css';
import { useCurrency } from '@/context/CurrencyContext';
import ReportFilters, { type FilterOptions } from '@/components/ReportFilters';
import { FadeInContent, AnimatedNumber, SlidingIndicator, CollapsibleBanner } from '@/components/MotionPrimitives';
import usePersistentState from '@/hooks/usePersistentState';
import { useLiveSync } from '@/hooks/useLiveSync';
import { emitLiveSyncEvent } from '@/lib/live-sync';
import { MdClose, MdExpandLess, MdExpandMore, MdSettings, MdWarningAmber } from 'react-icons/md';
import {
    computeRebalancePlan,
    formatShareCount,
    normalizeTargetsTo100,
    seedTargetsFromHoldings,
    type PlannedRebalanceRow,
    type RebalanceItem,
    type RebalanceMode,
    type TargetConfig
} from '@/lib/rebalance-planner';
import {
    allocatePlanAcrossAccounts,
    buildEqualWeightTargets,
    computeCategoryRebalancePlan,
    getTaxStatusLabel,
    normalizeCategoryTargetsTo100,
    seedCategoryTargetsFromHoldings,
    simulateGlideStep,
    type CategoryTargetConfig,
    type EligibleAccountInfo,
    type FundingSource,
    type LookThroughTargetEntry,
    type PlannedCategoryRow,
    type RebalanceDimension,
    type RebalanceProfile,
    type RebalanceProfileStore,
    type TaxStatus
} from '@/lib/rebalance-extensions';
import {
    applyConcentrationGuard,
    evaluateSingleStockConcentration,
    solveLookThroughRebalance,
    type LookThroughRebalanceDimension,
} from '@/lib/look-through-rebalancer';
import type { UnderlyingHoldingEntry } from '@/lib/issuers/types';
import {
    buildTaxStatusMap,
    type AccountTypeTaxConfig,
    type OwnerAccountTypeRoomSummary
} from '@/lib/contribution-limits';
import {
    computeDriftStripWeight,
    shouldShowDriftStripLabel
} from '@/lib/rebalance-strip';
import StrategyCommandBar, { type IdleCashAccountItem } from './_components/StrategyCommandBar';
import ContributionRoomStrip from './_components/ContributionRoomStrip';
import RebalancerCharts from './_components/RebalancerCharts';
import RebalancerConfigPanel from './_components/RebalancerConfigPanel';

type ChecklistFilter = 'ALL' | 'ACTIONABLE' | 'BUY' | 'SELL' | 'HOLD';

function isLookThroughDim(d: RebalanceDimension): d is LookThroughRebalanceDimension {
    return d === 'LOOKTHROUGH_GEO' || d === 'LOOKTHROUGH_SECTOR' || d === 'UNDERLYING_ASSET_CLASS';
}

function getTaxTierClassName(status: TaxStatus): string {
    if (status === 'TAX_FREE') return styles.taxTierFree;
    if (status === 'TAX_DEFERRED') return styles.taxTierDeferred;
    return styles.taxTierTaxable;
}

function getFundingBadge(source: FundingSource | undefined, capYear?: number | null) {
    if (source === 'INTERNAL_PROCEEDS') {
        return { label: 'Internal Proceeds', className: styles.fundingInternal };
    }
    if (source === 'INTERNAL_CASH') {
        return { label: 'Idle Cash ($0 Room)', className: styles.fundingInternal };
    }
    if (source === 'MIXED') {
        return { label: capYear ? `Mixed Funding (${capYear})` : 'Mixed Funding', className: styles.fundingOverflow };
    }
    if (source === 'OVERFLOW') {
        return { label: capYear ? `Overflow (${capYear})` : 'Overflow', className: styles.fundingOverflow };
    }
    if (source === 'NEW_CONTRIBUTION') {
        return { label: capYear ? `New Contrib (${capYear})` : 'New Contrib', className: styles.fundingNew };
    }
    return null;
}

function enrichTargetTimestamps(
    targetList: TargetConfig[],
    items: RebalanceItem[],
    profileUpdatedAt?: string
): TargetConfig[] {
    const itemMap = new Map(items.map((item) => [item.symbol.toUpperCase(), item]));
    const profileTime = profileUpdatedAt ? new Date(profileUpdatedAt).getTime() : 0;

    return targetList.map((t) => {
        const match = itemMap.get(t.symbol.trim().toUpperCase());
        const matchAdjTime = match?.lastAdjustmentDate ? new Date(match.lastAdjustmentDate).getTime() : 0;
        const targetAdjTime = t.lastAdjustmentDate ? new Date(t.lastAdjustmentDate).getTime() : 0;
        const dbAdjustedAfterProfile = Boolean(
            match &&
            matchAdjTime > 0 &&
            (matchAdjTime > targetAdjTime || (profileTime > 0 && matchAdjTime > profileTime))
        );

        return {
            ...t,
            targetPercentage: dbAdjustedAfterProfile && match ? match.targetPercent : t.targetPercentage,
            lastAdjustmentDate: match?.lastAdjustmentDate ?? t.lastAdjustmentDate ?? null,
            createdAt: match?.createdAt ?? t.createdAt ?? null
        };
    });
}

export default function RebalancerPage() {
    const { format, currency } = useCurrency();

    const [rebalanceData, setRebalanceData] = useState<RebalanceItem[] | null>(null);
    const [accountTypeConfigs, setAccountTypeConfigs] = useState<AccountTypeTaxConfig[]>([]);
    const [eligibleAccounts, setEligibleAccounts] = useState<EligibleAccountInfo[]>([]);
    const [contributionRoom, setContributionRoom] = useState<OwnerAccountTypeRoomSummary[]>([]);
    const [fxWarnings, setFxWarnings] = useState<string[]>([]);
    const [idleCashDisplay, setIdleCashDisplay] = useState<number>(0);
    const [idleCashByAccount, setIdleCashByAccount] = useState<IdleCashAccountItem[]>([]);
    const [dataCurrency, setDataCurrency] = useState<string>('');
    const [knownSymbols, setKnownSymbols] = useState<string[]>([]);
    const [configuredInvestmentTypes, setConfiguredInvestmentTypes] = useState<string[]>([]);

    const [profiles, setProfiles] = useState<RebalanceProfile[]>([]);
    const [activeProfileId, setActiveProfileId] = useState<string>('default');
    const [dimension, setDimension] = useState<RebalanceDimension>('TICKER');
    const [targets, setTargets] = useState<TargetConfig[]>([]);
    const [categoryTargets, setCategoryTargets] = useState<CategoryTargetConfig[]>([]);
    const [lookThroughTargets, setLookThroughTargets] = useState<Record<string, LookThroughTargetEntry[]>>({});
    const [candidateTickers, setCandidateTickers] = useState<Record<string, string>>({});
    const [concentrationCapEnabled, setConcentrationCapEnabled] = useState(false);
    const [includeUnvestedEquity, setIncludeUnvestedEquity] = useState(false);
    const [unvestedConstituents, setUnvestedConstituents] = useState<
        Array<{ symbol: string; name: string; type: 'EQUITY'; value: number; currency: string }>
    >([]);
    const [maxSingleStockPercent, setMaxSingleStockPercent] = useState(7.5);
    const [overriddenCapSymbols, setOverriddenCapSymbols] = useState<Set<string>>(() => new Set());
    const [cooldownBySymbol, setCooldownBySymbol] = useState<
        Map<string, { safeRebuyDate: string; daysRemaining: number; proxySymbol: string | null }>
    >(() => new Map());
    const [swappedProxyBySymbol, setSwappedProxyBySymbol] = useState<Record<string, string>>({});
    const [bindFiltersToProfile, setBindFiltersToProfile] = useState(false);
    const [syncTick, setSyncTick] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            try {
                const res = await fetch(`/api/analytics/tax-alpha?currency=${encodeURIComponent(currency)}`, {
                    signal: controller.signal,
                    cache: 'no-store',
                });
                if (!res.ok) return;
                const payload = await res.json();
                if (controller.signal.aborted || !Array.isArray(payload?.activeCooldowns)) return;
                const map = new Map<string, { safeRebuyDate: string; daysRemaining: number; proxySymbol: string | null }>();
                for (const cd of payload.activeCooldowns) {
                    const sym = String(cd?.symbol || '').trim().toUpperCase();
                    if (!sym) continue;
                    map.set(sym, {
                        safeRebuyDate: String(cd.safeRebuyDate || ''),
                        daysRemaining: Number(cd.daysRemaining) || 0,
                        proxySymbol: cd.suggestedProxies?.[0]?.proxySymbol || null,
                    });
                }
                setCooldownBySymbol(map);
            } catch {
                // Fail soft — rebalancer still works without tax-alpha cooldown overlay
            }
        };
        void run();
        return () => controller.abort();
    }, [currency, syncTick]);

    const [isSaving, setIsSaving] = useState(false);
    const [isApplyingGlide, setIsApplyingGlide] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const [isConfigOpen, setIsConfigOpen] = useState(false);
    const [checklistFilter, setChecklistFilter] = useState<ChecklistFilter>('ALL');
    const [highlightSymbol, setHighlightSymbol] = useState<string | null>(null);
    const [expandedRows, setExpandedRows] = useState<Set<string>>(() => new Set());
    const [errorBanner, setErrorBanner] = useState<string | null>(null);
    const [successBanner, setSuccessBanner] = useState<string | null>(null);

    const hasHydratedProfilesRef = useRef(false);
    const loadedViewKeyRef = useRef<string | null>(null);
    const lastProfileUpdatedAtRef = useRef<string | null>(null);
    const suppressSelfSyncRef = useRef(false);
    const isConfigOpenRef = useRef(isConfigOpen);
    const activeProfileIdRef = useRef(activeProfileId);

    useEffect(() => {
        isConfigOpenRef.current = isConfigOpen;
    }, [isConfigOpen]);

    useEffect(() => {
        activeProfileIdRef.current = activeProfileId;
    }, [activeProfileId]);

    // Persistent Filters & Strategy Controls
    const [globalFilters, setGlobalFilters, isFiltersLoaded] = usePersistentState<FilterOptions | null>('rebalancer_filters', null);
    const [excludeSymbols, setExcludeSymbols] = usePersistentState<string>('rebalancer_exclude_symbols', '');
    const [debouncedExclude, setDebouncedExclude] = useState<string>('');

    const [rebalanceMode, setRebalanceMode] = usePersistentState<RebalanceMode>('rebalancer_mode', 'FULL');
    const [newCash, setNewCash] = usePersistentState<number>('rebalancer_new_cash', 1000);
    const [tolerancePercent, setTolerancePercent] = usePersistentState<number>('rebalancer_tolerance', 1);
    const [wholeShares, setWholeShares] = usePersistentState<boolean>('rebalancer_whole_shares', false);
    const [checkedTradeList, setCheckedTradeList] = usePersistentState<string[]>('rebalancer_checked_trades', []);
    const [chartsOpen, setChartsOpen] = usePersistentState<boolean>('rebalancer_charts_open', true);

    useLiveSync({
        enabled: isFiltersLoaded,
        onSync: () => {
            if (suppressSelfSyncRef.current) return;
            setSyncTick((t) => t + 1);
        },
    });

    const notifyPortfolioUpdated = useCallback((reason: string) => {
        try {
            suppressSelfSyncRef.current = true;
            emitLiveSyncEvent('PORTFOLIO_UPDATED', { reason });
        } finally {
            suppressSelfSyncRef.current = false;
        }
    }, []);

    // Debounce manual exclude typing so we don't fire API calls on every keystroke
    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedExclude(excludeSymbols);
        }, 300);
        return () => clearTimeout(timer);
    }, [excludeSymbols]);

    const excludedSet = useMemo(() => {
        return new Set(
            excludeSymbols
                .split(',')
                .map((s) => s.trim().toUpperCase())
                .filter(Boolean)
        );
    }, [excludeSymbols]);

    const checkedTrades = useMemo(() => new Set(checkedTradeList), [checkedTradeList]);

    const applyProfileToState = useCallback(
        (profile: RebalanceProfile, items: RebalanceItem[]) => {
            setActiveProfileId(profile.id);
            setDimension(profile.dimension || 'TICKER');
            setTargets(enrichTargetTimestamps(profile.tickerTargets || [], items, profile.updatedAt));
            setCategoryTargets(profile.categoryTargets || []);
            setLookThroughTargets(profile.lookThroughTargets || {});
            setCandidateTickers(profile.candidateTickers || {});
            setConcentrationCapEnabled(Boolean(profile.concentrationCapEnabled));
            setIncludeUnvestedEquity(Boolean(profile.includeUnvestedEquity));
            setMaxSingleStockPercent(
                typeof profile.maxSingleStockPercent === 'number' && Number.isFinite(profile.maxSingleStockPercent)
                    ? profile.maxSingleStockPercent
                    : 7.5
            );
            setOverriddenCapSymbols(new Set());
            lastProfileUpdatedAtRef.current = profile.updatedAt || null;
            setBindFiltersToProfile(
                Boolean(
                    (profile.accountTypes && profile.accountTypes.length > 0) ||
                    (profile.investmentTypes && profile.investmentTypes.length > 0)
                )
            );
        },
        []
    );

    const fetchData = useCallback(async (signal?: AbortSignal) => {
        const normalizedInvTypes = [...(globalFilters?.investmentTypes || [])].sort();
        const normalizedAccTypes = [...(globalFilters?.accountTypes || [])].sort();
        const viewKey = JSON.stringify({
            currency,
            investmentTypes: normalizedInvTypes,
            accountTypes: normalizedAccTypes,
            exclude: debouncedExclude.trim(),
            includeUnvestedEquity,
        });
        const isBackground = loadedViewKeyRef.current === viewKey;

        if (!isBackground) {
            setIsLoading(true);
            setErrorBanner(null);
        }

        try {
            let url = `/api/rebalancer?currency=${encodeURIComponent(currency)}`;
            if (includeUnvestedEquity) {
                url += '&includeUnvestedEquity=true';
            }
            if (globalFilters) {
                if (globalFilters.investmentTypes.length > 0) {
                    url += `&investmentTypes=${encodeURIComponent(globalFilters.investmentTypes.join(','))}`;
                }
                if (globalFilters.accountTypes.length > 0) {
                    url += `&accountTypes=${encodeURIComponent(globalFilters.accountTypes.join(','))}`;
                }
            }
            if (debouncedExclude.trim()) {
                url += `&excludeSymbols=${encodeURIComponent(debouncedExclude.trim())}`;
            }

            const [dataRes, profileRes, invTypeRes] = await Promise.all([
                fetch(url, { signal, cache: 'no-store' }),
                fetch('/api/rebalancer/profiles', { signal, cache: 'no-store' }),
                fetch('/api/settings/investment-types', { signal, cache: 'no-store' }).catch(() => null)
            ]);

            if (signal?.aborted) return;

            if (!dataRes.ok) {
                throw new Error(`Unable to load rebalance analytics (HTTP ${dataRes.status})`);
            }

            const dataJson = await dataRes.json();
            if (signal?.aborted) return;

            const items: RebalanceItem[] = Array.isArray(dataJson.data) ? dataJson.data : [];
            loadedViewKeyRef.current = viewKey;
            setRebalanceData(items);
            setDataCurrency(dataJson.currency || currency);
            setAccountTypeConfigs(Array.isArray(dataJson.accountTypes) ? dataJson.accountTypes : []);
            setEligibleAccounts(Array.isArray(dataJson.eligibleAccounts) ? dataJson.eligibleAccounts : []);
            setContributionRoom(Array.isArray(dataJson.contributionRoom) ? dataJson.contributionRoom : []);
            setFxWarnings(Array.isArray(dataJson.fxWarnings) ? dataJson.fxWarnings : []);
            setIdleCashDisplay(Number(dataJson.cashSummary?.positiveIdleCashDisplay) || 0);
            setIdleCashByAccount(Array.isArray(dataJson.idleCashByAccount) ? dataJson.idleCashByAccount : []);
            setUnvestedConstituents(
                Array.isArray(dataJson.unvestedEmployerEquity?.constituents)
                    ? dataJson.unvestedEmployerEquity.constituents
                    : []
            );
            setErrorBanner(null);

            setKnownSymbols((prev) => {
                const merged = new Set(prev);
                items.forEach((d) => merged.add(d.symbol));
                return Array.from(merged).sort();
            });

            if (invTypeRes && invTypeRes.ok) {
                const invTypesJson = await invTypeRes.json().catch(() => []);
                if (!signal?.aborted && Array.isArray(invTypesJson)) {
                    setConfiguredInvestmentTypes(invTypesJson.map((it: { name: string }) => it.name));
                }
            }

            if (profileRes.ok) {
                const store = (await profileRes.json()) as RebalanceProfileStore;
                if (!signal?.aborted && Array.isArray(store.profiles) && store.profiles.length > 0) {
                    setProfiles(store.profiles);
                    const active =
                        store.profiles.find((p) => p.id === store.activeProfileId) || store.profiles[0];
                    const profileChangedOnServer = Boolean(
                        active &&
                        (active.id !== activeProfileIdRef.current ||
                            (active.updatedAt && active.updatedAt !== lastProfileUpdatedAtRef.current))
                    );
                    const shouldApplyActiveProfile =
                        !hasHydratedProfilesRef.current ||
                        (!isConfigOpenRef.current && profileChangedOnServer);

                    if (shouldApplyActiveProfile && active) {
                        hasHydratedProfilesRef.current = true;
                        applyProfileToState(active, items);
                    } else {
                        setTargets((prev) => enrichTargetTimestamps(prev, items));
                    }
                }
            }
        } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') return;
            console.error('Failed to fetch rebalancer data:', error);
            if (!isBackground) {
                setErrorBanner(error instanceof Error ? error.message : 'Failed to load rebalancer data.');
            }
        } finally {
            if (!signal?.aborted) {
                setIsLoading(false);
            }
        }
    }, [currency, globalFilters, debouncedExclude, includeUnvestedEquity, applyProfileToState]);

    useEffect(() => {
        if (!isFiltersLoaded) return;
        const controller = new AbortController();
        const run = async () => {
            await fetchData(controller.signal);
        };
        void run();
        return () => controller.abort();
    }, [isFiltersLoaded, fetchData, syncTick]);

    const persistProfile = async (
        profileId: string,
        profileName: string,
        successMessage: string
    ) => {
        setIsSaving(true);
        setErrorBanner(null);
        setSuccessBanner(null);

        try {
            const validTickerTargets = targets
                .map((t) => ({
                    ...t,
                    symbol: t.symbol.trim().toUpperCase()
                }))
                .filter((t) => t.symbol !== '');

            const validCategoryTargets = categoryTargets
                .map((c) => ({
                    ...c,
                    investmentType: c.investmentType.trim()
                }))
                .filter((c) => c.investmentType !== '');

            const profilePayload: RebalanceProfile = {
                id: profileId,
                name: profileName,
                dimension,
                tickerTargets: validTickerTargets,
                categoryTargets: validCategoryTargets,
                lookThroughTargets,
                candidateTickers,
                concentrationCapEnabled,
                includeUnvestedEquity,
                maxSingleStockPercent,
                accountTypes: bindFiltersToProfile && globalFilters ? globalFilters.accountTypes : undefined,
                investmentTypes: bindFiltersToProfile && globalFilters ? globalFilters.investmentTypes : undefined,
                excludeSymbols: bindFiltersToProfile ? excludeSymbols : undefined,
                updatedAt: new Date().toISOString()
            };

            const res = await fetch('/api/rebalancer/profiles', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ profile: profilePayload })
            });

            if (!res.ok) {
                if (res.status === 403) {
                    setErrorBanner('Only Admin or Editor accounts can modify target allocations.');
                } else {
                    const errBody = await res.json().catch(() => ({}));
                    setErrorBanner(errBody.error || `Failed to save profile (HTTP ${res.status}).`);
                }
                return;
            }

            const updatedStore = (await res.json()) as RebalanceProfileStore;
            setProfiles(updatedStore.profiles);
            const active =
                updatedStore.profiles.find((p) => p.id === updatedStore.activeProfileId) ||
                updatedStore.profiles[0];
            if (active) {
                applyProfileToState(active, rebalanceData || []);
            }

            setIsConfigOpen(false);
            setSuccessBanner(successMessage);
            await fetchData();
            notifyPortfolioUpdated('rebalance-profile-saved');
        } catch (error) {
            console.error('Failed to save profile:', error);
            setErrorBanner('Network error while saving target profile.');
        } finally {
            setIsSaving(false);
        }
    };

    const saveTargets = async () => {
        const currentProfile = profiles.find((p) => p.id === activeProfileId);
        const name = currentProfile?.name || 'Default Portfolio';
        await persistProfile(
            activeProfileId || 'default',
            name,
            `Profile "${name}" saved and portfolio drift recalculated.`
        );
    };

    const handleSaveAsNewProfile = async (newName: string) => {
        const slug = newName
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || 'custom';
        const newId = `${slug}-${Date.now().toString(36)}`;
        await persistProfile(
            newId,
            newName,
            `Created and activated profile "${newName}".`
        );
    };

    const handleSelectProfile = async (nextProfileId: string) => {
        const targetProfile = profiles.find((p) => p.id === nextProfileId);
        if (!targetProfile) return;

        setErrorBanner(null);
        setSuccessBanner(null);
        applyProfileToState(targetProfile, rebalanceData || []);
        setExpandedRows(new Set());
        setHighlightSymbol(null);

        if (
            (targetProfile.accountTypes && targetProfile.accountTypes.length > 0) ||
            (targetProfile.investmentTypes && targetProfile.investmentTypes.length > 0)
        ) {
            setGlobalFilters({
                accountTypes: targetProfile.accountTypes || [],
                investmentTypes: targetProfile.investmentTypes || []
            });
        }
        if (typeof targetProfile.excludeSymbols === 'string') {
            setExcludeSymbols(targetProfile.excludeSymbols);
        }

        try {
            const res = await fetch('/api/rebalancer/profiles', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ activeProfileId: nextProfileId, activateOnly: true })
            });
            if (res.ok) {
                await fetchData();
                setSuccessBanner(`Switched to profile "${targetProfile.name}".`);
                notifyPortfolioUpdated('rebalance-profile-selected');
            }
        } catch (error) {
            console.error('Failed to switch profile:', error);
        }
    };

    const handleDeleteProfile = async (profileId: string) => {
        setIsSaving(true);
        setErrorBanner(null);
        setSuccessBanner(null);
        try {
            const res = await fetch(`/api/rebalancer/profiles?id=${encodeURIComponent(profileId)}`, {
                method: 'DELETE'
            });
            if (!res.ok) {
                const errBody = await res.json().catch(() => ({}));
                setErrorBanner(errBody.error || `Failed to delete profile (HTTP ${res.status}).`);
                return;
            }
            const store = (await res.json()) as RebalanceProfileStore;
            setProfiles(store.profiles);
            const active = store.profiles.find((p) => p.id === store.activeProfileId) || store.profiles[0];
            if (active) {
                applyProfileToState(active, rebalanceData || []);
            }
            setSuccessBanner('Profile deleted.');
            await fetchData();
            notifyPortfolioUpdated('rebalance-profile-deleted');
        } catch (error) {
            console.error('Failed to delete profile:', error);
            setErrorBanner('Network error while deleting profile.');
        } finally {
            setIsSaving(false);
        }
    };

    const availableInvestmentTypes = useMemo(() => {
        const set = new Set<string>(configuredInvestmentTypes);
        (rebalanceData || []).forEach((item) => {
            if (item.investmentType) set.add(item.investmentType);
        });
        return Array.from(set).sort();
    }, [configuredInvestmentTypes, rebalanceData]);

    const handleSeedFromHoldings = () => {
        if (!rebalanceData || rebalanceData.length === 0) return;
        if (dimension === 'CATEGORY') {
            setCategoryTargets(seedCategoryTargetsFromHoldings(rebalanceData));
        } else {
            setTargets(seedTargetsFromHoldings(rebalanceData, targets));
        }
    };

    const handleEqualWeight = () => {
        if (dimension === 'CATEGORY') {
            const activeTypes = categoryTargets
                .map((c) => c.investmentType.trim())
                .filter(Boolean);
            const fallbackTypes = Array.from(
                new Set((rebalanceData || []).map((r) => r.investmentType || 'Uncategorized'))
            );
            const list = Array.from(new Set(activeTypes.length > 0 ? activeTypes : fallbackTypes));
            if (list.length === 0) return;
            const base = Math.round((100 / list.length) * 10) / 10;
            setCategoryTargets(
                list.map((investmentType, idx) => ({
                    investmentType,
                    targetPercentage: idx === 0
                        ? Math.round((100 - base * (list.length - 1)) * 10) / 10
                        : base
                }))
            );
            return;
        }

        const activeSyms = targets.map((t) => t.symbol.trim().toUpperCase()).filter(Boolean);
        const list = activeSyms.length > 0 ? activeSyms : (rebalanceData || []).map((r) => r.symbol);
        setTargets(buildEqualWeightTargets(list, targets));
    };

    const handleApplyCategoryTemplate = (template: '80_20' | '60_40') => {
        const findType = (candidates: string[], fallback: string) =>
            availableInvestmentTypes.find((t) => candidates.includes(t.toUpperCase())) || fallback;

        const equityType = findType(['ETF', 'STOCK', 'EQUITY'], 'ETF');
        const fixedType = findType(['BOND', 'CASH', 'GIC', 'FIXED INCOME'], 'Bond');

        if (equityType === fixedType) {
            setCategoryTargets([{ investmentType: equityType, targetPercentage: 100 }]);
            return;
        }

        const eqWeight = template === '80_20' ? 80 : 60;
        const fiWeight = 100 - eqWeight;
        setCategoryTargets([
            { investmentType: equityType, targetPercentage: eqWeight },
            { investmentType: fixedType, targetPercentage: fiWeight }
        ]);
    };

    const handleNormalizeTargets = () => {
        if (dimension === 'CATEGORY') {
            setCategoryTargets((prev) => normalizeCategoryTargetsTo100(prev));
        } else {
            setTargets((prev) => normalizeTargetsTo100(prev));
        }
    };

    const handleSimulateGlideStep = () => {
        const { simulatedTargets, postStepTotal } = simulateGlideStep(targets, 1);
        setTargets(simulatedTargets);
        setSuccessBanner(
            `Previewing +1 year glide path step (new sum: ${postStepTotal.toFixed(1)}%). Click "Save Profile" to commit.`
        );
    };

    const handleApplyGlideStepNow = async () => {
        setIsApplyingGlide(true);
        setErrorBanner(null);
        setSuccessBanner(null);
        try {
            const res = await fetch('/api/cron/glide-path-adjust', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ dryRun: false, forceOneYearStep: true })
            });

            if (!res.ok) {
                const errBody = await res.json().catch(() => ({}));
                setErrorBanner(errBody.error || `Failed to apply glide path step (HTTP ${res.status}).`);
                return;
            }

            const result = await res.json();
            const targetRes = await fetch('/api/rebalancer/targets', { cache: 'no-store' });
            if (targetRes.ok) {
                const targetJson = await targetRes.json();
                if (Array.isArray(targetJson.targets)) {
                    const refreshedTargets: TargetConfig[] = targetJson.targets.map(
                        (t: {
                            symbol: string;
                            targetPercentage: number;
                            yearlyDriftAdjustment: number | null;
                            lastAdjustmentDate?: string | null;
                            createdAt?: string | null;
                        }) => ({
                            symbol: t.symbol,
                            targetPercentage: t.targetPercentage,
                            yearlyDriftAdjustment: t.yearlyDriftAdjustment,
                            lastAdjustmentDate: t.lastAdjustmentDate ?? null,
                            createdAt: t.createdAt ?? null
                        })
                    );
                    setTargets(refreshedTargets);

                    const currentProfile = profiles.find((p) => p.id === activeProfileId);
                    if (currentProfile) {
                        await fetch('/api/rebalancer/profiles', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                profile: {
                                    ...currentProfile,
                                    tickerTargets: refreshedTargets
                                }
                            })
                        });
                    }
                }
            }

            await fetchData();
            setSuccessBanner(
                `Applied +1 year glide path shift to ${result.adjustedCount || 0} asset(s) and updated target baselines.`
            );
            notifyPortfolioUpdated('glide-path-applied');
        } catch (error) {
            console.error('Failed to apply glide path step:', error);
            setErrorBanner('Network error while applying glide path step.');
        } finally {
            setIsApplyingGlide(false);
        }
    };

    // Scope checklist checkmarks by active profile + dimension so checks never leak across views
    const getCheckKey = useCallback(
        (symbol: string) => `${activeProfileId}::${dimension}::${symbol}`,
        [activeProfileId, dimension]
    );

    const toggleTradeCheck = (symbol: string) => {
        const key = getCheckKey(symbol);
        setCheckedTradeList((prev) =>
            prev.includes(key) ? prev.filter((s) => s !== key) : [...prev, key]
        );
    };

    const toggleExpandRow = (key: string) => {
        setExpandedRows((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    const toggleExcludeChip = (symbol: string) => {
        const next = new Set(excludedSet);
        if (next.has(symbol)) {
            next.delete(symbol);
        } else {
            next.add(symbol);
        }
        setExcludeSymbols(Array.from(next).join(', '));
    };

    const taxStatusMap = useMemo(() => buildTaxStatusMap(accountTypeConfigs), [accountTypeConfigs]);

    const isLookThroughActive = isLookThroughDim(dimension);

    const handleSeedLookThroughFromCurrent = useCallback(
        (dim: LookThroughRebalanceDimension) => {
            if (!rebalanceData || rebalanceData.length === 0) return;
            const seeded = solveLookThroughRebalance({
                holdings: rebalanceData.map((r) => ({
                    symbol: r.symbol,
                    name: r.name ?? null,
                    investmentType: r.investmentType || 'ETF',
                    currentValue: r.currentValue,
                    priceInTargetCurrency: r.priceInTargetCurrency || r.assetPrice,
                    assetCurrency: r.assetCurrency,
                    sector: r.sector,
                    country: r.country,
                    sectorAllocations: r.sectorAllocations,
                    countryAllocations: r.countryAllocations,
                    topHoldings: r.topHoldings,
                })),
                dimension: dim,
                targetBuckets: [],
                cashToInvest: 0,
                mode: 'BUY_ONLY',
                wholeShares: false,
            });
            const nonUnattr = seeded.bucketRows.filter((b) => !b.isUnattributed);
            const sum = nonUnattr.reduce((s, b) => s + b.currentPct, 0);
            const nextRows = nonUnattr.map((b) => ({
                bucket: b.bucket,
                targetPercentage: sum > 0 ? Math.round((b.currentPct / sum) * 1000) / 10 : 0,
            }));
            setLookThroughTargets((prev) => ({ ...prev, [dim]: nextRows }));
        },
        [rebalanceData]
    );

    const lookThroughHoldingsMap = useMemo(() => {
        const map: Record<string, UnderlyingHoldingEntry[] | null | undefined> = {};
        for (const item of rebalanceData || []) {
            if (Array.isArray(item.topHoldings)) {
                map[item.symbol.toUpperCase()] = item.topHoldings as UnderlyingHoldingEntry[];
            }
        }
        return map;
    }, [rebalanceData]);

    const concentrationReport = useMemo(() => {
        if (!concentrationCapEnabled || !rebalanceData || rebalanceData.length === 0) return null;
        return evaluateSingleStockConcentration(
            rebalanceData.map((r) => ({
                symbol: r.symbol,
                name: r.name || r.symbol,
                type: r.investmentType || 'ETF',
                value: r.currentValue,
                currency: r.assetCurrency,
                sector: r.sector,
                country: r.country,
                topHoldings: Array.isArray(r.topHoldings) ? (r.topHoldings as UnderlyingHoldingEntry[]) : null,
            })),
            maxSingleStockPercent,
            {
                includeUnvestedEquity,
                unvestedConstituents,
            }
        );
    }, [concentrationCapEnabled, rebalanceData, maxSingleStockPercent, includeUnvestedEquity, unvestedConstituents]);

    const lookThroughPlan = useMemo(() => {
        if (!isLookThroughDim(dimension) || !rebalanceData || rebalanceData.length === 0) return null;
        const activeBuckets = lookThroughTargets[dimension] || [];
        return solveLookThroughRebalance({
            holdings: rebalanceData.map((r) => ({
                symbol: r.symbol,
                name: r.name ?? null,
                investmentType: r.investmentType || 'ETF',
                currentValue: r.currentValue,
                priceInTargetCurrency: r.priceInTargetCurrency || r.assetPrice,
                assetPrice: r.assetPrice,
                assetCurrency: r.assetCurrency,
                sector: r.sector,
                country: r.country,
                sectorAllocations: r.sectorAllocations,
                countryAllocations: r.countryAllocations,
                topHoldings: r.topHoldings,
            })),
            dimension,
            targetBuckets: activeBuckets,
            candidateTickers,
            cashToInvest: rebalanceMode === 'BUY_ONLY' ? newCash : 0,
            mode: rebalanceMode,
            wholeShares,
        });
    }, [dimension, rebalanceData, lookThroughTargets, candidateTickers, rebalanceMode, newCash, wholeShares]);

    const tickerPlan = useMemo(() => {
        return computeRebalancePlan(rebalanceData || [], {
            mode: rebalanceMode,
            newCash: rebalanceMode === 'BUY_ONLY' ? newCash : 0,
            tolerancePercent,
            wholeShares
        });
    }, [rebalanceData, rebalanceMode, newCash, tolerancePercent, wholeShares]);

    const categoryPlan = useMemo(() => {
        return computeCategoryRebalancePlan(rebalanceData || [], categoryTargets, {
            mode: rebalanceMode,
            newCash: rebalanceMode === 'BUY_ONLY' ? newCash : 0,
            tolerancePercent,
            wholeShares
        });
    }, [rebalanceData, categoryTargets, rebalanceMode, newCash, tolerancePercent, wholeShares]);

    const lookThroughRowsAsPlanned = useMemo(() => {
        if (!lookThroughPlan) return [];
        const totalPost = Math.max(lookThroughPlan.totalTargetValue, 1);
        const bySym = new Map((rebalanceData || []).map((r) => [r.symbol.toUpperCase(), r]));
        return lookThroughPlan.tradeRows.map((tr) => {
            const base = bySym.get(tr.symbol.toUpperCase());
            const signedTrade = tr.action === 'BUY' ? tr.tradeValue : tr.action === 'SELL' ? -tr.tradeValue : 0;
            const postVal = Math.max(0, tr.currentValue + signedTrade);
            return {
                symbol: tr.symbol,
                investmentType: base?.investmentType || 'ETF',
                currentPercent: lookThroughPlan.totalCurrentValue > 0 ? (tr.currentValue / lookThroughPlan.totalCurrentValue) * 100 : 0,
                targetPercent: base?.targetPercent ?? 0,
                glidePathPercent: null,
                driftPercent: 0,
                currentValue: tr.currentValue,
                targetValue: postVal,
                driftValue: -signedTrade,
                action: tr.action,
                actionShares: tr.tradeShares,
                assetPrice: base?.assetPrice ?? tr.priceInTargetCurrency,
                assetCurrency: base?.assetCurrency ?? currency,
                priceInTargetCurrency: tr.priceInTargetCurrency,
                accounts: base?.accounts,
                effectiveAction: tr.action,
                tradeValue: tr.tradeValue,
                tradeShares: tr.tradeShares,
                postTradeValue: postVal,
                postTradePercent: (postVal / totalPost) * 100,
                postTradeDriftPercent: 0,
                isOutOfBand: tr.action !== 'HOLD',
                isUntargeted: false,
            };
        });
    }, [lookThroughPlan, rebalanceData, currency]);

    const rawBaseRows: PlannedRebalanceRow[] =
        dimension === 'CATEGORY'
            ? categoryPlan.rows
            : isLookThroughActive
              ? lookThroughRowsAsPlanned
              : tickerPlan.rows;

    const guardedRows = useMemo(() => {
        if (!concentrationReport || dimension === 'CATEGORY') {
            return rawBaseRows.map((r) => ({ ...r, concentrationCapped: false, concentrationCapReason: null as string | null }));
        }
        return applyConcentrationGuard(rawBaseRows, concentrationReport, lookThroughHoldingsMap, overriddenCapSymbols);
    }, [rawBaseRows, concentrationReport, dimension, lookThroughHoldingsMap, overriddenCapSymbols]);

    const rows = guardedRows;

    const summary = useMemo(() => {
        if (dimension === 'CATEGORY') return categoryPlan.summary;
        if (!isLookThroughActive) return tickerPlan.summary;
        const buyRows = rows.filter((r) => r.effectiveAction === 'BUY');
        const sellRows = rows.filter((r) => r.effectiveAction === 'SELL');
        const totalBuyValue = buyRows.reduce((s, r) => s + r.tradeValue, 0);
        const totalSellValue = sellRows.reduce((s, r) => s + r.tradeValue, 0);
        const activeBuckets = isLookThroughDim(dimension) ? lookThroughTargets[dimension] || [] : [];
        const targetSumPercent = activeBuckets.reduce((s, b) => s + (Number(b.targetPercentage) || 0), 0);
        const totalValue = lookThroughPlan?.totalCurrentValue ?? 0;
        const postTradeTotalValue = lookThroughPlan?.totalTargetValue ?? totalValue;
        const maxAbsDrift = lookThroughPlan
            ? Math.max(0, ...lookThroughPlan.bucketRows.filter((b) => !b.isUnattributed).map((b) => Math.abs(b.driftPct)))
            : 0;
        return {
            totalValue,
            postTradeTotalValue,
            targetSumPercent,
            totalBuyValue,
            totalSellValue,
            portfolioTurnoverPercent: totalValue > 0 ? ((totalBuyValue + totalSellValue) / 2 / totalValue) * 100 : 0,
            maxAbsDrift,
            outOfBandCount: lookThroughPlan
                ? lookThroughPlan.bucketRows.filter((b) => !b.isUnattributed && Math.abs(b.driftPct) > tolerancePercent).length
                : 0,
            buyCount: buyRows.length,
            sellCount: sellRows.length,
            holdCount: rows.length - buyRows.length - sellRows.length,
            unallocatedCash: rebalanceMode === 'BUY_ONLY' ? Math.max(0, newCash - totalBuyValue) : 0,
        };
    }, [dimension, isLookThroughActive, categoryPlan.summary, tickerPlan.summary, rows, lookThroughPlan, lookThroughTargets, tolerancePercent, rebalanceMode, newCash]);

    // Portfolio-wide tax- and contribution-limit-aware account routing (including INTERNAL_CASH!)
    const planRouting = useMemo(() => {
        if (dimension === 'CATEGORY') {
            return {
                guidanceBySymbol: new Map(),
                postPlanRoomSummaries: contributionRoom,
                taxableSellCount: 0,
                capSpillCount: 0
            };
        }
        return allocatePlanAcrossAccounts({
            rows,
            eligibleAccounts,
            roomSummaries: contributionRoom,
            idleCashByAccount: rebalanceMode === 'BUY_ONLY' ? idleCashByAccount : [],
            taxStatusMap,
            wholeShares
        });
    }, [dimension, rows, eligibleAccounts, contributionRoom, idleCashByAccount, rebalanceMode, taxStatusMap, wholeShares]);

    const itemBySymbol = useMemo(() => {
        return new Map((rebalanceData || []).map((item) => [item.symbol, item]));
    }, [rebalanceData]);

    const categoryRowByType = useMemo(() => {
        return new Map<string, PlannedCategoryRow>(
            categoryPlan.rows.map((r) => [r.investmentType, r])
        );
    }, [categoryPlan.rows]);

    const portfolioSymbols = useMemo(() => {
        const set = new Set<string>(knownSymbols);
        excludedSet.forEach((s) => set.add(s));
        return Array.from(set).sort();
    }, [knownSymbols, excludedSet]);

    const filteredRows = useMemo(() => {
        let list = rows;
        switch (checklistFilter) {
            case 'ACTIONABLE':
                list = rows.filter((r) => r.effectiveAction !== 'HOLD');
                break;
            case 'BUY':
                list = rows.filter((r) => r.effectiveAction === 'BUY');
                break;
            case 'SELL':
                list = rows.filter((r) => r.effectiveAction === 'SELL');
                break;
            case 'HOLD':
                list = rows.filter((r) => r.effectiveAction === 'HOLD');
                break;
            default:
                list = rows;
        }
        if (highlightSymbol) {
            list = list.filter((r) => r.symbol === highlightSymbol);
        }
        return list;
    }, [rows, checklistFilter, highlightSymbol]);

    const stripSegments = useMemo(
        () => rows.filter((d) => d.targetPercent > 0 || d.currentPercent > 0),
        [rows]
    );

    const totalStripWeight = useMemo(
        () => stripSegments.reduce((sum, item) => sum + computeDriftStripWeight(item), 0),
        [stripSegments]
    );

    const maxWeightScale = useMemo(
        () => Math.max(...rows.map((r) => Math.max(r.currentPercent, r.targetPercent)), 30),
        [rows]
    );

    const actionableCount = summary.buyCount + summary.sellCount;
    const completedActionableCount = useMemo(
        () => rows.filter((r) => r.effectiveAction !== 'HOLD' && checkedTrades.has(getCheckKey(r.symbol))).length,
        [rows, checkedTrades, getCheckKey]
    );
    const executionPct = actionableCount > 0 ? (completedActionableCount / actionableCount) * 100 : 100;
    const underweightCount = useMemo(
        () => rows.filter((r) => r.driftPercent < -(tolerancePercent + 1e-9)).length,
        [rows, tolerancePercent]
    );
    const overweightCount = useMemo(
        () => rows.filter((r) => r.driftPercent > tolerancePercent + 1e-9).length,
        [rows, tolerancePercent]
    );

    const totalVolumeBar = Math.max(summary.totalBuyValue + summary.totalSellValue, 1);
    const buyBarPct = (summary.totalBuyValue / totalVolumeBar) * 100;
    const sellBarPct = (summary.totalSellValue / totalVolumeBar) * 100;
    const isTargetSumValid = Math.abs(summary.targetSumPercent - 100) < 0.05;

    const getDriftSegmentStyle = (item: (typeof rows)[number]): React.CSSProperties => {
        const absDrift = Math.abs(item.driftPercent);
        const ratio = Math.min(absDrift / 12, 1);
        const opacity = 0.25 + ratio * 0.6;
        let background = 'var(--hover-bg)';
        let color = 'var(--text-primary)';

        if (item.driftPercent > tolerancePercent + 1e-9) {
            background = `rgba(239, 68, 68, ${opacity.toFixed(2)})`;
            color = ratio > 0.35 ? '#ffffff' : 'var(--text-primary)';
        } else if (item.driftPercent < -(tolerancePercent + 1e-9)) {
            background = `rgba(16, 185, 129, ${opacity.toFixed(2)})`;
            color = ratio > 0.35 ? '#ffffff' : 'var(--text-primary)';
        }

        const weight = computeDriftStripWeight(item);
        return {
            backgroundColor: background,
            color,
            flex: weight
        };
    };

    return (
        <div className={styles.container}>
            <header className={styles.header}>
                <div className={styles.headerLeft}>
                    <h1 className={styles.title}>Portfolio Rebalancer</h1>
                    <p className={styles.subtitle}>
                        Compare current weights to targets, enforce tax-tier &amp; contribution-limit routing, and simulate cash inflows.
                    </p>
                </div>

                <div className={styles.headerControls}>
                    {profiles.length > 0 && (
                        <select
                            aria-label="Active rebalance profile"
                            className={styles.headerProfileSelect}
                            value={activeProfileId}
                            onChange={(e) => handleSelectProfile(e.target.value)}
                        >
                            {profiles.map((p) => (
                                <option key={p.id} value={p.id}>
                                    {p.name}
                                </option>
                            ))}
                        </select>
                    )}

                    {isFiltersLoaded && (
                        <ReportFilters onChange={setGlobalFilters} initialFilters={globalFilters || undefined} />
                    )}

                    <button
                        type="button"
                        className={styles.primaryBtn}
                        onClick={() => setIsConfigOpen(true)}
                        aria-expanded={isConfigOpen}
                    >
                        <MdSettings size={17} aria-hidden="true" />
                        <span>Target Studio</span>
                    </button>
                </div>
            </header>

            <CollapsibleBanner isVisible={fxWarnings.length > 0}>
                <div role="alert" className={styles.warningBanner} style={{ marginBottom: '1rem' }}>
                    <span>
                        <MdWarningAmber size={15} aria-hidden="true" style={{ verticalAlign: 'text-bottom', marginRight: '0.35rem' }} />
                        Missing exchange rate(s) for <strong>{fxWarnings.join(', ')}</strong>. Affected cross-currency values or contribution limits fell back to 1:1 — run a Market Sync in Settings to refresh FX rates.
                    </span>
                </div>
            </CollapsibleBanner>

            <CollapsibleBanner isVisible={Boolean(errorBanner)}>
                <div role="alert" className={styles.errorBanner}>
                    <span>{errorBanner}</span>
                    <button
                        type="button"
                        className={styles.iconDeleteBtn}
                        onClick={() => setErrorBanner(null)}
                        aria-label="Dismiss error"
                    >
                        <MdClose size={18} aria-hidden="true" />
                    </button>
                </div>
            </CollapsibleBanner>

            <CollapsibleBanner isVisible={Boolean(successBanner)}>
                <div role="status" className={styles.successBanner}>
                    <span>{successBanner}</span>
                    <button
                        type="button"
                        className={styles.iconDeleteBtn}
                        onClick={() => setSuccessBanner(null)}
                        aria-label="Dismiss notification"
                    >
                        <MdClose size={18} aria-hidden="true" />
                    </button>
                </div>
            </CollapsibleBanner>

            {/* Slide-Over Target, Profile & Glide Path Studio Drawer */}
            <RebalancerConfigPanel
                isOpen={isConfigOpen}
                onClose={() => setIsConfigOpen(false)}
                dimension={dimension}
                onChangeDimension={(nextDim) => {
                    setDimension(nextDim);
                    setExpandedRows(new Set());
                    setHighlightSymbol(null);
                }}
                targets={targets}
                categoryTargets={categoryTargets}
                lookThroughTargets={lookThroughTargets}
                candidateTickers={candidateTickers}
                concentrationCapEnabled={concentrationCapEnabled}
                includeUnvestedEquity={includeUnvestedEquity}
                maxSingleStockPercent={maxSingleStockPercent}
                onChangeLookThroughTargets={setLookThroughTargets}
                onChangeCandidateTickers={setCandidateTickers}
                onChangeConcentrationCapEnabled={setConcentrationCapEnabled}
                onChangeIncludeUnvestedEquity={setIncludeUnvestedEquity}
                onChangeMaxSingleStockPercent={setMaxSingleStockPercent}
                onSeedLookThroughFromCurrent={handleSeedLookThroughFromCurrent}
                portfolioSymbols={portfolioSymbols}
                availableInvestmentTypes={availableInvestmentTypes}
                profiles={profiles}
                activeProfileId={activeProfileId}
                bindFiltersToProfile={bindFiltersToProfile}
                onToggleBindFilters={setBindFiltersToProfile}
                onSelectProfile={handleSelectProfile}
                onSaveAsNewProfile={handleSaveAsNewProfile}
                onDeleteProfile={handleDeleteProfile}
                isSaving={isSaving}
                isApplyingGlide={isApplyingGlide}
                onChangeTargets={setTargets}
                onChangeCategoryTargets={setCategoryTargets}
                onSeedFromHoldings={handleSeedFromHoldings}
                onEqualWeight={handleEqualWeight}
                onApplyCategoryTemplate={handleApplyCategoryTemplate}
                onNormalizeTargets={handleNormalizeTargets}
                onSimulateGlideStep={handleSimulateGlideStep}
                onApplyGlideStepNow={handleApplyGlideStepNow}
                onSaveTargets={saveTargets}
            />

            <div className={styles.pageGrid}>
                {/* Single-Row Strategy Command Ribbon */}
                <StrategyCommandBar
                    rebalanceMode={rebalanceMode}
                    onChangeMode={setRebalanceMode}
                    newCash={newCash}
                    onChangeNewCash={setNewCash}
                    idleCashDisplay={idleCashDisplay}
                    idleCashByAccount={idleCashByAccount}
                    currency={currency}
                    dimension={dimension}
                    onChangeDimension={(nextDim) => {
                        setDimension(nextDim);
                        setExpandedRows(new Set());
                        setHighlightSymbol(null);
                    }}
                    tolerancePercent={tolerancePercent}
                    onChangeTolerance={setTolerancePercent}
                    wholeShares={wholeShares}
                    onChangeWholeShares={setWholeShares}
                    excludeSymbols={excludeSymbols}
                    onChangeExcludeSymbols={setExcludeSymbols}
                    excludedSet={excludedSet}
                    portfolioSymbols={portfolioSymbols}
                    onToggleExcludeChip={toggleExcludeChip}
                    formatCurrency={format}
                />

                {isLoading && (!rebalanceData || dataCurrency !== currency) ? (
                    <>
                        <div className={styles.kpiStrip}>
                            <div className={styles.skeletonCard} />
                            <div className={styles.skeletonCard} />
                            <div className={styles.skeletonCard} />
                            <div className={styles.skeletonCard} />
                        </div>
                        <div className={styles.panelCard} style={{ gap: '0.75rem' }}>
                            <div className={styles.skeletonRow} />
                            <div className={styles.skeletonRow} />
                            <div className={styles.skeletonRow} />
                        </div>
                    </>
                ) : (
                    <FadeInContent className={styles.pageGrid}>
                        {/* Compact 4-Card KPI Strip */}
                        <section className={styles.kpiStrip} aria-label="Rebalance summary metrics">
                            <article className={styles.heroCard}>
                                <div className={styles.heroTopRow}>
                                    <span className={styles.heroLabel}>Evaluated Portfolio</span>
                                    <span className={styles.heroPill}>
                                        {actionableCount === 0
                                            ? `Balanced ±${tolerancePercent}%`
                                            : `${actionableCount} Trade${actionableCount === 1 ? '' : 's'}`}
                                    </span>
                                </div>
                                <div className={styles.heroValue}>
                                    <AnimatedNumber value={summary.totalValue} format={format} />
                                </div>
                                <div className={styles.heroFooter}>
                                    <span>
                                        {dimension === 'CATEGORY' ? 'Classes:' : 'Assets:'} <strong>{rows.length}</strong>
                                    </span>
                                    <span>Excluded: <strong>{excludedSet.size}</strong></span>
                                    {rebalanceMode === 'BUY_ONLY' && newCash > 0 && (
                                        <span>Post-Cash: <strong>{format(summary.postTradeTotalValue, { maximumFractionDigits: 0 })}</strong></span>
                                    )}
                                </div>
                            </article>

                            <article className={styles.kpiCard}>
                                <div className={styles.kpiHeader}>
                                    <span className={styles.kpiLabel}>Drift &amp; Turnover</span>
                                    <span
                                        className={`${styles.statusPill} ${
                                            summary.outOfBandCount === 0
                                                ? styles.statusPositive
                                                : summary.maxAbsDrift > Math.max(tolerancePercent * 2, 5)
                                                    ? styles.statusNegative
                                                    : styles.statusWarning
                                        }`}
                                    >
                                        Max &plusmn;{summary.maxAbsDrift.toFixed(1)}%
                                    </span>
                                </div>
                                <div className={styles.kpiInlineValue}>
                                    <span className={styles.kpiValue}>{summary.portfolioTurnoverPercent.toFixed(1)}%</span>
                                    <span className={styles.kpiInlineUnit}>turnover</span>
                                </div>
                                <div className={styles.kpiFooter}>
                                    <div className={styles.kpiFootRow}>
                                        <span className={styles.positiveText}>
                                            {underweightCount} Underweight
                                        </span>
                                        <span className={styles.negativeText}>
                                            {overweightCount} Overweight
                                        </span>
                                    </div>
                                </div>
                            </article>

                            <article className={styles.kpiCard}>
                                <div className={styles.kpiHeader}>
                                    <span className={styles.kpiLabel}>Trade Volume</span>
                                    <span className={`${styles.statusPill} ${styles.statusNeutral}`}>
                                        {rebalanceMode === 'BUY_ONLY' ? 'Buy-Only' : 'Full'}
                                    </span>
                                </div>
                                <div className={styles.kpiValue}>
                                    {format(summary.totalBuyValue + summary.totalSellValue, { maximumFractionDigits: 0 })}
                                </div>
                                <div className={styles.kpiFooter}>
                                    <div className={styles.progressTrack} aria-hidden="true">
                                        <div className={styles.progressBuy} style={{ width: `${buyBarPct}%` }} />
                                        <div className={styles.progressSell} style={{ width: `${sellBarPct}%` }} />
                                    </div>
                                    <div className={styles.kpiFootRow}>
                                        <span className={styles.positiveText}>Buy {format(summary.totalBuyValue, { maximumFractionDigits: 0 })}</span>
                                        {rebalanceMode === 'BUY_ONLY' ? (
                                            <span className={styles.kpiSubtext}>
                                                Left {format(summary.unallocatedCash, { maximumFractionDigits: 0 })}
                                            </span>
                                        ) : (
                                            <span className={styles.negativeText}>Sell {format(summary.totalSellValue, { maximumFractionDigits: 0 })}</span>
                                        )}
                                    </div>
                                </div>
                            </article>

                            <article className={styles.kpiCard}>
                                <div className={styles.kpiHeader}>
                                    <span className={styles.kpiLabel}>Execution Progress</span>
                                    <span
                                        className={`${styles.statusPill} ${
                                            isTargetSumValid
                                                ? styles.statusPositive
                                                : summary.targetSumPercent === 0
                                                    ? styles.statusNeutral
                                                    : styles.statusWarning
                                        }`}
                                    >
                                        {summary.targetSumPercent.toFixed(1)}% Sum
                                    </span>
                                </div>
                                <div className={styles.kpiInlineValue}>
                                    <span className={styles.kpiValue}>{completedActionableCount} / {actionableCount}</span>
                                    <span className={styles.kpiInlineUnit}>done</span>
                                </div>
                                <div className={styles.kpiFooter}>
                                    <div className={styles.progressTrack} aria-hidden="true">
                                        <div className={styles.progressPrimary} style={{ width: `${executionPct}%` }} />
                                    </div>
                                    <div className={styles.kpiFootRow}>
                                        <span className={styles.kpiSubtext}>
                                            {planRouting.capSpillCount > 0 ? (
                                                <strong className={styles.amberText}>{planRouting.capSpillCount} cap overflow</strong>
                                            ) : planRouting.taxableSellCount > 0 ? (
                                                <strong className={styles.amberText}>{planRouting.taxableSellCount} taxable sale{planRouting.taxableSellCount === 1 ? '' : 's'}</strong>
                                            ) : (
                                                'Tax-sheltered'
                                            )}
                                        </span>
                                        <button
                                            type="button"
                                            className={styles.inlineLinkBtn}
                                            onClick={() => setIsConfigOpen(true)}
                                        >
                                            Edit targets &rarr;
                                        </button>
                                    </div>
                                </div>
                            </article>
                        </section>

                        {rows.length === 0 ? (
                            <section className={styles.panelCard}>
                                <div className={styles.emptyState}>
                                    <h3>No Holdings or Targets Found</h3>
                                    <p>
                                        Adjust your Account/Investment filters or open Target Studio to configure target allocations.
                                    </p>
                                    <button
                                        type="button"
                                        className={styles.primaryBtn}
                                        onClick={() => setIsConfigOpen(true)}
                                    >
                                        <MdSettings size={18} aria-hidden="true" />
                                        Open Target Studio
                                    </button>
                                </div>
                            </section>
                        ) : (
                            <>
                                {/* Contribution Room Tracker Strip (only shown if any active limit exists) */}
                                <ContributionRoomStrip
                                    roomSummaries={planRouting.postPlanRoomSummaries}
                                    formatCurrency={format}
                                />

                                {/* Single-Stock Concentration Guardrail Breach Banner */}
                                {concentrationReport && concentrationReport.breaches.length > 0 && (
                                    <section className={styles.warningBanner} aria-label="Single-stock concentration breaches" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '0.5rem' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                                            <span>
                                                <MdWarningAmber size={15} aria-hidden="true" style={{ verticalAlign: 'text-bottom', marginRight: '0.35rem' }} />
                                                <strong>Single-Stock Concentration Guard ({concentrationReport.limitPct.toFixed(1)}% cap):</strong>{' '}
                                                {concentrationReport.breaches.length} underlying stock{concentrationReport.breaches.length === 1 ? '' : 's'} exceed your limit. Buys increasing these exposures are capped below.
                                            </span>
                                            <button type="button" className={`${styles.secondaryBtn} ${styles.compactBtn}`} onClick={() => setIsConfigOpen(true)}>
                                                Adjust Cap
                                            </button>
                                        </div>
                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', fontSize: '0.78rem' }}>
                                            {concentrationReport.breaches.map((b) => (
                                                <span
                                                    key={b.key}
                                                    style={{
                                                        padding: '0.25rem 0.55rem',
                                                        borderRadius: '6px',
                                                        background: 'var(--card-bg)',
                                                        border: '1px solid var(--card-border)',
                                                    }}
                                                    title={`Direct: ${format(b.directValue)} · ETF Look-Through: ${format(b.lookThroughValue)}${b.unvestedValue && b.unvestedValue > 0 ? ` · Unvested: ${format(b.unvestedValue)}` : ''}`}
                                                >
                                                    <strong>{b.ticker || b.name}</strong> {b.totalPct.toFixed(1)}% (Direct {format(b.directValue, { maximumFractionDigits: 0 })} + ETF {format(b.lookThroughValue, { maximumFractionDigits: 0 })}{b.unvestedValue && b.unvestedValue > 0 ? ` + Unvested ${format(b.unvestedValue, { maximumFractionDigits: 0 })}` : ''})
                                                </span>
                                            ))}
                                        </div>
                                    </section>
                                )}

                                {/* Look-Through Bucket Exposure Comparison Table */}
                                {isLookThroughActive && lookThroughPlan && (
                                    <section className={styles.panelCard} aria-label="Look-through bucket exposure comparison">
                                        <div className={styles.checklistHeader}>
                                            <div>
                                                <h2 className={styles.panelHeading}>Look-Through Bucket Exposure</h2>
                                                <p className={styles.panelSubheading}>
                                                    Projected exposure after executing the optimized trades below
                                                    {lookThroughPlan.totalUnattributedPct > 0.1 && (
                                                        <>
                                                            {' '}• <strong>{lookThroughPlan.totalUnattributedPct.toFixed(1)}% Unattributed</strong>{' '}
                                                            (<Link href="/settings/data" className={styles.inlineLinkBtn}>run market sync</Link>)
                                                        </>
                                                    )}
                                                </p>
                                            </div>
                                        </div>
                                        <div className={styles.tableResponsive}>
                                            <table className={styles.table}>
                                                <thead>
                                                    <tr>
                                                        <th>Bucket</th>
                                                        <th className={styles.numericCol}>Current</th>
                                                        <th className={styles.numericCol}>Target</th>
                                                        <th className={styles.numericCol}>Projected</th>
                                                        <th className={styles.numericCol}>Drift</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {lookThroughPlan.bucketRows.map((b) => (
                                                        <tr key={b.bucket}>
                                                            <td>
                                                                <strong>{b.bucket}</strong>
                                                                {b.isUnattributed && (
                                                                    <span className={styles.untargetedBadge} style={{ marginLeft: '0.4rem' }}>
                                                                        Missing Metadata
                                                                    </span>
                                                                )}
                                                            </td>
                                                            <td className={styles.numericCol}>{b.currentPct.toFixed(1)}%</td>
                                                            <td className={styles.numericCol}>{b.isUnattributed ? '—' : `${b.targetPct.toFixed(1)}%`}</td>
                                                            <td className={styles.numericCol}><strong>{b.projectedPct.toFixed(1)}%</strong></td>
                                                            <td className={styles.numericCol}>
                                                                {b.isUnattributed ? '—' : `${b.driftPct > 0 ? '+' : ''}${b.driftPct.toFixed(1)}%`}
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    </section>
                                )}

                                {/* Tier 1 Priority: Execution Checklist Immediately Above the Fold */}
                                <section className={styles.panelCard} aria-label="Trade execution checklist">
                                    <div className={styles.checklistHeader}>
                                        <div>
                                            <h2 className={styles.panelHeading}>
                                                {dimension === 'CATEGORY' ? 'Asset Class Execution Checklist' : 'Execution Checklist'}
                                            </h2>
                                            <p className={styles.panelSubheading}>
                                                {completedActionableCount} of {actionableCount} recommended {dimension === 'CATEGORY' ? 'allocations' : 'trades'} marked complete &bull; expand any row for tax- and limit-aware routing
                                            </p>
                                        </div>

                                        <div className={styles.checklistToolbar}>
                                            <div className={styles.filterPillGroup} role="group" aria-label="Filter checklist actions">
                                                {(
                                                    [
                                                        { id: 'ALL', label: `All (${rows.length})` },
                                                        { id: 'ACTIONABLE', label: `Trades (${actionableCount})` },
                                                        { id: 'BUY', label: `Buy (${summary.buyCount})` },
                                                        { id: 'SELL', label: `Sell (${summary.sellCount})` },
                                                        { id: 'HOLD', label: `Hold (${summary.holdCount})` }
                                                    ] as ReadonlyArray<{ id: ChecklistFilter; label: string }>
                                                ).map((tab) => (
                                                    <button
                                                        key={tab.id}
                                                        type="button"
                                                        className={styles.filterPillBtn}
                                                        aria-pressed={checklistFilter === tab.id}
                                                        onClick={() => setChecklistFilter(tab.id)}
                                                    >
                                                        {checklistFilter === tab.id && (
                                                            <SlidingIndicator
                                                                layoutId="rebalancer-checklist-filter"
                                                                className={styles.filterPillBg}
                                                            />
                                                        )}
                                                        <span className={styles.pillLabel}>{tab.label}</span>
                                                    </button>
                                                ))}
                                            </div>

                                            {checkedTradeList.some((k) => k.startsWith(`${activeProfileId}::${dimension}::`)) && (
                                                <button
                                                    type="button"
                                                    className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                                    onClick={() => setCheckedTradeList((prev) => prev.filter((k) => !k.startsWith(`${activeProfileId}::${dimension}::`)))}
                                                >
                                                    Reset Checks
                                                </button>
                                            )}
                                        </div>
                                    </div>

                                    {!isTargetSumValid && (dimension === 'CATEGORY' ? categoryTargets.length > 0 : targets.length > 0) && (
                                        <div className={styles.warningBanner}>
                                            <span>
                                                Target allocations sum to <strong>{summary.targetSumPercent.toFixed(1)}%</strong>. Open <strong>Target Studio</strong> to normalize to 100% for balanced Buy/Sell totals.
                                            </span>
                                            <button
                                                type="button"
                                                className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                                onClick={() => setIsConfigOpen(true)}
                                            >
                                                Review Targets
                                            </button>
                                        </div>
                                    )}

                                    {/* Interactive Portfolio Drift Strip */}
                                    {stripSegments.length > 0 && (
                                        <div className={styles.driftStripWrap}>
                                            <div className={styles.heatmapHeader}>
                                                <span>
                                                    {dimension === 'CATEGORY'
                                                        ? 'Asset Class Drift Strip (click segment to focus row)'
                                                        : 'Portfolio Drift Strip (click segment to focus row)'}
                                                </span>
                                                <div className={styles.driftStripLegend}>
                                                    <span className={styles.legendItem}>
                                                        <span className={styles.legendSwatchEmerald} aria-hidden="true" />
                                                        Underweight
                                                    </span>
                                                    <span className={styles.legendItem}>
                                                        <span className={styles.legendSwatchRed} aria-hidden="true" />
                                                        Overweight
                                                    </span>
                                                    {highlightSymbol && (
                                                        <button
                                                            type="button"
                                                            className={styles.inlineLinkBtn}
                                                            onClick={() => setHighlightSymbol(null)}
                                                        >
                                                            Clear filter ({highlightSymbol})
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                            <div className={styles.heatmapContainer}>
                                                {stripSegments.map((item) => {
                                                    const segmentWeight = computeDriftStripWeight(item);
                                                    const showLabel = shouldShowDriftStripLabel(
                                                        item.symbol,
                                                        segmentWeight,
                                                        totalStripWeight
                                                    );
                                                    const isSelected = highlightSymbol === item.symbol;
                                                    const tooltipText = `${item.symbol}: ${item.driftPercent > 0 ? '+' : ''}${item.driftPercent.toFixed(2)}% Drift (${item.effectiveAction})`;
                                                    return (
                                                        <button
                                                            key={item.symbol}
                                                            type="button"
                                                            className={`${styles.heatmapSegment} ${styles.heatmapSegmentBtn} ${isSelected ? styles.heatmapSegmentSelected : ''}`}
                                                            style={getDriftSegmentStyle(item)}
                                                            aria-pressed={isSelected}
                                                            aria-label={tooltipText}
                                                            onClick={() => setHighlightSymbol((curr) => (curr === item.symbol ? null : item.symbol))}
                                                            title={tooltipText}
                                                        >
                                                            {showLabel && (
                                                                <span className={styles.heatmapSegmentLabel}>
                                                                    {item.symbol}
                                                                </span>
                                                            )}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}

                                    <div className={styles.tableResponsive}>
                                        <table className={styles.table}>
                                            <thead>
                                                <tr>
                                                    <th style={{ width: '48px' }}>Done</th>
                                                    <th>{dimension === 'CATEGORY' ? 'Asset Type' : 'Asset'}</th>
                                                    <th className={styles.numericCol}>Current</th>
                                                    <th className={styles.numericCol}>Target</th>
                                                    <th className={styles.bulletHeader}>Weight vs. Target</th>
                                                    <th className={styles.numericCol}>Drift</th>
                                                    <th>Recommended Action &amp; Routing</th>
                                                    <th className={styles.numericCol}>Post-Trade</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {filteredRows.length === 0 ? (
                                                    <tr>
                                                        <td colSpan={8} style={{ textAlign: 'center', padding: '1.75rem 1rem', color: 'var(--text-secondary)' }}>
                                                            No items match the selected filter.
                                                        </td>
                                                    </tr>
                                                ) : (
                                                    filteredRows.map((d) => {
                                                        const isChecked = checkedTrades.has(getCheckKey(d.symbol));
                                                        const isExpanded = expandedRows.has(d.symbol);
                                                        const isOver = d.driftPercent > tolerancePercent + 1e-9;
                                                        const isUnder = d.driftPercent < -(tolerancePercent + 1e-9);
                                                        const currBarPct = Math.min(100, (d.currentPercent / maxWeightScale) * 100);
                                                        const tgtMarkerPct = Math.min(100, (d.targetPercent / maxWeightScale) * 100);

                                                        const sourceItem = dimension !== 'CATEGORY' ? itemBySymbol.get(d.symbol) : undefined;
                                                        const categoryRow = dimension === 'CATEGORY' ? categoryRowByType.get(d.symbol) : undefined;
                                                        const accountGuidance = dimension !== 'CATEGORY' ? planRouting.guidanceBySymbol.get(d.symbol) : null;

                                                        const canExpand = dimension === 'CATEGORY'
                                                            ? Boolean(categoryRow && categoryRow.constituents.length > 0)
                                                            : Boolean(accountGuidance && accountGuidance.allocations.length > 0);

                                                        return (
                                                            <React.Fragment key={d.symbol}>
                                                                <tr className={isChecked ? styles.checkedRow : ''}>
                                                                    <td>
                                                                        <label className={styles.checkboxLabel}>
                                                                            <input
                                                                                type="checkbox"
                                                                                className={styles.checkboxInput}
                                                                                checked={isChecked}
                                                                                aria-label={`Mark ${d.symbol} trade done`}
                                                                                onChange={() => toggleTradeCheck(d.symbol)}
                                                                            />
                                                                        </label>
                                                                    </td>
                                                                    <td>
                                                                        <div className={styles.assetCellInner}>
                                                                            {canExpand && (
                                                                                <button
                                                                                    type="button"
                                                                                    className={styles.expandBtn}
                                                                                    onClick={() => toggleExpandRow(d.symbol)}
                                                                                    aria-expanded={isExpanded}
                                                                                    aria-label={isExpanded ? `Collapse ${d.symbol} breakdown` : `Expand ${d.symbol} breakdown`}
                                                                                >
                                                                                    {isExpanded
                                                                                        ? <MdExpandLess size={18} aria-hidden="true" />
                                                                                        : <MdExpandMore size={18} aria-hidden="true" />}
                                                                                </button>
                                                                            )}
                                                                            <div>
                                                                                {dimension === 'CATEGORY' ? (
                                                                                    <span className={styles.symbolLink} style={{ cursor: 'default', textDecoration: 'none' }}>
                                                                                        <span>{d.symbol}</span>
                                                                                        {d.isUntargeted && (
                                                                                            <span className={styles.untargetedBadge}>No Target</span>
                                                                                        )}
                                                                                    </span>
                                                                                ) : (
                                                                                    <Link href={`/analysis/${encodeURIComponent(d.symbol)}`} className={styles.symbolLink}>
                                                                                        <span>{d.symbol}</span>
                                                                                        {d.isUntargeted && (
                                                                                            <span className={styles.untargetedBadge}>No Target</span>
                                                                                        )}
                                                                                        {d.glidePathPercent !== null && d.glidePathPercent !== 0 && (
                                                                                            <span className={styles.glideChip}>
                                                                                                {d.glidePathPercent > 0 ? '+' : ''}{d.glidePathPercent}%/y
                                                                                            </span>
                                                                                        )}
                                                                                    </Link>
                                                                                )}

                                                                                {dimension === 'CATEGORY' && categoryRow && (
                                                                                    <span className={styles.subValue}>
                                                                                        {categoryRow.constituents.length} holding{categoryRow.constituents.length === 1 ? '' : 's'}
                                                                                    </span>
                                                                                )}

                                                                                {dimension !== 'CATEGORY' && d.assetPrice > 0 && (
                                                                                    <span className={styles.subValue}>
                                                                                        {d.assetCurrency} {d.assetPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                                                        {sourceItem?.investmentType ? ` • ${sourceItem.investmentType}` : ''}
                                                                                    </span>
                                                                                )}
                                                                            </div>
                                                                        </div>
                                                                    </td>
                                                                    <td className={styles.numericCol}>
                                                                        <strong>{d.currentPercent.toFixed(2)}%</strong>
                                                                        <span className={styles.subValue}>{format(d.currentValue)}</span>
                                                                    </td>
                                                                    <td className={styles.numericCol}>
                                                                        <strong>{d.targetPercent.toFixed(2)}%</strong>
                                                                        <span className={styles.subValue}>{format(d.targetValue)}</span>
                                                                    </td>
                                                                    <td className={styles.bulletCell}>
                                                                        <div className={styles.bulletTrack} title={`Current ${d.currentPercent.toFixed(1)}% vs Target ${d.targetPercent.toFixed(1)}%`}>
                                                                            <div
                                                                                className={`${styles.bulletFill} ${
                                                                                    isOver
                                                                                        ? styles.bulletFillOver
                                                                                        : isUnder
                                                                                            ? styles.bulletFillUnder
                                                                                            : styles.bulletFillNeutral
                                                                                }`}
                                                                                style={{ width: `${currBarPct}%` }}
                                                                            />
                                                                            <div
                                                                                className={styles.bulletTargetMarker}
                                                                                style={{ left: `${tgtMarkerPct}%` }}
                                                                            />
                                                                        </div>
                                                                    </td>
                                                                    <td className={styles.numericCol}>
                                                                        <span
                                                                            className={`${styles.driftTag} ${
                                                                                isOver
                                                                                    ? styles.driftOver
                                                                                    : isUnder
                                                                                        ? styles.driftUnder
                                                                                        : styles.driftNeutral
                                                                            }`}
                                                                        >
                                                                            {d.driftPercent > 0 ? '+' : ''}{d.driftPercent.toFixed(2)}%
                                                                        </span>
                                                                    </td>
                                                                    <td>
                                                                        <div className={styles.actionCellStack}>
                                                                            {d.effectiveAction === 'HOLD' ? (
                                                                                <span className={`${styles.actionTag} ${styles.actionHOLD}`}>HOLD</span>
                                                                            ) : dimension === 'CATEGORY' ? (
                                                                                <span className={`${styles.actionTag} ${styles[`action${d.effectiveAction}`]}`}>
                                                                                    {d.effectiveAction} {format(d.tradeValue)}
                                                                                </span>
                                                                            ) : (
                                                                                <span className={`${styles.actionTag} ${styles[`action${d.effectiveAction}`]}`}>
                                                                                    {d.effectiveAction} {formatShareCount(d.tradeShares, wholeShares)} sh ({format(d.tradeValue)})
                                                                                </span>
                                                                            )}

                                                                            {d.effectiveAction === 'BUY' && (() => {
                                                                                const upperSym = d.symbol.toUpperCase();
                                                                                const cd = cooldownBySymbol.get(upperSym);
                                                                                if (!cd) return null;
                                                                                const swappedTo = swappedProxyBySymbol[upperSym];
                                                                                return (
                                                                                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.35rem' }}>
                                                                                        <span
                                                                                            className={styles.taxWarningTag}
                                                                                            title={`Sold at a loss within the last 30 days. Safe re-buy date: ${cd.safeRebuyDate}.`}
                                                                                        >
                                                                                            <MdWarningAmber size={13} aria-hidden="true" />
                                                                                            {swappedTo
                                                                                                ? `30-Day Shield: Swapped to ${swappedTo}`
                                                                                                : `30-Day Shield (${cd.daysRemaining}d left)`}
                                                                                        </span>
                                                                                        {cd.proxySymbol && !swappedTo && (
                                                                                            <button
                                                                                                type="button"
                                                                                                className={styles.inlineLinkBtn}
                                                                                                onClick={() =>
                                                                                                    setSwappedProxyBySymbol((prev) => ({
                                                                                                        ...prev,
                                                                                                        [upperSym]: cd.proxySymbol!,
                                                                                                    }))
                                                                                                }
                                                                                            >
                                                                                                Swap to Proxy ({cd.proxySymbol})
                                                                                            </button>
                                                                                        )}
                                                                                        {swappedTo && (
                                                                                            <button
                                                                                                type="button"
                                                                                                className={styles.inlineLinkBtn}
                                                                                                onClick={() =>
                                                                                                    setSwappedProxyBySymbol((prev) => {
                                                                                                        const next = { ...prev };
                                                                                                        delete next[upperSym];
                                                                                                        return next;
                                                                                                    })
                                                                                                }
                                                                                            >
                                                                                                Undo
                                                                                            </button>
                                                                                        )}
                                                                                    </div>
                                                                                );
                                                                            })()}

                                                                            {d.concentrationCapped && (
                                                                                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.35rem' }}>
                                                                                    <span className={styles.taxWarningTag} title={d.concentrationCapReason || undefined}>
                                                                                        <MdWarningAmber size={13} aria-hidden="true" />
                                                                                        Capped by Concentration Guard
                                                                                    </span>
                                                                                    <button
                                                                                        type="button"
                                                                                        className={styles.inlineLinkBtn}
                                                                                        onClick={() => {
                                                                                            setOverriddenCapSymbols((prev) => {
                                                                                                const next = new Set(prev);
                                                                                                next.add(d.symbol.toUpperCase());
                                                                                                return next;
                                                                                            });
                                                                                        }}
                                                                                    >
                                                                                        Override Cap
                                                                                    </button>
                                                                                </div>
                                                                            )}

                                                                            {dimension !== 'CATEGORY' && accountGuidance?.primaryVenueLabel && (
                                                                                <span className={styles.venueTag}>
                                                                                    {accountGuidance.primaryVenueLabel}
                                                                                </span>
                                                                            )}

                                                                            {dimension !== 'CATEGORY' && accountGuidance?.hasTaxableSellWarning && (
                                                                                <span className={styles.taxWarningTag}>
                                                                                    <MdWarningAmber size={13} aria-hidden="true" />
                                                                                    Taxable Sale — Capital Gains May Apply
                                                                                </span>
                                                                            )}

                                                                            {dimension !== 'CATEGORY' && accountGuidance?.hasContributionCapSpill && (
                                                                                <span className={styles.capSpillTag}>
                                                                                    <MdWarningAmber size={13} aria-hidden="true" />
                                                                                    {accountGuidance.hitCapAccounts?.length
                                                                                        ? `${accountGuidance.hitCapAccounts.length > 1
                                                                                            ? `${accountGuidance.hitCapAccounts[0]} +${accountGuidance.hitCapAccounts.length - 1}`
                                                                                            : accountGuidance.hitCapAccounts[0]} cap reached — ${format(accountGuidance.overflowValue || 0, { maximumFractionDigits: 0 })} overflow routed${accountGuidance.overflowTargetAccounts?.length
                                                                                            ? ` to ${accountGuidance.overflowTargetAccounts.length > 1
                                                                                                ? `${accountGuidance.overflowTargetAccounts[0]} +${accountGuidance.overflowTargetAccounts.length - 1}`
                                                                                                : accountGuidance.overflowTargetAccounts[0]}`
                                                                                            : ''}`
                                                                                        : 'Cap Reached — Overflow Routed'}
                                                                                </span>
                                                                            )}
                                                                        </div>
                                                                    </td>
                                                                    <td className={styles.numericCol}>
                                                                        <strong>{d.postTradePercent.toFixed(2)}%</strong>
                                                                        <span className={styles.subValue}>
                                                                            {d.postTradeDriftPercent > 0 ? '+' : ''}{d.postTradeDriftPercent.toFixed(2)}% drift
                                                                        </span>
                                                                    </td>
                                                                </tr>

                                                                {isExpanded && dimension !== 'CATEGORY' && accountGuidance && accountGuidance.allocations.length > 0 && (
                                                                    <tr className={styles.detailRow}>
                                                                        <td colSpan={8}>
                                                                            <div className={styles.detailBox}>
                                                                                <div className={styles.detailHeader}>
                                                                                    Tax- &amp; Limit-Aware Account Routing ({d.symbol}) &mdash; Internal Proceeds &rarr; Tax-Free &rarr; Tax-Deferred &rarr; Taxable
                                                                                </div>
                                                                                <div className={styles.tableResponsive}>
                                                                                    <table className={styles.detailTable}>
                                                                                        <thead>
                                                                                            <tr>
                                                                                                <th>Account</th>
                                                                                                <th>Platform</th>
                                                                                                <th>Type</th>
                                                                                                <th>Tax Tier</th>
                                                                                                <th className={styles.numericCol}>Held</th>
                                                                                                <th>Funding Source</th>
                                                                                                <th>Suggested Route</th>
                                                                                            </tr>
                                                                                        </thead>
                                                                                        <tbody>
                                                                                            {accountGuidance.allocations.map((alloc: {
                                                                                                accountName: string;
                                                                                                accountType: string;
                                                                                                platformName: string;
                                                                                                taxStatus: TaxStatus;
                                                                                                heldShares: number;
                                                                                                heldValue: number;
                                                                                                suggestedAction: 'BUY' | 'SELL' | 'HOLD';
                                                                                                suggestedShares: number;
                                                                                                suggestedValue: number;
                                                                                                fundingSource?: FundingSource;
                                                                                                capYear?: number | null;
                                                                                            }, idx: number) => {
                                                                                                const fundBadge = getFundingBadge(alloc.fundingSource, alloc.capYear);
                                                                                                return (
                                                                                                    <tr key={`${alloc.accountName}-${alloc.accountType}-${alloc.platformName}-${idx}`}>
                                                                                                        <td><strong>{alloc.accountName}</strong></td>
                                                                                                        <td>{alloc.platformName}</td>
                                                                                                        <td>{alloc.accountType}</td>
                                                                                                        <td>
                                                                                                            <span className={`${styles.taxTierBadge} ${getTaxTierClassName(alloc.taxStatus)}`}>
                                                                                                                {getTaxStatusLabel(alloc.taxStatus)}
                                                                                                            </span>
                                                                                                        </td>
                                                                                                        <td className={styles.numericCol}>
                                                                                                            {alloc.heldShares > 0
                                                                                                                ? `${formatShareCount(alloc.heldShares, false)} sh (${format(alloc.heldValue)})`
                                                                                                                : '0 sh (New)'}
                                                                                                        </td>
                                                                                                        <td>
                                                                                                            {fundBadge ? (
                                                                                                                <span className={`${styles.fundingBadge} ${fundBadge.className}`}>
                                                                                                                    {fundBadge.label}
                                                                                                                </span>
                                                                                                            ) : (
                                                                                                                <span className={styles.subValue} style={{ marginTop: 0 }}>&mdash;</span>
                                                                                                            )}
                                                                                                        </td>
                                                                                                        <td>
                                                                                                            {alloc.suggestedAction === 'HOLD' ? (
                                                                                                                <span className={styles.subValue} style={{ marginTop: 0 }}>Hold</span>
                                                                                                            ) : (
                                                                                                                <strong className={alloc.suggestedAction === 'BUY' ? styles.positiveText : styles.negativeText}>
                                                                                                                    {alloc.suggestedAction} {formatShareCount(alloc.suggestedShares, wholeShares)} sh ({format(alloc.suggestedValue)})
                                                                                                                </strong>
                                                                                                            )}
                                                                                                        </td>
                                                                                                    </tr>
                                                                                                );
                                                                                            })}
                                                                                        </tbody>
                                                                                    </table>
                                                                                </div>
                                                                            </div>
                                                                        </td>
                                                                    </tr>
                                                                )}

                                                                {isExpanded && dimension === 'CATEGORY' && categoryRow && categoryRow.constituents.length > 0 && (
                                                                    <tr className={styles.detailRow}>
                                                                        <td colSpan={8}>
                                                                            <div className={styles.detailBox}>
                                                                                <div className={styles.detailHeader}>
                                                                                    Pro-Rata Constituent Allocation ({categoryRow.investmentType})
                                                                                </div>
                                                                                <div className={styles.tableResponsive}>
                                                                                    <table className={styles.detailTable}>
                                                                                        <thead>
                                                                                            <tr>
                                                                                                <th>Symbol</th>
                                                                                                <th className={styles.numericCol}>Share of Class</th>
                                                                                                <th className={styles.numericCol}>Current Value</th>
                                                                                                <th>Pro-Rata Suggested Trade</th>
                                                                                            </tr>
                                                                                        </thead>
                                                                                        <tbody>
                                                                                            {categoryRow.constituents.map((c) => (
                                                                                                <tr key={c.symbol}>
                                                                                                    <td>
                                                                                                        <Link href={`/analysis/${encodeURIComponent(c.symbol)}`} className={styles.symbolLink}>
                                                                                                            {c.symbol}
                                                                                                        </Link>
                                                                                                    </td>
                                                                                                    <td className={styles.numericCol}>{c.currentPercentInCategory.toFixed(1)}%</td>
                                                                                                    <td className={styles.numericCol}>{format(c.currentValue)}</td>
                                                                                                    <td>
                                                                                                        {d.effectiveAction === 'HOLD' ? (
                                                                                                            <span className={styles.subValue} style={{ marginTop: 0 }}>Hold</span>
                                                                                                        ) : (
                                                                                                            <strong className={d.effectiveAction === 'BUY' ? styles.positiveText : styles.negativeText}>
                                                                                                                {d.effectiveAction} {formatShareCount(c.suggestedShares, wholeShares)} sh ({format(c.suggestedValue)})
                                                                                                            </strong>
                                                                                                        )}
                                                                                                    </td>
                                                                                                </tr>
                                                                                            ))}
                                                                                        </tbody>
                                                                                    </table>
                                                                                </div>
                                                                            </div>
                                                                        </td>
                                                                    </tr>
                                                                )}
                                                            </React.Fragment>
                                                        );
                                                    })
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                </section>

                                {/* Balanced Full-Width Visual Analytics (Collapsible, Zero Blank Space) */}
                                <RebalancerCharts
                                    rows={rows}
                                    targets={targets}
                                    tolerancePercent={tolerancePercent}
                                    dimension={dimension}
                                    isOpen={chartsOpen}
                                    onToggleOpen={() => setChartsOpen((prev) => !prev)}
                                    formatCurrency={format}
                                />
                            </>
                        )}
                    </FadeInContent>
                )}
            </div>
        </div>
    );
}
