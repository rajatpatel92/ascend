'use client';
/* eslint-disable @typescript-eslint/no-explicit-any */

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import Link from 'next/link';
import { MdAdd, MdArrowBack, MdClose, MdEdit, MdExitToApp, MdRefresh } from 'react-icons/md';
import { useCurrency } from '@/context/CurrencyContext';
import { useDate } from '@/context/DateContext';
import { useLiveSync } from '@/hooks/useLiveSync';
import { ClientCache } from '@/lib/client-cache';
import { emitLiveSyncEvent } from '@/lib/live-sync';
import StockChart from '@/components/StockChart';
import SymbolSkeleton from '@/components/SymbolSkeleton';
import { FadeInContent, SlidingIndicator, TabPanelTransition, AnimatedNumber, CollapsibleBanner } from '@/components/MotionPrimitives';
import ActivityFormModal from '@/components/ActivityFormModal';
import type { ActivityFormPreset } from '@/components/AddActivityForm';
import { ACTIVE_QUANTITY_EPSILON } from '@/lib/activity-helpers';
import { formatQuantity } from '@/lib/format';
import { computeActivityNetAmount } from '@/lib/activities-filters';
import { sanitizeStoredHoldings } from '@/lib/issuers/holdings';
import type { UnderlyingHoldingEntry } from '@/lib/issuers/types';
import { inferSingleCountryFromFundName } from '@/lib/look-through';
import { buildSymbolPositionHistory, type SymbolPositionPoint } from '@/lib/symbol-seasonals';
import styles from './page.module.css';

interface AccountAllocation {
    quantity: number;
    value: number;
    name: string;
    type: string;
    platform?: { name: string };
}

interface AnalysisData {
    symbol: string;
    name: string;
    investmentType?: string;
    investment?: {
        id: string;
        symbol: string;
        name: string;
        type: string;
        currencyCode: string;
    };
    currency: string;
    displayCurrency?: string;
    stats: {
        quantity: number;
        avgPrice: number;
        marketPrice: number;
        totalInvestment: number;
        costBasisDisplay?: number;
        primaryMethod?: string;
        openLotCount?: number;
        currentValue: number;
        absoluteReturn: number;
        percentReturn: number;
        totalFees: number;
        investmentAge: string;
        activityCount: number;
        fiftyTwoWeekHigh?: number;
        fiftyTwoWeekLow?: number;
        sector?: string;
        country?: string;
        sectorAllocations?: { [key: string]: number }[];
        countryAllocations?: any[];
        topHoldings?: UnderlyingHoldingEntry[];
        totalDividends?: number;
        totalDripAmount?: number;
        dripCount?: number;
        totalDripShares?: number;
        dividendRate?: number;
        dividendYield?: number;
    };
    allocation: {
        accounts: AccountAllocation[];
    };
    openLots?: Array<{
        lotId: string;
        sourceActivityId: string;
        accountId: string | null;
        accountLabel: string;
        ownerId: string;
        ownerName: string;
        symbol: string;
        acquiredDate: string;
        originalQuantity: number;
        remainingQuantity: number;
        unitCostNative: number;
        totalCostNative: number;
        fxRateAtAcquisitionToDisplay: number;
        totalCostDisplay: number;
        holdingDays: number;
        holdingTerm: 'SHORT_TERM' | 'LONG_TERM' | 'ACB_POOLED';
        isDrip: boolean;
        methodUsed: string;
    }>;
    realizedDisposals?: Array<{
        activityId: string;
        date: string;
        accountId: string | null;
        accountLabel: string;
        ownerName: string;
        quantitySold: number;
        proceedsDisplay: number;
        costBasisRemovedDisplay: number;
        localPriceGainDisplay: number;
        fxGainDisplay: number;
        totalRealizedGainDisplay: number;
        holdingTerm: string;
        methodUsed: string;
        notes?: string;
    }>;
    negativeAcbGains?: Array<{
        activityId: string;
        date: string;
        ownerName: string;
        symbol: string;
        excessRocDisplay: number;
    }>;
    acbAuditEvents?: Array<{
        activityId: string;
        date: string;
        type: string;
        ownerName: string;
        amountDisplay: number;
        resultingAcbDisplay: number;
        resultingQuantity: number;
        note?: string;
    }>;
    fxAttribution?: {
        displayCurrency: string;
        primaryMethod: string;
        costBasisDisplay: number;
        currentValueDisplay: number;
        marketPriceDisplay?: number;
        localGain: number;
        fxGain: number;
        totalGain: number;
        realizedGain: number;
        realizedLocalGain: number;
        realizedFxGain: number;
        avgAcqFxToDisplay: number;
        openLotCount: number;
    };
    activities: any[];
    historical: Record<string, number>;
    avgPriceHistory: Record<string, number>;
    positionHistory?: SymbolPositionPoint[];
}

interface User {
    id: string;
    username: string;
    name?: string;
}

const ALLOCATION_PALETTE = ['#3b82f6', '#10b981', '#8b5cf6', '#f59e0b', '#06b6d4', '#ec4899'];
const SYMBOL_CACHE_HOLDINGS_PREVIEW_LIMIT = 250;
const SYMBOL_CACHE_LIST_LIMIT = 200;

function capSymbolAnalysisForClientCache(analysis: AnalysisData): AnalysisData {
    const holdings = analysis?.stats?.topHoldings;
    const cappedStats =
        Array.isArray(holdings) && holdings.length > SYMBOL_CACHE_HOLDINGS_PREVIEW_LIMIT
            ? {
                  ...analysis.stats,
                  topHoldings: holdings.slice(0, SYMBOL_CACHE_HOLDINGS_PREVIEW_LIMIT),
              }
            : analysis.stats;
    const rest = { ...analysis };
    delete rest.positionHistory;
    return {
        ...rest,
        stats: cappedStats,
        activities: Array.isArray(analysis.activities) ? analysis.activities.slice(-SYMBOL_CACHE_LIST_LIMIT) : analysis.activities,
        openLots: Array.isArray(analysis.openLots) ? analysis.openLots.slice(0, SYMBOL_CACHE_LIST_LIMIT) : analysis.openLots,
        realizedDisposals: Array.isArray(analysis.realizedDisposals)
            ? analysis.realizedDisposals.slice(0, SYMBOL_CACHE_LIST_LIMIT)
            : analysis.realizedDisposals,
        acbAuditEvents: Array.isArray(analysis.acbAuditEvents)
            ? analysis.acbAuditEvents.slice(0, SYMBOL_CACHE_LIST_LIMIT)
            : analysis.acbAuditEvents,
    };
}

function formatRelativeAge(timestampMs: number, nowMs: number): string {
    if (!Number.isFinite(timestampMs)) return 'recently';
    const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
    if (diffSec < 45) return 'just now';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return new Date(timestampMs).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function AnalysisContent() {
    const { symbol } = useParams();
    const symbolStr = Array.isArray(symbol) ? symbol[0] : symbol;
    const searchParams = useSearchParams();
    const from = searchParams.get('from');
    const { data: session } = useSession();
    const userRole = (session?.user as { role?: string } | undefined)?.role || 'VIEWER';
    const canEdit = userRole === 'ADMIN' || userRole === 'EDITOR';
    const canRefresh = canEdit;

    const { format, convert, currency: selectedCurrency } = useCurrency();
    const [dataState, setDataState] = useState<{ symbol: string; currency: string; data: AnalysisData } | null>(null);
    const data =
        dataState && dataState.symbol === symbolStr && dataState.currency === selectedCurrency
            ? dataState.data
            : null;
    const { formatDate } = useDate();
    const [activeTab, setActiveTab] = useState<'overview' | 'tax-lots' | 'activities'>('overview');
    const activeCurrencyRef = useRef(selectedCurrency);
    const activeSymbolRef = useRef(symbolStr);
    const refreshSeqRef = useRef(0);
    useEffect(() => {
        activeCurrencyRef.current = selectedCurrency;
        activeSymbolRef.current = symbolStr;
    }, [selectedCurrency, symbolStr]);
    const [users, setUsers] = useState<User[]>([]);
    const [navContext, setNavContext] = useState<string | null>(null);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [refreshError, setRefreshError] = useState<string | null>(null);
    const [offlineCachedAt, setOfflineCachedAt] = useState<number | null>(null);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [syncTick, setSyncTick] = useState(0);
    const loadedSymbolRef = useRef<string | null>(null);
    const usersLoadedRef = useRef(false);
    const suppressSelfSyncRef = useRef(false);

    // Underlying holdings filters
    const [holdingsQuery, setHoldingsQuery] = useState('');
    const [showAllHoldings, setShowAllHoldings] = useState(false);

    // Activities tab filters
    const [filterType, setFilterType] = useState('');
    const [filterAccount, setFilterAccount] = useState('');
    const [filterAccountType, setFilterAccountType] = useState('');
    const [filterPlatform, setFilterPlatform] = useState('');

    // Activity add/edit & Exit Position modal state
    const [showActivityModal, setShowActivityModal] = useState(false);
    const [editingActivity, setEditingActivity] = useState<any | null>(null);
    const [activityPreset, setActivityPreset] = useState<ActivityFormPreset | null>(null);
    const [actionSuccess, setActionSuccess] = useState<string | null>(null);

    const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

    useEffect(() => {
        setShowActivityModal(false);
        setEditingActivity(null);
        setActivityPreset(null);
        setActionSuccess(null);
    }, [symbolStr]);

    useLiveSync({
        enabled: Boolean(symbolStr),
        onSync: () => {
            if (suppressSelfSyncRef.current) return;
            setSyncTick((t) => t + 1);
        },
    });

    useEffect(() => {
        if (from) {
            setNavContext(from);
            sessionStorage.setItem('navContext', from);
        } else {
            const stored = sessionStorage.getItem('navContext');
            if (stored) setNavContext(stored);
        }
    }, [from]);

    const handleBack = () => {
        sessionStorage.removeItem('navContext');
    };

    useEffect(() => {
        if (usersLoadedRef.current) {
            return;
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            return;
        }
        const controller = new AbortController();
        fetch('/api/users', { signal: controller.signal })
            .then(res => (res.ok ? res.json() : null))
            .then(resData => {
                if (!controller.signal.aborted && Array.isArray(resData)) {
                    usersLoadedRef.current = true;
                    setUsers(resData);
                }
            })
            .catch(err => {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                console.error('Failed to fetch users', err);
            });
        return () => controller.abort();
    }, [syncTick]);

    useEffect(() => {
        if (offlineCachedAt === null) return;
        const id = window.setInterval(() => {
            setNowMs(Date.now());
        }, 30_000);
        return () => window.clearInterval(id);
    }, [offlineCachedAt]);

    useEffect(() => {
        if (!symbolStr) return;

        const controller = new AbortController();
        const cacheKey = ClientCache.generateKey('analysis_v3', { symbol: symbolStr, currency: selectedCurrency });

        const fetchAnalysis = async () => {
            await Promise.resolve();
            if (controller.signal.aborted) return;

            const rawCached = ClientCache.getWithMeta<AnalysisData>(cacheKey, { allowStale: true });
            const validCached =
                rawCached &&
                rawCached.data &&
                typeof rawCached.data === 'object' &&
                !('error' in rawCached.data) &&
                rawCached.data.stats &&
                (rawCached.data.positionHistory === undefined ||
                    Array.isArray(rawCached.data.positionHistory))
                    ? rawCached
                    : null;
            const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

            if (loadedSymbolRef.current !== `${symbolStr}|${selectedCurrency}` && validCached && !validCached.isStale) {
                loadedSymbolRef.current = null;
                setDataState({ symbol: symbolStr, currency: selectedCurrency, data: validCached.data });
                setOfflineCachedAt(isOffline ? validCached.timestamp : null);
                setNowMs(Date.now());
            }

            if (isOffline) {
                if (loadedSymbolRef.current === `${symbolStr}|${selectedCurrency}`) {
                    return;
                }
                if (validCached) {
                    loadedSymbolRef.current = null;
                    setDataState({ symbol: symbolStr, currency: selectedCurrency, data: validCached.data });
                    setOfflineCachedAt(validCached.timestamp);
                    setRefreshError(null);
                    setNowMs(Date.now());
                } else {
                    loadedSymbolRef.current = null;
                    setOfflineCachedAt(null);
                    setDataState({
                        symbol: symbolStr,
                        currency: selectedCurrency,
                        data: { error: 'Offline and no cached data available for this symbol.' } as any,
                    });
                }
                return;
            }

            try {
                const res = await fetch(
                    `/api/analysis/${encodeURIComponent(symbolStr)}?currency=${encodeURIComponent(selectedCurrency)}`,
                    {
                        signal: controller.signal,
                        cache: 'no-store',
                    }
                );
                const newData = await res.json().catch(() => ({}));
                if (controller.signal.aborted) return;

                if (!res.ok || !newData || typeof newData !== 'object' || 'error' in newData || !newData.stats) {
                    if (
                        typeof navigator !== 'undefined' &&
                        navigator.onLine === false &&
                        validCached &&
                        loadedSymbolRef.current !== `${symbolStr}|${selectedCurrency}`
                    ) {
                        loadedSymbolRef.current = null;
                        setDataState({ symbol: symbolStr, currency: selectedCurrency, data: validCached.data });
                        setOfflineCachedAt(validCached.timestamp);
                        setRefreshError(null);
                        setNowMs(Date.now());
                        return;
                    }
                    if (loadedSymbolRef.current === `${symbolStr}|${selectedCurrency}`) {
                        return;
                    }
                    if (!(validCached && !validCached.isStale)) {
                        loadedSymbolRef.current = null;
                        setOfflineCachedAt(null);
                        setDataState({
                            symbol: symbolStr,
                            currency: selectedCurrency,
                            data:
                                newData && typeof newData === 'object' && 'error' in newData
                                    ? (newData as any)
                                    : ({ error: `HTTP ${res.status}` } as any),
                        });
                    }
                    return;
                }

                loadedSymbolRef.current = `${symbolStr}|${selectedCurrency}`;
                setDataState({ symbol: symbolStr, currency: selectedCurrency, data: newData });
                setOfflineCachedAt(null);
                setRefreshError(null);
                setNowMs(Date.now());
                ClientCache.set(cacheKey, capSymbolAnalysisForClientCache(newData));
            } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                console.error('Failed to fetch analysis', err);
                if (validCached && loadedSymbolRef.current !== `${symbolStr}|${selectedCurrency}`) {
                    loadedSymbolRef.current = null;
                    setDataState({ symbol: symbolStr, currency: selectedCurrency, data: validCached.data });
                    setOfflineCachedAt(validCached.timestamp);
                    setRefreshError(null);
                    setNowMs(Date.now());
                    return;
                }
                if (loadedSymbolRef.current !== `${symbolStr}|${selectedCurrency}`) {
                    loadedSymbolRef.current = null;
                    setOfflineCachedAt(null);
                    const isCurrentlyOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
                    setDataState({
                        symbol: symbolStr,
                        currency: selectedCurrency,
                        data: {
                            error: isCurrentlyOffline
                                ? 'Offline and no cached data available for this symbol.'
                                : 'Network error while loading symbol analysis.',
                        } as any,
                    });
                }
            }
        };

        void fetchAnalysis();
        return () => controller.abort();
    }, [symbolStr, selectedCurrency, syncTick]);

    const resolvedPositionHistory = useMemo(() => {
        if (!data) return undefined;
        if (Array.isArray(data.positionHistory)) {
            return data.positionHistory;
        }
        return buildSymbolPositionHistory(
            data.historical,
            data.activities,
            undefined,
            data.stats?.marketPrice
        );
    }, [data]);

    const sortedActivities = useMemo(() => {
        if (!data?.activities) return [];
        return [...data.activities].sort(
            (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
        );
    }, [data]);

    const filteredActivities = useMemo(() => {
        return sortedActivities
            .filter((a: any) => !filterType || a.type === filterType)
            .filter((a: any) => !filterAccount || a.account?.name === filterAccount)
            .filter((a: any) => !filterAccountType || a.account?.type === filterAccountType)
            .filter((a: any) => !filterPlatform || a.platform?.name === filterPlatform);
    }, [sortedActivities, filterType, filterAccount, filterAccountType, filterPlatform]);

    const normalizedTopHoldings = useMemo(() => {
        return sanitizeStoredHoldings(data?.stats?.topHoldings).map((entry, idx) => ({
            entry,
            rank: idx + 1,
        }));
    }, [data]);

    const filteredTopHoldings = useMemo(() => {
        const q = holdingsQuery.trim().toLowerCase();
        if (!q) return normalizedTopHoldings;
        return normalizedTopHoldings.filter(({ entry }) => {
            const hay = `${entry.name} ${entry.ticker || ''} ${entry.sector || ''} ${entry.country || ''}`.toLowerCase();
            return hay.includes(q);
        });
    }, [normalizedTopHoldings, holdingsQuery]);

    const trackedHoldingsWeight = useMemo(() => {
        return normalizedTopHoldings.reduce((sum, { entry }) => sum + entry.weight, 0);
    }, [normalizedTopHoldings]);

    const sectorAllocations = useMemo(() => {
        return (
            data?.stats?.sectorAllocations
                ?.flatMap((obj) =>
                    Object.entries(obj).map(([key, value]) => ({
                        name: key.replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase()),
                        value: (value as number) * 100,
                    }))
                )
                .sort((a, b) => b.value - a.value) || []
        );
    }, [data]);

    const countryAllocations = useMemo(() => {
        return (
            data?.stats?.countryAllocations
                ?.flatMap((obj) =>
                    obj && typeof obj === 'object'
                        ? Object.entries(obj).map(([key, value]) => ({
                              name: key,
                              value: (value as number) * 100,
                          }))
                        : []
                )
                .filter((item) => Number.isFinite(item.value) && item.value > 0)
                .sort((a, b) => b.value - a.value) || []
        );
    }, [data]);

    const accountAllocations = useMemo(() => {
        const accounts = data?.allocation?.accounts || [];
        const totalAllocValue = accounts.reduce((sum, acc) => sum + acc.value, 0);
        return accounts
            .map((acc) => {
                const user = users.find((u) => u.username === acc.name);
                const displayName = user?.name || acc.name;
                return {
                    name: `${displayName} · ${acc.type}`,
                    quantity: acc.quantity,
                    value: acc.value,
                    percent: totalAllocValue > 0 ? (acc.value / totalAllocValue) * 100 : 0,
                };
            })
            .sort((a, b) => b.value - a.value);
    }, [data, users]);

    if (!data) return <SymbolSkeleton />;

    if ('error' in data) {
        return (
            <div className={styles.container}>
                <div className={styles.errorState}>Error: {(data as any).error}</div>
            </div>
        );
    }

    if (!data.stats) {
        return (
            <div className={styles.container}>
                <div className={styles.errorState}>Error: Invalid data received</div>
            </div>
        );
    }

    const isPositive = data.stats.absoluteReturn >= 0;
    const holdingValueConverted = convert(data.stats.currentValue || 0, data.currency);

    const handleRefresh = async () => {
        if (!canRefresh || !data || isRefreshing) return;
        const reqSeq = ++refreshSeqRef.current;
        const reqCurrency = selectedCurrency;
        const reqSymbol = data.symbol;
        setIsRefreshing(true);
        setRefreshError(null);

        try {
            const refreshRes = await fetch('/api/market-data/refresh', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ symbol: reqSymbol }),
            });
            const refreshPayload = await refreshRes.json().catch(() => ({}));
            if (reqSeq !== refreshSeqRef.current || activeCurrencyRef.current !== reqCurrency || activeSymbolRef.current !== reqSymbol) return;
            if (!refreshRes.ok) {
                setRefreshError(refreshPayload?.error || `Refresh failed (HTTP ${refreshRes.status})`);
                return;
            }

            const res = await fetch(
                `/api/analysis/${encodeURIComponent(reqSymbol)}?currency=${encodeURIComponent(reqCurrency)}`,
                {
                    cache: 'no-store',
                }
            );
            const newData = await res.json().catch(() => ({}));
            if (reqSeq !== refreshSeqRef.current || activeCurrencyRef.current !== reqCurrency || activeSymbolRef.current !== reqSymbol) return;
            if (!res.ok || !newData || typeof newData !== 'object' || 'error' in newData || !newData.stats) {
                setRefreshError(newData?.error || `Failed to reload analysis (HTTP ${res.status})`);
                return;
            }

            const resolvedSymbol = symbolStr || reqSymbol;
            loadedSymbolRef.current = `${resolvedSymbol}|${reqCurrency}`;
            setDataState({ symbol: resolvedSymbol, currency: reqCurrency, data: newData });
            setOfflineCachedAt(null);
            // Emit before ClientCache.set so MARKET_SYNCED clears stale caches without wiping the fresh result
            try {
                suppressSelfSyncRef.current = true;
                emitLiveSyncEvent('MARKET_SYNCED', { reason: 'manual-symbol-refresh' });
            } finally {
                suppressSelfSyncRef.current = false;
            }
            const cacheKey = ClientCache.generateKey('analysis_v3', { symbol: resolvedSymbol, currency: reqCurrency });
            ClientCache.set(cacheKey, capSymbolAnalysisForClientCache(newData));
        } catch (error) {
            if (reqSeq !== refreshSeqRef.current || activeCurrencyRef.current !== reqCurrency || activeSymbolRef.current !== reqSymbol) return;
            console.error('Refresh failed', error);
            setRefreshError('Network error while refreshing quote.');
        } finally {
            if (reqSeq === refreshSeqRef.current) {
                setIsRefreshing(false);
            }
        }
    };

    const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const tabs: Array<'overview' | 'tax-lots' | 'activities'> = ['overview', 'tax-lots', 'activities'];
        const currentIndex = tabs.indexOf(activeTab);
        let nextIndex: number | null = null;

        if (e.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') nextIndex = 0;
        else if (e.key === 'End') nextIndex = tabs.length - 1;

        if (nextIndex !== null) {
            e.preventDefault();
            setActiveTab(tabs[nextIndex]);
            tabRefs.current[nextIndex]?.focus();
        }
    };

    let backHref = '/analysis/allocation';
    let backLabel = 'Back to Allocation Analysis';

    if (navContext === 'dashboard') {
        backHref = '/';
        backLabel = 'Back to Dashboard';
    } else if (navContext === 'comparison') {
        backHref = '/analysis/comparison';
        backLabel = 'Back to Comparison';
    } else if (navContext === 'rebalancer') {
        backHref = '/rebalancer';
        backLabel = 'Back to Rebalancer';
    } else if (navContext === 'activities') {
        backHref = '/activities';
        backLabel = 'Back to Activities';
    }

    const low52 = data.stats.fiftyTwoWeekLow;
    const high52 = data.stats.fiftyTwoWeekHigh;
    const has52WRange = typeof low52 === 'number' && typeof high52 === 'number' && high52 > low52;
    const rangePosition = has52WRange
        ? Math.min(100, Math.max(0, ((data.stats.marketPrice - low52) / (high52 - low52)) * 100))
        : 0;

    const estAnnualDiv = data.stats.dividendRate && data.stats.quantity > 0
        ? data.stats.dividendRate * data.stats.quantity
        : null;

    const hasActiveFilters = Boolean(filterType || filterAccount || filterAccountType || filterPlatform);
    const hasActivePosition = data.stats.quantity > ACTIVE_QUANTITY_EPSILON;
    const isOfflineMode = offlineCachedAt !== null;

    const clearFilters = () => {
        setFilterType('');
        setFilterAccount('');
        setFilterAccountType('');
        setFilterPlatform('');
    };

    const buildSymbolPreset = (mode: 'add' | 'exit-position'): ActivityFormPreset => ({
        symbol: data.symbol,
        symbolName: data.name,
        investmentType: data.investmentType || data.investment?.type,
        currency: data.currency,
        type: mode === 'exit-position' ? 'SELL' : 'BUY',
        price: data.stats.marketPrice > 0 ? data.stats.marketPrice : undefined,
        lockSymbol: true,
        mode,
    });

    const handleExitPosition = () => {
        if (!canEdit || !hasActivePosition || isOfflineMode) return;
        setActionSuccess(null);
        setEditingActivity(null);
        setActivityPreset(buildSymbolPreset('exit-position'));
        setShowActivityModal(true);
    };

    const handleAddActivity = () => {
        if (!canEdit || isOfflineMode) return;
        setActionSuccess(null);
        setEditingActivity(null);
        setActivityPreset(buildSymbolPreset('add'));
        setShowActivityModal(true);
    };

    const handleEditActivity = (activity: any) => {
        if (!canEdit || isOfflineMode) return;
        setActionSuccess(null);
        setActivityPreset(null);
        setEditingActivity({
            ...activity,
            investment: activity.investment ?? {
                symbol: data.symbol,
                name: data.name,
                type: data.investmentType || data.investment?.type || 'EQUITY',
                currencyCode: data.investment?.currencyCode || data.currency,
            },
        });
        setShowActivityModal(true);
    };

    return (
        <FadeInContent className={styles.container}>
            <div className={styles.backLinkContainer}>
                <Link href={backHref} className={styles.backLink} onClick={handleBack}>
                    <MdArrowBack size={16} />
                    <span>{backLabel}</span>
                </Link>
            </div>

            <header className={styles.header}>
                <div className={styles.headerLeft}>
                    <div className={styles.titleRow}>
                        <h1 className={styles.title}>{data.name}</h1>
                        <span className={styles.symbolPill}>{data.symbol}</span>
                        {offlineCachedAt !== null && (
                            <span className={styles.offlinePill} role="status">
                                Offline &bull; Cached {formatRelativeAge(offlineCachedAt, nowMs)}
                            </span>
                        )}
                    </div>
                    <div className={styles.metaChips}>
                        <span className={styles.metaChip}>{data.currency}</span>
                        {data.stats.sector && (
                            <span className={styles.metaChip}>{data.stats.sector}</span>
                        )}
                        {data.stats.country && (
                            <span className={styles.metaChip}>{data.stats.country}</span>
                        )}
                        <span className={styles.metaChip}>
                            {data.stats.activityCount} {data.stats.activityCount === 1 ? 'Activity' : 'Activities'}
                        </span>
                    </div>
                </div>

                {(canRefresh || canEdit) && (
                    <div className={styles.headerActions}>
                        {refreshError && (
                            <span className={styles.refreshError} role="status">
                                {refreshError}
                            </span>
                        )}
                        {canEdit && hasActivePosition && (
                            <button
                                type="button"
                                id="exit-position-btn"
                                className={styles.exitButton}
                                onClick={handleExitPosition}
                                disabled={isOfflineMode}
                                title={isOfflineMode ? 'Unavailable while offline' : 'Record a sell order for this position'}
                            >
                                <MdExitToApp size={18} aria-hidden="true" />
                                <span>Exit Position</span>
                            </button>
                        )}
                        {canRefresh && (
                            <button
                                type="button"
                                id="refresh-btn"
                                className={styles.refreshButton}
                                onClick={handleRefresh}
                                disabled={isRefreshing}
                                title="Refresh Market Data"
                            >
                                <MdRefresh size={18} className={isRefreshing ? styles.spinning : undefined} />
                                <span>{isRefreshing ? 'Refreshing...' : 'Refresh Quote'}</span>
                            </button>
                        )}
                    </div>
                )}
            </header>

            <CollapsibleBanner isVisible={Boolean(actionSuccess)}>
                <div className={styles.successBanner} role="status">
                    <span>{actionSuccess}</span>
                    <button
                        type="button"
                        className={styles.bannerDismiss}
                        onClick={() => setActionSuccess(null)}
                        aria-label="Dismiss notification"
                    >
                        <MdClose size={18} aria-hidden="true" />
                    </button>
                </div>
            </CollapsibleBanner>

            <div className={styles.tablistBar}>
                <div
                    role="tablist"
                    aria-label="Symbol details sections"
                    className={styles.tablist}
                    onKeyDown={handleTabKeyDown}
                >
                    <button
                        ref={el => { tabRefs.current[0] = el; }}
                        type="button"
                        role="tab"
                        id="symbol-tab-overview"
                        aria-selected={activeTab === 'overview'}
                        aria-controls="symbol-panel-overview"
                        tabIndex={activeTab === 'overview' ? 0 : -1}
                        className={styles.tabBtn}
                        onClick={() => setActiveTab('overview')}
                    >
                        Overview
                        {activeTab === 'overview' && (
                            <SlidingIndicator
                                layoutId="symbol-detail-tab"
                                className={styles.tabIndicator}
                            />
                        )}
                    </button>
                    <button
                        ref={el => { tabRefs.current[1] = el; }}
                        type="button"
                        role="tab"
                        id="symbol-tab-tax-lots"
                        aria-selected={activeTab === 'tax-lots'}
                        aria-controls="symbol-panel-tax-lots"
                        tabIndex={activeTab === 'tax-lots' ? 0 : -1}
                        className={styles.tabBtn}
                        onClick={() => setActiveTab('tax-lots')}
                    >
                        Tax Lots &amp; ACB
                        {Array.isArray(data.openLots) && data.openLots.length > 0 && (
                            <span className={styles.tabCount}>{data.openLots.length}</span>
                        )}
                        {activeTab === 'tax-lots' && (
                            <SlidingIndicator
                                layoutId="symbol-detail-tab"
                                className={styles.tabIndicator}
                            />
                        )}
                    </button>
                    <button
                        ref={el => { tabRefs.current[2] = el; }}
                        type="button"
                        role="tab"
                        id="symbol-tab-activities"
                        aria-selected={activeTab === 'activities'}
                        aria-controls="symbol-panel-activities"
                        tabIndex={activeTab === 'activities' ? 0 : -1}
                        className={styles.tabBtn}
                        onClick={() => setActiveTab('activities')}
                    >
                        Activities
                        <span className={styles.tabCount}>{data.activities.length}</span>
                        {activeTab === 'activities' && (
                            <SlidingIndicator
                                layoutId="symbol-detail-tab"
                                className={styles.tabIndicator}
                            />
                        )}
                    </button>
                </div>
            </div>

            {activeTab === 'overview' && (
                <TabPanelTransition
                    panelKey="overview"
                    role="tabpanel"
                    id="symbol-panel-overview"
                    ariaLabelledBy="symbol-tab-overview"
                    className={styles.content}
                >
                    {/* Tier 1: Executive Wealth Strip */}
                    <section className={styles.executiveGrid}>
                        <div className={styles.heroCard}>
                            <div className={styles.heroTop}>
                                <span className={styles.heroLabel}>Position Value</span>
                                <div className={styles.heroValue}>
                                    <AnimatedNumber
                                        value={convert(data.stats.currentValue, data.currency)}
                                        format={format}
                                    />
                                </div>
                                <div className={styles.heroChange}>
                                    <span>{isPositive ? '▲ +' : '▼ '}{format(convert(data.stats.absoluteReturn, data.currency))}</span>
                                    <span>({isPositive ? '+' : ''}{data.stats.percentReturn.toFixed(2)}%)</span>
                                    <span className={styles.heroChangeLabel}>Total</span>
                                </div>
                            </div>

                            <div className={styles.heroMetaGrid}>
                                <div className={styles.heroMetaItem}>
                                    <span className={styles.heroMetaLabel}>Market Price</span>
                                    <span className={styles.heroMetaValue}>
                                        {format(convert(data.stats.marketPrice, data.currency))}
                                    </span>
                                </div>
                                <div className={styles.heroMetaItem}>
                                    <span className={styles.heroMetaLabel}>Avg Cost</span>
                                    <span className={styles.heroMetaValue}>
                                        {format(convert(data.stats.avgPrice, data.currency))}
                                    </span>
                                </div>
                                <div className={styles.heroMetaItem}>
                                    <span className={styles.heroMetaLabel}>Shares Held</span>
                                    <span className={styles.heroMetaValue}>
                                        {formatQuantity(data.stats.quantity)}
                                    </span>
                                </div>
                            </div>
                        </div>

                        <div className={styles.kpiCard}>
                            <div className={styles.kpiHeader}>
                                <span className={styles.kpiLabel}>Total Return</span>
                                <span className={`${styles.kpiPill} ${isPositive ? styles.positivePill : styles.negativePill}`}>
                                    {isPositive ? '+' : ''}{data.stats.percentReturn.toFixed(2)}%
                                </span>
                            </div>
                            <div className={`${styles.kpiValue} ${isPositive ? styles.positiveText : styles.negativeText}`}>
                                {isPositive ? '+' : ''}{format(convert(data.stats.absoluteReturn, data.currency))}
                            </div>
                            <div className={styles.kpiFooter}>
                                <div className={styles.kpiFootDivider} />
                                <div className={styles.kpiSubRow}>
                                    <span>Cost Basis: <strong>{format(convert(data.stats.totalInvestment, data.currency))}</strong></span>
                                    <span>Fees: <strong>{format(convert(data.stats.totalFees, data.currency))}</strong></span>
                                </div>
                            </div>
                        </div>

                        <div className={styles.kpiCard}>
                            <div className={styles.kpiHeader}>
                                <span className={styles.kpiLabel}>Dividends Received</span>
                                {data.stats.dividendYield ? (
                                    <span className={`${styles.kpiPill} ${styles.positivePill}`}>
                                        Yield {(data.stats.dividendYield * 100).toFixed(2)}%
                                    </span>
                                ) : (
                                    <span className={styles.kpiTag}>Income</span>
                                )}
                            </div>
                            <div className={styles.kpiValue}>
                                {data.stats.totalDividends !== undefined
                                    ? format(convert(data.stats.totalDividends, data.currency))
                                    : format(0)}
                            </div>
                            <div className={styles.kpiFooter}>
                                <div className={styles.kpiFootDivider} />
                                <div className={styles.kpiSubRow}>
                                    <span>
                                        Rate/Sh:{' '}
                                        <strong>
                                            {data.stats.dividendRate
                                                ? format(convert(data.stats.dividendRate, data.currency))
                                                : '—'}
                                        </strong>
                                    </span>
                                    <span>
                                        Est. Annual:{' '}
                                        <strong>
                                            {estAnnualDiv !== null
                                                ? format(convert(estAnnualDiv, data.currency))
                                                : '—'}
                                        </strong>
                                    </span>
                                </div>
                                {(data.stats.dripCount ?? 0) > 0 && (
                                    <div className={styles.kpiSubRow}>
                                        <span>
                                            DRIP Reinvested:{' '}
                                            <strong className={styles.tealText}>
                                                {format(convert(data.stats.totalDripAmount || 0, data.currency))}
                                            </strong>
                                            {data.stats.totalDividends && data.stats.totalDividends > 0
                                                ? ` (${Math.min(100, ((data.stats.totalDripAmount || 0) / data.stats.totalDividends) * 100).toFixed(0)}%)`
                                                : ''}
                                        </span>
                                        <span>
                                            <strong>{formatQuantity(data.stats.totalDripShares || 0)}</strong> sh
                                        </span>
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className={styles.kpiCard}>
                            <div className={styles.kpiHeader}>
                                <span className={styles.kpiLabel}>Holding Tenure</span>
                                <span className={styles.kpiTag}>{data.stats.activityCount} Trades</span>
                            </div>
                            <div className={styles.kpiValue}>{data.stats.investmentAge}</div>
                            <div className={styles.kpiFooter}>
                                {has52WRange ? (
                                    <div className={styles.rangeTrackWrap}>
                                        <div className={styles.rangeHeader}>
                                            <span>52W Low</span>
                                            <span>52W High</span>
                                        </div>
                                        <div className={styles.rangeTrack}>
                                            <div className={styles.rangeFill} style={{ width: `${rangePosition}%` }} />
                                            <span className={styles.rangeMarker} style={{ left: `${rangePosition}%` }} />
                                        </div>
                                        <div className={styles.kpiSubRow}>
                                            <strong>{format(convert(low52, data.currency))}</strong>
                                            <strong>{format(convert(high52, data.currency))}</strong>
                                        </div>
                                    </div>
                                ) : (
                                    <>
                                        <div className={styles.kpiFootDivider} />
                                        <div className={styles.kpiSubRow}>
                                            <span>Sector: <strong>{data.stats.sector || 'N/A'}</strong></span>
                                            <span>Country: <strong>{data.stats.country || 'N/A'}</strong></span>
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>
                    </section>

                    {/* Tier 2: Chart Section */}
                    <section className={styles.chartSection}>
                        <StockChart
                            data={data.historical}
                            currency={data.currency}
                            avgPriceHistory={data.avgPriceHistory}
                            symbol={data.symbol}
                            positionHistory={resolvedPositionHistory}
                        />
                    </section>

                    {/* Tier 3: Allocation & Fundamentals */}
                    <div className={styles.splitGrid}>
                        <section className={styles.detailCard}>
                            <div className={styles.detailCardHeader}>
                                <h2 className={styles.detailCardTitle}>Account Allocation</h2>
                                <span className={styles.kpiTag}>
                                    {accountAllocations.length} {accountAllocations.length === 1 ? 'Account' : 'Accounts'}
                                </span>
                            </div>

                            {accountAllocations.length > 0 ? (
                                <>
                                    <div className={styles.stackedBar} aria-hidden="true">
                                        {accountAllocations.map((item, idx) => (
                                            <div
                                                key={item.name}
                                                className={styles.stackedSegment}
                                                style={{
                                                    width: `${item.percent}%`,
                                                    backgroundColor: ALLOCATION_PALETTE[idx % ALLOCATION_PALETTE.length],
                                                }}
                                            />
                                        ))}
                                    </div>
                                    <ul className={styles.allocList}>
                                        {accountAllocations.map((item, idx) => {
                                            const color = ALLOCATION_PALETTE[idx % ALLOCATION_PALETTE.length];
                                            return (
                                                <li key={item.name} className={styles.allocRow}>
                                                    <div className={styles.allocRowTop}>
                                                        <div className={styles.allocNameWrap}>
                                                            <span className={styles.allocDot} style={{ backgroundColor: color }} />
                                                            <span className={styles.allocName}>{item.name}</span>
                                                            <span className={styles.allocSub}>
                                                                ({formatQuantity(item.quantity)} sh)
                                                            </span>
                                                        </div>
                                                        <div className={styles.allocStats}>
                                                            <span className={styles.allocVal}>
                                                                {format(convert(item.value, data.currency))}
                                                            </span>
                                                            <span className={styles.allocPct}>
                                                                {item.percent.toFixed(1)}%
                                                            </span>
                                                        </div>
                                                    </div>
                                                    <div className={styles.allocBarTrack}>
                                                        <div
                                                            className={styles.allocBarFill}
                                                            style={{ width: `${item.percent}%`, backgroundColor: color }}
                                                        />
                                                    </div>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                </>
                            ) : (
                                <div className={styles.emptyState}>No active position held across accounts</div>
                            )}
                        </section>

                        {sectorAllocations.length > 0 && (
                            <section className={styles.detailCard}>
                                <div className={styles.detailCardHeader}>
                                    <h2 className={styles.detailCardTitle}>Sector Exposure</h2>
                                    <span className={styles.kpiTag}>{sectorAllocations.length} Sectors</span>
                                </div>

                                <div className={styles.stackedBar} aria-hidden="true">
                                    {sectorAllocations.map((item, idx) => (
                                        <div
                                            key={item.name}
                                            className={styles.stackedSegment}
                                            style={{
                                                width: `${item.value}%`,
                                                backgroundColor: ALLOCATION_PALETTE[idx % ALLOCATION_PALETTE.length],
                                            }}
                                        />
                                    ))}
                                </div>

                                <ul className={`${styles.allocList} ${sectorAllocations.length > 8 ? styles.allocListScrollable : ''}`}>
                                    {sectorAllocations.map((item, idx) => {
                                        const color = ALLOCATION_PALETTE[idx % ALLOCATION_PALETTE.length];
                                        return (
                                            <li key={item.name} className={styles.allocRow}>
                                                <div className={styles.allocRowTop}>
                                                    <div className={styles.allocNameWrap}>
                                                        <span className={styles.allocDot} style={{ backgroundColor: color }} />
                                                        <span className={styles.allocName}>{item.name}</span>
                                                    </div>
                                                    <div className={styles.allocStats}>
                                                        {holdingValueConverted > 0 && (
                                                            <span className={styles.allocVal}>
                                                                {format(holdingValueConverted * (item.value / 100))}
                                                            </span>
                                                        )}
                                                        <span className={styles.allocPct}>{item.value.toFixed(2)}%</span>
                                                    </div>
                                                </div>
                                                <div className={styles.allocBarTrack}>
                                                    <div
                                                        className={styles.allocBarFill}
                                                        style={{ width: `${item.value}%`, backgroundColor: color }}
                                                    />
                                                </div>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </section>
                        )}

                        {countryAllocations.length > 0 ? (
                            <section className={styles.detailCard}>
                                <div className={styles.detailCardHeader}>
                                    <h2 className={styles.detailCardTitle}>Geographic Exposure</h2>
                                    <span className={styles.kpiTag}>{countryAllocations.length} {countryAllocations.length === 1 ? 'Country' : 'Countries'}</span>
                                </div>

                                <div className={styles.stackedBar} aria-hidden="true">
                                    {countryAllocations.map((item, idx) => (
                                        <div
                                            key={item.name}
                                            className={styles.stackedSegment}
                                            style={{
                                                width: `${item.value}%`,
                                                backgroundColor: ALLOCATION_PALETTE[idx % ALLOCATION_PALETTE.length],
                                            }}
                                        />
                                    ))}
                                </div>

                                <ul className={`${styles.allocList} ${countryAllocations.length > 8 ? styles.allocListScrollable : ''}`}>
                                    {countryAllocations.map((item, idx) => {
                                        const color = ALLOCATION_PALETTE[idx % ALLOCATION_PALETTE.length];
                                        return (
                                            <li key={item.name} className={styles.allocRow}>
                                                <div className={styles.allocRowTop}>
                                                    <div className={styles.allocNameWrap}>
                                                        <span className={styles.allocDot} style={{ backgroundColor: color }} />
                                                        <span className={styles.allocName}>{item.name}</span>
                                                    </div>
                                                    <div className={styles.allocStats}>
                                                        {holdingValueConverted > 0 && (
                                                            <span className={styles.allocVal}>
                                                                {format(holdingValueConverted * (item.value / 100))}
                                                            </span>
                                                        )}
                                                        <span className={styles.allocPct}>{item.value.toFixed(2)}%</span>
                                                    </div>
                                                </div>
                                                <div className={styles.allocBarTrack}>
                                                    <div
                                                        className={styles.allocBarFill}
                                                        style={{ width: `${item.value}%`, backgroundColor: color }}
                                                    />
                                                </div>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </section>
                        ) : (sectorAllocations.length > 0 || /\b(etf|ishares|vanguard|bmo|td|cibc|index|fund|trust)\b/i.test(data.name || '')) && (() => {
                            const fallbackCountry = data.stats.country || inferSingleCountryFromFundName(data.name);
                            return (
                                <section className={styles.detailCard}>
                                    <div className={styles.detailCardHeader}>
                                        <h2 className={styles.detailCardTitle}>Geographic Exposure</h2>
                                        <span className={styles.kpiTag}>{fallbackCountry || 'Pending Sync'}</span>
                                    </div>
                                    <div className={styles.emptyState}>
                                        No look-through geographic breakdown cached yet.
                                        {fallbackCountry ? ` Target market fallback: ${fallbackCountry}. ` : ' '}
                                        Run <strong>Refresh Quote</strong> above or <strong>Settings &rarr; Data Management &rarr; Run Full Metadata &amp; History Sync</strong> (check <code>[Look-Through]</code> / <code>[IssuerAdapter:*]</code> logs if still empty).
                                    </div>
                                </section>
                            );
                        })()}

                        {/* Underlying Holdings (paired next to Geographic Exposure) */}
                        {(normalizedTopHoldings.length > 0 ||
                            sectorAllocations.length > 0 ||
                            countryAllocations.length > 0 ||
                            /\b(etf|ishares|vanguard|bmo|td|cibc|index|fund|trust)\b/i.test(data.name || '')) && (() => {
                            const isYahooSource =
                                normalizedTopHoldings.length > 0 &&
                                normalizedTopHoldings.every(({ entry }) => entry.source === 'yahoo');
                            const topWeight = normalizedTopHoldings[0]?.entry.weight || 0.01;
                            const isSearching = Boolean(holdingsQuery.trim());
                            const visibleHoldings =
                                showAllHoldings || isSearching
                                    ? filteredTopHoldings
                                    : filteredTopHoldings.slice(0, 50);

                            return (
                                <section className={styles.detailCard}>
                                    <div className={styles.detailCardHeader}>
                                        <h2 className={styles.detailCardTitle}>Underlying Holdings</h2>
                                        <div className={styles.holdingsHeaderRight}>
                                            {normalizedTopHoldings.length > 0 && (
                                                <span className={styles.kpiTag}>
                                                    {isYahooSource ? 'Yahoo Top 10' : 'Direct Issuer'}
                                                </span>
                                            )}
                                            <span className={styles.kpiTag}>
                                                {normalizedTopHoldings.length > 0
                                                    ? `${normalizedTopHoldings.length} ${normalizedTopHoldings.length === 1 ? 'Holding' : 'Holdings'}`
                                                    : 'Pending Sync'}
                                            </span>
                                        </div>
                                    </div>

                                    {normalizedTopHoldings.length > 0 ? (
                                        <>
                                            <div className={styles.holdingsToolbar}>
                                                {normalizedTopHoldings.length > 10 ? (
                                                    <input
                                                        type="search"
                                                        className={styles.holdingsSearch}
                                                        value={holdingsQuery}
                                                        onChange={(e) => setHoldingsQuery(e.target.value)}
                                                        placeholder="Search holding name, ticker, sector, or country..."
                                                        aria-label="Filter underlying holdings"
                                                    />
                                                ) : (
                                                    <span />
                                                )}

                                                <div className={styles.holdingsTrackedSummary}>
                                                    Tracked weight:{' '}
                                                    <strong>{(trackedHoldingsWeight * 100).toFixed(1)}%</strong>
                                                    {holdingValueConverted > 0 && (
                                                        <>
                                                            {' '}
                                                            (<strong>{format(holdingValueConverted * trackedHoldingsWeight)}</strong>)
                                                        </>
                                                    )}
                                                </div>
                                            </div>

                                            {visibleHoldings.length === 0 ? (
                                                <div className={styles.emptyState}>
                                                    No underlying holdings match &ldquo;{holdingsQuery.trim()}&rdquo;.
                                                </div>
                                            ) : (
                                                <ul
                                                    className={`${styles.allocList} ${
                                                        visibleHoldings.length > 8 ? styles.holdingsScrollable : ''
                                                    }`}
                                                >
                                                    {visibleHoldings.map(({ entry: item, rank }) => {
                                                        const color = ALLOCATION_PALETTE[(rank - 1) % ALLOCATION_PALETTE.length];
                                                        const metaParts = [
                                                            item.assetClass === 'BOND' ? 'Bond' : undefined,
                                                            item.sector,
                                                            item.country,
                                                        ].filter(Boolean);
                                                        const pct = item.weight * 100;
                                                        const barWidth = Math.min(100, (item.weight / topWeight) * 100);
                                                        const key = `${item.isin || item.ticker || item.name}-${rank}`;

                                                        return (
                                                            <li key={key} className={styles.allocRow}>
                                                                <div className={styles.allocRowTop}>
                                                                    <div className={styles.allocNameWrap}>
                                                                        <span className={styles.holdingsRank}>#{rank}</span>
                                                                        <span
                                                                            className={styles.allocDot}
                                                                            style={{ backgroundColor: color }}
                                                                        />
                                                                        <span className={styles.allocName}>{item.name}</span>
                                                                        {item.ticker && (
                                                                            <span className={styles.holdingTickerPill}>
                                                                                {item.ticker}
                                                                            </span>
                                                                        )}
                                                                        {metaParts.length > 0 && (
                                                                            <span className={styles.holdingMetaTag}>
                                                                                {metaParts.join(' · ')}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <div className={styles.allocStats}>
                                                                        {holdingValueConverted > 0 && (
                                                                            <span className={styles.allocVal}>
                                                                                {format(holdingValueConverted * item.weight)}
                                                                            </span>
                                                                        )}
                                                                        <span className={styles.allocPct}>
                                                                            {pct.toFixed(2)}%
                                                                        </span>
                                                                    </div>
                                                                </div>
                                                                <div className={styles.allocBarTrack}>
                                                                    <div
                                                                        className={styles.allocBarFill}
                                                                        style={{
                                                                            width: `${barWidth}%`,
                                                                            backgroundColor: color,
                                                                        }}
                                                                    />
                                                                </div>
                                                            </li>
                                                        );
                                                    })}
                                                </ul>
                                            )}

                                            {!isSearching && filteredTopHoldings.length > 50 && (
                                                <div className={styles.holdingsFooter}>
                                                    <span>
                                                        Showing {visibleHoldings.length} of {filteredTopHoldings.length} holdings
                                                    </span>
                                                    <button
                                                        type="button"
                                                        className={styles.holdingsToggleBtn}
                                                        onClick={() => setShowAllHoldings(prev => !prev)}
                                                    >
                                                        {showAllHoldings
                                                            ? 'Show Top 50'
                                                            : `Show All ${filteredTopHoldings.length} Holdings`}
                                                    </button>
                                                </div>
                                            )}
                                        </>
                                    ) : (
                                        <div className={styles.emptyState}>
                                            No underlying stock holdings cached yet. Run <strong>Refresh Quote</strong> above or your issuer allocations push job to populate underlying look-through holdings.
                                        </div>
                                    )}
                                </section>
                            );
                        })()}

                        {sectorAllocations.length === 0 && countryAllocations.length === 0 && (
                            <section className={styles.detailCard}>
                                <div className={styles.detailCardHeader}>
                                    <h2 className={styles.detailCardTitle}>Security Fundamentals</h2>
                                    <span className={styles.kpiTag}>{data.currency}</span>
                                </div>

                                <div className={styles.fundamentalsList}>
                                    <div className={styles.fundamentalRow}>
                                        <span className={styles.fundamentalLabel}>Sector</span>
                                        <span className={styles.fundamentalValue}>{data.stats.sector || 'N/A'}</span>
                                    </div>
                                    <div className={styles.fundamentalRow}>
                                        <span className={styles.fundamentalLabel}>Country</span>
                                        <span className={styles.fundamentalValue}>{data.stats.country || 'N/A'}</span>
                                    </div>
                                    <div className={styles.fundamentalRow}>
                                        <span className={styles.fundamentalLabel}>52-Week High</span>
                                        <span className={styles.fundamentalValue}>
                                            {data.stats.fiftyTwoWeekHigh
                                                ? format(convert(data.stats.fiftyTwoWeekHigh, data.currency))
                                                : '—'}
                                        </span>
                                    </div>
                                    <div className={styles.fundamentalRow}>
                                        <span className={styles.fundamentalLabel}>52-Week Low</span>
                                        <span className={styles.fundamentalValue}>
                                            {data.stats.fiftyTwoWeekLow
                                                ? format(convert(data.stats.fiftyTwoWeekLow, data.currency))
                                                : '—'}
                                        </span>
                                    </div>
                                    <div className={styles.fundamentalRow}>
                                        <span className={styles.fundamentalLabel}>Cost Basis</span>
                                        <span className={styles.fundamentalValue}>
                                            {format(convert(data.stats.totalInvestment, data.currency))}
                                        </span>
                                    </div>
                                    <div className={styles.fundamentalRow}>
                                        <span className={styles.fundamentalLabel}>Total Fees Paid</span>
                                        <span className={styles.fundamentalValue}>
                                            {format(convert(data.stats.totalFees, data.currency))}
                                        </span>
                                    </div>
                                </div>
                            </section>
                        )}
                    </div>
                </TabPanelTransition>
            )}

            {activeTab === 'tax-lots' && (
                <TabPanelTransition
                    panelKey="tax-lots"
                    role="tabpanel"
                    id="symbol-panel-tax-lots"
                    ariaLabelledBy="symbol-tab-tax-lots"
                    className={styles.content}
                >
                    {data.fxAttribution && (
                        <section className={styles.fxStrip} aria-label="Price versus FX return attribution">
                            <div className={styles.kpiCard}>
                                <div className={styles.kpiHeader}>
                                    <span className={styles.kpiLabel}>Historical-FX Basis</span>
                                    <span className={styles.kpiTag}>{data.fxAttribution.primaryMethod}</span>
                                </div>
                                <div className={styles.kpiValue}>
                                    {format(data.fxAttribution.costBasisDisplay)}
                                </div>
                                <div className={styles.kpiSubRow}>
                                    <span>Display: <strong>{data.fxAttribution.displayCurrency}</strong></span>
                                    <span>Avg FX: <strong>{data.fxAttribution.avgAcqFxToDisplay.toFixed(4)}</strong></span>
                                </div>
                            </div>

                            <div className={styles.kpiCard}>
                                <div className={styles.kpiHeader}>
                                    <span className={styles.kpiLabel}>Market Price Gain</span>
                                    <span className={styles.kpiTag}>Unrealized</span>
                                </div>
                                <div className={`${styles.kpiValue} ${data.fxAttribution.localGain >= 0 ? styles.positiveText : styles.negativeText}`}>
                                    {data.fxAttribution.localGain >= 0 ? '+' : ''}{format(data.fxAttribution.localGain)}
                                </div>
                                <div className={styles.kpiSubRow}>
                                    <span>Realized: <strong>{data.fxAttribution.realizedLocalGain >= 0 ? '+' : ''}{format(data.fxAttribution.realizedLocalGain)}</strong></span>
                                </div>
                            </div>

                            <div className={styles.kpiCard}>
                                <div className={styles.kpiHeader}>
                                    <span className={styles.kpiLabel}>FX Impact</span>
                                    <span className={styles.kpiTag}>Currency</span>
                                </div>
                                <div className={`${styles.kpiValue} ${data.fxAttribution.fxGain >= 0 ? styles.positiveText : styles.negativeText}`}>
                                    {data.fxAttribution.fxGain >= 0 ? '+' : ''}{format(data.fxAttribution.fxGain)}
                                </div>
                                <div className={styles.kpiSubRow}>
                                    <span>Realized FX: <strong>{data.fxAttribution.realizedFxGain >= 0 ? '+' : ''}{format(data.fxAttribution.realizedFxGain)}</strong></span>
                                </div>
                            </div>

                            <div className={styles.kpiCard}>
                                <div className={styles.kpiHeader}>
                                    <span className={styles.kpiLabel}>Total Gain</span>
                                    <span className={styles.kpiTag}>Price + FX</span>
                                </div>
                                <div className={`${styles.kpiValue} ${data.fxAttribution.totalGain >= 0 ? styles.positiveText : styles.negativeText}`}>
                                    {data.fxAttribution.totalGain >= 0 ? '+' : ''}{format(data.fxAttribution.totalGain)}
                                </div>
                                <div className={styles.kpiSubRow}>
                                    <span>Realized: <strong>{data.fxAttribution.realizedGain >= 0 ? '+' : ''}{format(data.fxAttribution.realizedGain)}</strong></span>
                                </div>
                            </div>
                        </section>
                    )}

                    {Array.isArray(data.negativeAcbGains) && data.negativeAcbGains.length > 0 && (
                        <div className={styles.negativeAcbAlert} role="status">
                            <strong>CRA Subsection 40(3) Notice:</strong>{' '}
                            {data.negativeAcbGains.length} Return of Capital event(s) pushed ACB below zero, triggering{' '}
                            {format(data.negativeAcbGains.reduce((s, e) => s + e.excessRocDisplay, 0))} in immediate capital gains.
                        </div>
                    )}

                    <section className={styles.tableCard}>
                        <div className={styles.tableHeaderRow}>
                            <h2 className={styles.tableHeaderTitle}>Open Tax Lots</h2>
                            <span className={styles.mutedCell}>
                                {(data.openLots || []).length} open lot{(data.openLots || []).length === 1 ? '' : 's'}
                            </span>
                        </div>
                        <div className={styles.tableWrap}>
                            <table className={styles.table}>
                                <thead>
                                    <tr>
                                        <th>Acquired</th>
                                        <th>Account</th>
                                        <th>Owner</th>
                                        <th className={styles.alignRight}>Qty</th>
                                        <th className={styles.alignRight}>Unit Cost ({data.currency})</th>
                                        <th className={styles.alignRight}>Trade FX</th>
                                        <th className={styles.alignRight}>Cost Basis ({data.displayCurrency || selectedCurrency})</th>
                                        <th className={styles.alignRight}>Market Value</th>
                                        <th>Term</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(!data.openLots || data.openLots.length === 0) ? (
                                        <tr>
                                            <td colSpan={9} className={styles.emptyState}>
                                                No open tax lots for this symbol.
                                            </td>
                                        </tr>
                                    ) : (
                                        data.openLots.map((lot) => {
                                            const unitPriceDisplay =
                                                typeof data.fxAttribution?.marketPriceDisplay === 'number' &&
                                                Number.isFinite(data.fxAttribution.marketPriceDisplay)
                                                    ? data.fxAttribution.marketPriceDisplay
                                                    : convert(data.stats.marketPrice, data.currency);
                                            const currentLotVal = lot.remainingQuantity * unitPriceDisplay;
                                            const termLabel =
                                                lot.holdingTerm === 'ACB_POOLED'
                                                    ? 'ACB Pool'
                                                    : lot.holdingTerm === 'LONG_TERM'
                                                      ? `LT (${lot.holdingDays}d)`
                                                      : `ST (${lot.holdingDays}d)`;
                                            return (
                                                <tr key={lot.lotId}>
                                                    <td>
                                                        {formatDate(lot.acquiredDate)}
                                                        {lot.isDrip && <span className={`${styles.badge} ${styles.DRIP}`} style={{ marginLeft: '0.4rem' }}>DRIP</span>}
                                                    </td>
                                                    <td className={styles.mutedCell}>{lot.accountLabel}</td>
                                                    <td className={styles.mutedCell}>{lot.ownerName}</td>
                                                    <td className={styles.numCell}>{formatQuantity(lot.remainingQuantity)}</td>
                                                    <td className={styles.numCell}>{lot.unitCostNative.toFixed(2)}</td>
                                                    <td className={`${styles.numCell} ${styles.mutedCell}`}>{lot.fxRateAtAcquisitionToDisplay.toFixed(4)}</td>
                                                    <td className={styles.numCell}>{format(lot.totalCostDisplay)}</td>
                                                    <td className={`${styles.numCell} ${styles.strongCell}`}>{format(currentLotVal)}</td>
                                                    <td>
                                                        <span className={`${styles.badge} ${styles[lot.holdingTerm] || ''}`}>
                                                            {termLabel}
                                                        </span>
                                                    </td>
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </section>

                    <section className={styles.tableCard}>
                        <div className={styles.tableHeaderRow}>
                            <h2 className={styles.tableHeaderTitle}>Realized Disposals</h2>
                            <span className={styles.mutedCell}>
                                {(data.realizedDisposals || []).length} event{(data.realizedDisposals || []).length === 1 ? '' : 's'}
                            </span>
                        </div>
                        <div className={styles.tableWrap}>
                            <table className={styles.table}>
                                <thead>
                                    <tr>
                                        <th>Date</th>
                                        <th>Account</th>
                                        <th>Owner</th>
                                        <th>Method</th>
                                        <th className={styles.alignRight}>Qty Sold</th>
                                        <th className={styles.alignRight}>Proceeds</th>
                                        <th className={styles.alignRight}>Basis Removed</th>
                                        <th className={styles.alignRight}>Price Gain</th>
                                        <th className={styles.alignRight}>FX Gain</th>
                                        <th className={styles.alignRight}>Total Gain</th>
                                        <th>Term</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(!data.realizedDisposals || data.realizedDisposals.length === 0) ? (
                                        <tr>
                                            <td colSpan={11} className={styles.emptyState}>
                                                No realized disposals recorded yet.
                                            </td>
                                        </tr>
                                    ) : (
                                        data.realizedDisposals.map((disp, idx) => (
                                            <tr key={`${disp.activityId}-${idx}`}>
                                                <td>{formatDate(disp.date)}</td>
                                                <td className={styles.mutedCell}>{disp.accountLabel}</td>
                                                <td className={styles.mutedCell}>{disp.ownerName}</td>
                                                <td className={styles.mutedCell}>{disp.methodUsed}</td>
                                                <td className={styles.numCell}>{formatQuantity(disp.quantitySold)}</td>
                                                <td className={styles.numCell}>{format(disp.proceedsDisplay)}</td>
                                                <td className={styles.numCell}>{format(disp.costBasisRemovedDisplay)}</td>
                                                <td className={`${styles.numCell} ${disp.localPriceGainDisplay >= 0 ? styles.positiveText : styles.negativeText}`}>
                                                    {disp.localPriceGainDisplay >= 0 ? '+' : ''}{format(disp.localPriceGainDisplay)}
                                                </td>
                                                <td className={`${styles.numCell} ${disp.fxGainDisplay >= 0 ? styles.positiveText : styles.negativeText}`}>
                                                    {disp.fxGainDisplay >= 0 ? '+' : ''}{format(disp.fxGainDisplay)}
                                                </td>
                                                <td className={`${styles.numCell} ${styles.strongCell} ${disp.totalRealizedGainDisplay >= 0 ? styles.positiveText : styles.negativeText}`}>
                                                    {disp.totalRealizedGainDisplay >= 0 ? '+' : ''}{format(disp.totalRealizedGainDisplay)}
                                                </td>
                                                <td>
                                                    <span className={`${styles.badge} ${styles[disp.holdingTerm] || ''}`}>
                                                        {disp.holdingTerm.replace(/_/g, ' ')}
                                                    </span>
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </section>

                    {Array.isArray(data.acbAuditEvents) && data.acbAuditEvents.length > 0 && (
                        <section className={styles.tableCard}>
                            <div className={styles.tableHeaderRow}>
                                <h2 className={styles.tableHeaderTitle}>ACB Audit Trail (ROC, Phantom Dist, Transfers)</h2>
                                <span className={styles.mutedCell}>{data.acbAuditEvents.length} events</span>
                            </div>
                            <div className={styles.tableWrap}>
                                <table className={styles.table}>
                                    <thead>
                                        <tr>
                                            <th>Date</th>
                                            <th>Event</th>
                                            <th>Owner</th>
                                            <th className={styles.alignRight}>Amount</th>
                                            <th className={styles.alignRight}>Resulting ACB</th>
                                            <th>Note</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data.acbAuditEvents.map((evt, idx) => (
                                            <tr key={`${evt.activityId}-${evt.type}-${idx}`}>
                                                <td>{formatDate(evt.date)}</td>
                                                <td>
                                                    <span className={`${styles.badge} ${styles[evt.type] || ''}`}>
                                                        {evt.type.replace(/_/g, ' ')}
                                                    </span>
                                                </td>
                                                <td className={styles.mutedCell}>{evt.ownerName}</td>
                                                <td className={styles.numCell}>{format(evt.amountDisplay)}</td>
                                                <td className={styles.numCell}>{format(evt.resultingAcbDisplay)}</td>
                                                <td className={styles.mutedCell}>{evt.note || '—'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </section>
                    )}
                </TabPanelTransition>
            )}

            {activeTab === 'activities' && (
                <TabPanelTransition
                    panelKey="activities"
                    role="tabpanel"
                    id="symbol-panel-activities"
                    ariaLabelledBy="symbol-tab-activities"
                    className={styles.content}
                >
                    <section className={styles.tableCard}>
                        <div className={styles.filterBar}>
                            <div className={styles.filterGroup}>
                                <select
                                    aria-label="Filter by activity type"
                                    className={styles.select}
                                    value={filterType}
                                    onChange={(e) => setFilterType(e.target.value)}
                                >
                                    <option value="">All Types</option>
                                    {Array.from(new Set(data.activities.map((a: any) => a.type))).sort().map((type: any) => (
                                        <option key={type} value={type}>{type === 'STOCK_SPLIT' ? 'SPLIT' : type}</option>
                                    ))}
                                </select>

                                <select
                                    aria-label="Filter by account owner"
                                    className={styles.select}
                                    value={filterAccount}
                                    onChange={(e) => setFilterAccount(e.target.value)}
                                >
                                    <option value="">All Accounts</option>
                                    {Array.from(new Set(data.activities.map((a: any) => a.account?.name).filter(Boolean))).sort().map((name: any) => {
                                        const user = users.find(u => u.username === name);
                                        const displayName = user?.name || name;
                                        return <option key={name} value={name}>{displayName}</option>;
                                    })}
                                </select>

                                <select
                                    aria-label="Filter by account type"
                                    className={styles.select}
                                    value={filterAccountType}
                                    onChange={(e) => setFilterAccountType(e.target.value)}
                                >
                                    <option value="">All Account Types</option>
                                    {Array.from(new Set(data.activities.map((a: any) => a.account?.type).filter(Boolean))).sort().map((type: any) => (
                                        <option key={type} value={type}>{type}</option>
                                    ))}
                                </select>

                                <select
                                    aria-label="Filter by platform"
                                    className={styles.select}
                                    value={filterPlatform}
                                    onChange={(e) => setFilterPlatform(e.target.value)}
                                >
                                    <option value="">All Platforms</option>
                                    {Array.from(new Set(data.activities.map((a: any) => a.platform?.name).filter(Boolean))).sort().map((name: any) => (
                                        <option key={name} value={name}>{name}</option>
                                    ))}
                                </select>
                            </div>

                            <div className={styles.filterMeta}>
                                <span className={styles.filterCount}>
                                    Showing {filteredActivities.length} of {data.activities.length}
                                </span>
                                {hasActiveFilters && (
                                    <button type="button" className={styles.clearBtn} onClick={clearFilters}>
                                        Clear filters
                                    </button>
                                )}
                                {canEdit && (
                                    <button
                                        type="button"
                                        className={styles.addActivityBtn}
                                        onClick={handleAddActivity}
                                        disabled={isOfflineMode}
                                        title={isOfflineMode ? 'Unavailable while offline' : `Add activity for ${data.symbol}`}
                                    >
                                        <MdAdd size={18} aria-hidden="true" />
                                        <span>Add Activity</span>
                                    </button>
                                )}
                            </div>
                        </div>

                        <div className={styles.tableWrap}>
                            <table className={styles.table}>
                                <thead>
                                    <tr>
                                        <th>Date</th>
                                        <th>Type</th>
                                        <th className={styles.alignRight}>Quantity</th>
                                        <th className={styles.alignRight}>Price</th>
                                        <th className={styles.alignRight}>Fee</th>
                                        <th className={styles.alignRight}>Total</th>
                                        <th>Account</th>
                                        <th>Platform</th>
                                        {canEdit && <th className={styles.alignRight}>Actions</th>}
                                    </tr>
                                </thead>
                                <tbody>
                                    {filteredActivities.length === 0 ? (
                                        <tr>
                                            <td colSpan={canEdit ? 9 : 8} className={styles.emptyState}>
                                                {data.activities.length === 0
                                                    ? 'No activities recorded for this symbol yet.'
                                                    : 'No activities match the selected filters.'}
                                            </td>
                                        </tr>
                                    ) : (
                                        filteredActivities.map((activity: any) => {
                                            const isSplit =
                                                activity.type === 'STOCK_SPLIT' ||
                                                activity.type === 'SPLIT';
                                            const actCurrency = activity.currency || data.currency;
                                            const convertedPrice = convert(activity.price, actCurrency);
                                            const convertedFee = activity.fee ? convert(activity.fee, actCurrency) : 0;
                                            const totalRaw = computeActivityNetAmount(activity);
                                            const convertedTotal = convert(totalRaw, actCurrency);

                                            const user = users.find(u => u.username === activity.account?.name);
                                            const displayName = user?.name || activity.account?.name;
                                            const rowCanEdit = canEdit && !isOfflineMode;

                                            return (
                                                <tr
                                                    key={activity.id}
                                                    className={rowCanEdit ? styles.rowInteractive : undefined}
                                                    onClick={() => rowCanEdit && handleEditActivity(activity)}
                                                >
                                                    <td>{formatDate(activity.date)}</td>
                                                    <td>
                                                        <span className={`${styles.badge} ${styles[activity.type] || ''}`}>
                                                            {isSplit ? 'SPLIT' : activity.type}
                                                        </span>
                                                    </td>
                                                    <td className={styles.numCell}>
                                                        {isSplit ? `${formatQuantity(activity.quantity)}:1` : formatQuantity(activity.quantity)}
                                                    </td>
                                                    <td className={styles.numCell}>
                                                        {isSplit ? '—' : format(convertedPrice)}
                                                    </td>
                                                    <td className={`${styles.numCell} ${styles.mutedCell}`}>
                                                        {activity.fee ? format(convertedFee) : '—'}
                                                    </td>
                                                    <td className={`${styles.numCell} ${styles.strongCell}`}>
                                                        {isSplit ? '—' : format(convertedTotal)}
                                                    </td>
                                                    <td>
                                                        {activity.account ? (
                                                            <span className={styles.mutedCell}>
                                                                {displayName} · {activity.account.type}
                                                            </span>
                                                        ) : (
                                                            '—'
                                                        )}
                                                    </td>
                                                    <td>
                                                        <span className={styles.mutedCell}>
                                                            {activity.platform?.name || '—'}
                                                        </span>
                                                    </td>
                                                    {canEdit && (
                                                        <td
                                                            className={styles.alignRight}
                                                            onClick={(e) => e.stopPropagation()}
                                                        >
                                                            <button
                                                                type="button"
                                                                className={styles.rowEditBtn}
                                                                onClick={() => handleEditActivity(activity)}
                                                                disabled={isOfflineMode}
                                                                title="Edit activity"
                                                                aria-label={`Edit ${data.symbol} ${activity.type} activity on ${formatDate(activity.date)}`}
                                                            >
                                                                <MdEdit size={17} aria-hidden="true" />
                                                            </button>
                                                        </td>
                                                    )}
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </section>
                </TabPanelTransition>
            )}

            <ActivityFormModal
                isOpen={showActivityModal}
                initialData={editingActivity}
                preset={activityPreset}
                onClose={() => {
                    setShowActivityModal(false);
                    setEditingActivity(null);
                    setActivityPreset(null);
                }}
                onSuccess={(isEdit) => {
                    const wasExit = !isEdit && activityPreset?.mode === 'exit-position';
                    setShowActivityModal(false);
                    setEditingActivity(null);
                    setActivityPreset(null);
                    setActionSuccess(
                        isEdit
                            ? 'Activity updated successfully.'
                            : wasExit
                                ? 'Sell activity recorded successfully.'
                                : 'Activity added successfully.'
                    );
                    emitLiveSyncEvent('ACTIVITIES_CHANGED', {
                        reason: isEdit
                            ? 'symbol-activity-updated'
                            : wasExit
                                ? 'symbol-position-exited'
                                : 'symbol-activity-created',
                    });
                }}
            />
        </FadeInContent>
    );
}

export default function AnalysisPage() {
    return (
        <Suspense fallback={<SymbolSkeleton />}>
            <AnalysisContent />
        </Suspense>
    );
}
