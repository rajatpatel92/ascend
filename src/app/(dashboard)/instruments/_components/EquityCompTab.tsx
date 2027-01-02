'use client';

import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type FormEvent,
    type KeyboardEvent,
} from 'react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { MdAdd, MdClose, MdDeleteOutline, MdEdit } from 'react-icons/md';
import { useCurrency } from '@/context/CurrencyContext';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import {
    evaluateSingleStockConcentration,
    type SingleStockConcentrationReport,
} from '@/lib/look-through-rebalancer';
import type { RebalanceProfile, RebalanceProfileStore } from '@/lib/rebalance-extensions';
import type { UnderlyingHoldingEntry } from '@/lib/issuers/types';
import styles from '../page.module.css';

type GrantType = 'RSU' | 'ESPP' | 'ISO' | 'NSO';
type GrantFilter = 'ALL' | 'RSU' | 'ESPP' | 'OPTIONS';
type VestFrequency = 'MONTHLY' | 'QUARTERLY' | 'SEMI_ANNUAL' | 'ANNUAL' | 'ONCE';

interface VestTranche {
    id: string;
    vestDate: string;
    shares: number;
    status: 'UNVESTED' | 'VESTED' | 'POSTED' | 'FORFEITED';
    postedActivityHash?: string | null;
    postedAt?: string | null;
    vestFmv?: number | null;
    withheldShares?: number | null;
    netShares?: number | null;
    purchasePrice?: number | null;
    taxWithheld?: number | null;
}

interface GrantSummary {
    grantId: string;
    symbol: string;
    grantType: GrantType;
    spotPrice: number;
    effectiveWithholdingPct: number;
    totalShares: number;
    vestedShares: number;
    postedShares: number;
    unvestedShares: number;
    forfeitedShares: number;
    vestProgressPct: number;
    vestedValue: number;
    unvestedGrossValue: number;
    unvestedNetValue: number;
    unvestedTaxWithheldValue: number;
    nextTranche: VestTranche | null;
    esppEstimate: {
        lookbackBase: number;
        purchasePrice: number;
        discountPerShare: number;
        discountPct: number;
    } | null;
    optionSpread: {
        strikePrice: number;
        fmv: number;
        spreadPerShare: number;
        totalIntrinsicValue: number;
        inTheMoney: boolean;
    } | null;
}

interface EquityGrantApiItem {
    id: string;
    ownerId: string;
    accountId: string | null;
    symbol: string;
    grantType: GrantType;
    grantName: string;
    grantDate: string;
    totalShares: number;
    vestedShares: number;
    strikePrice: number | null;
    esppDiscountPct: number | null;
    offeringStartPrice: number | null;
    withholdingTaxPct: number;
    vestSchedule: VestTranche[];
    currency: string;
    notes: string | null;
    createdAt: string;
    updatedAt: string;
    owner: { id: string; name: string; taxJurisdiction: string };
    account: { id: string; name: string; type: string; currency: string } | null;
    summary: GrantSummary;
    vestedValueDisplay: number;
    unvestedGrossValueDisplay: number;
    unvestedNetValueDisplay: number;
}

interface WaterfallQuarterItem {
    grantId: string;
    grantName: string;
    symbol: string;
    grantType: string;
    trancheId: string;
    vestDate: string;
    shares: number;
    netValue: number;
    taxWithheld: number;
    esppGain: number;
}

interface WaterfallQuarter {
    quarterKey: string;
    label: string;
    startDate: string;
    endDate: string;
    rsuGrossValue: number;
    rsuNetValue: number;
    rsuTaxWithheld: number;
    esppGainValue: number;
    esppPurchaseValue: number;
    optionSpreadNetValue: number;
    optionTaxWithheld: number;
    totalGrossValue: number;
    totalNetValue: number;
    trancheCount: number;
    items: WaterfallQuarterItem[];
}

interface EquityCompResponse {
    currency: string;
    grants: EquityGrantApiItem[];
    waterfall: WaterfallQuarter[];
    totals: {
        vestedValueDisplay: number;
        unvestedGrossValueDisplay: number;
        unvestedNetValueDisplay: number;
        next12MonthsNetValueDisplay: number;
        next12MonthsTrancheCount: number;
        grantCount: number;
    };
    unvestedBySymbol: Array<{
        symbol: string;
        grantCount: number;
        unvestedShares: number;
        valueInTargetCurrency: number;
    }>;
    priceBySymbol: Record<string, number>;
    fxRatesToTarget: Record<string, number>;
}

interface OwnerOption {
    id: string;
    name: string;
    taxJurisdiction: string;
}

interface AccountOption {
    id: string;
    name: string;
    type: string;
    currency: string;
    ownerships?: Array<{ ownerId: string }>;
}

interface RebalancerLiteItem {
    symbol: string;
    name?: string | null;
    investmentType?: string | null;
    currentValue: number;
    assetCurrency?: string;
    sector?: string | null;
    country?: string | null;
    topHoldings?: unknown;
}

interface UnvestedConstituent {
    symbol: string;
    name: string;
    type: 'EQUITY';
    value: number;
    currency: string;
}

interface PostVestPlanActivity {
    type: 'BUY' | 'SELL';
    date: string;
    quantity: number;
    price: number;
    fee: number;
    currency: string;
    importHash: string;
    notes: string;
}

interface PostVestResponse {
    dryRun: boolean;
    alreadyPosted: boolean;
    plan: {
        grantId: string;
        trancheId: string;
        symbol: string;
        grantType: GrantType;
        vestDate: string;
        importHash: string;
        grossShares: number;
        withheldShares: number;
        netShares: number;
        vestFmv: number;
        purchasePrice: number | null;
        taxWithheldValue: number;
        netValue: number;
        activities: PostVestPlanActivity[];
    };
    createdActivities: Array<{ id: string }>;
}

interface GrantFormState {
    ownerId: string;
    accountId: string;
    symbol: string;
    grantType: GrantType;
    grantName: string;
    grantDate: string;
    currency: string;
    totalShares: string;
    vestedShares: string;
    withholdingTaxPct: string;
    strikePrice: string;
    esppDiscountPct: string;
    offeringStartPrice: string;
    frequency: VestFrequency;
    cliffMonths: string;
    cliffPct: string;
    totalMonths: string;
    notes: string;
}

const DIALOG_CLOSEDBY_ATTR = { closedby: 'any' } as Record<string, string>;

function formatNativeCurrency(amount: number, currencyCode: string, maximumFractionDigits = 0): string {
    const safeCode = /^[A-Z]{3}$/.test(currencyCode) ? currencyCode : 'USD';
    try {
        return new Intl.NumberFormat(undefined, {
            style: 'currency',
            currency: safeCode,
            maximumFractionDigits,
            minimumFractionDigits: maximumFractionDigits === 0 ? 0 : 2,
        }).format(Number.isFinite(amount) ? amount : 0);
    } catch {
        return `${safeCode} ${(Number.isFinite(amount) ? amount : 0).toFixed(maximumFractionDigits)}`;
    }
}

function attachDialogLightDismiss(dialog: HTMLDialogElement | null): (() => void) | undefined {
    if (!dialog || typeof HTMLDialogElement === 'undefined') return undefined;
    if ('closedBy' in HTMLDialogElement.prototype) return undefined;

    const isOutside = (e: PointerEvent) => {
        const rect = dialog.getBoundingClientRect();
        return e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom;
    };

    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
            dialog.close();
        }
        pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
    };
}

function getDefaultFormState(ownerId: string, defaultCurrency: string): GrantFormState {
    const today = new Date().toISOString().slice(0, 10);
    return {
        ownerId,
        accountId: '',
        symbol: '',
        grantType: 'RSU',
        grantName: '',
        grantDate: today,
        currency: defaultCurrency || 'USD',
        totalShares: '100',
        vestedShares: '0',
        withholdingTaxPct: '42',
        strikePrice: '',
        esppDiscountPct: '15',
        offeringStartPrice: '',
        frequency: 'QUARTERLY',
        cliffMonths: '12',
        cliffPct: '25',
        totalMonths: '48',
        notes: '',
    };
}

export default function EquityCompTab() {
    const { data: session } = useSession();
    const { currency, format } = useCurrency();
    const role = String((session?.user as { role?: string } | undefined)?.role || 'VIEWER').toUpperCase();
    const canWrite = role === 'ADMIN' || role === 'EDITOR';

    const [owners, setOwners] = useState<OwnerOption[]>([]);
    const [accounts, setAccounts] = useState<AccountOption[]>([]);
    const [selectedOwnerId, setSelectedOwnerId] = useState<string>('');
    const [grantFilter, setGrantFilter] = useState<GrantFilter>('ALL');

    const [data, setData] = useState<EquityCompResponse | null>(null);
    const [basePrices, setBasePrices] = useState<Record<string, number>>({});
    const [isLoading, setIsLoading] = useState(true);
    const [errorBanner, setErrorBanner] = useState<string | null>(null);
    const [statusBanner, setStatusBanner] = useState<{ tone: 'info' | 'success' | 'error'; text: string } | null>(null);
    const [refreshTick, setRefreshTick] = useState(0);

    // Concentration Guard cross-check from /api/rebalancer
    const [liquidItems, setLiquidItems] = useState<RebalancerLiteItem[]>([]);
    const [unvestedConstituents, setUnvestedConstituents] = useState<UnvestedConstituent[]>([]);
    const [activeProfile, setActiveProfile] = useState<RebalanceProfile | null>(null);
    const [includeUnvestedCap, setIncludeUnvestedCap] = useState(true);
    const [savedIncludeUnvestedCap, setSavedIncludeUnvestedCap] = useState<boolean | null>(null);
    const [isSyncingProfile, setIsSyncingProfile] = useState(false);
    const [concentrationNotice, setConcentrationNotice] = useState<string | null>(null);

    // What-If Simulator sliders
    const [simSymbol, setSimSymbol] = useState<string>('');
    const [simPrice, setSimPrice] = useState<number | null>(null);
    const [simTaxPct, setSimTaxPct] = useState<number>(42);
    const [debouncedSimPrice, setDebouncedSimPrice] = useState<number | null>(null);
    const [debouncedSimTaxPct, setDebouncedSimTaxPct] = useState<number>(42);
    const [hasCustomTax, setHasCustomTax] = useState(false);
    const [selectedQuarterIdx, setSelectedQuarterIdx] = useState(0);

    // Add / Edit Grant dialog
    const grantDialogRef = useRef<HTMLDialogElement>(null);
    const [editingGrant, setEditingGrant] = useState<EquityGrantApiItem | null>(null);
    const [formState, setFormState] = useState<GrantFormState>(() => getDefaultFormState('', 'USD'));
    const [isSubmittingGrant, setIsSubmittingGrant] = useState(false);
    const [grantFormError, setGrantFormError] = useState<string | null>(null);

    // Delete Grant dialog
    const deleteDialogRef = useRef<HTMLDialogElement>(null);
    const [deletingGrant, setDeletingGrant] = useState<EquityGrantApiItem | null>(null);
    const [isDeleting, setIsDeleting] = useState(false);

    // Post Vest dialog
    const postVestDialogRef = useRef<HTMLDialogElement>(null);
    const [postVestGrant, setPostVestGrant] = useState<EquityGrantApiItem | null>(null);
    const [postTrancheId, setPostTrancheId] = useState<string>('');
    const [postVestFmv, setPostVestFmv] = useState<string>('');
    const [postWithholdingPct, setPostWithholdingPct] = useState<string>('42');
    const [postSellToCover, setPostSellToCover] = useState(true);
    const [postAccountId, setPostAccountId] = useState<string>('');
    const [postPreview, setPostPreview] = useState<PostVestResponse | null>(null);
    const [isLoadingPreview, setIsLoadingPreview] = useState(false);
    const [isPostingVest, setIsPostingVest] = useState(false);
    const [postVestError, setPostVestError] = useState<string | null>(null);

    useEffect(() => {
        const cleanups = [
            attachDialogLightDismiss(grantDialogRef.current),
            attachDialogLightDismiss(deleteDialogRef.current),
            attachDialogLightDismiss(postVestDialogRef.current),
        ];
        return () => {
            cleanups.forEach((fn) => fn?.());
        };
    }, []);

    // Debounce slider network queries
    useEffect(() => {
        const timer = window.setTimeout(() => {
            setDebouncedSimPrice(simPrice);
            setDebouncedSimTaxPct(simTaxPct);
        }, 180);
        return () => window.clearTimeout(timer);
    }, [simPrice, simTaxPct]);

    // Load owners & accounts once
    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            try {
                const [ownersRes, accountsRes] = await Promise.all([
                    fetch('/api/owners', { signal: controller.signal, cache: 'no-store' }),
                    fetch('/api/accounts', { signal: controller.signal, cache: 'no-store' }),
                ]);
                if (controller.signal.aborted) return;
                if (ownersRes.ok) {
                    const list = (await ownersRes.json()) as OwnerOption[];
                    if (Array.isArray(list)) {
                        setOwners(list);
                    }
                }
                if (accountsRes.ok) {
                    const list = (await accountsRes.json()) as AccountOption[];
                    if (Array.isArray(list)) {
                        setAccounts(list);
                    }
                }
            } catch {
                // Fail soft — dropdowns simply show available items
            }
        };
        void run();
        return () => controller.abort();
    }, []);

    const hasHydratedCapToggleRef = useRef(false);
    const hasLoadedGrantsRef = useRef(false);

    // Load rebalancer snapshot + active profile for Concentration Guard cross-check
    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            try {
                const params = new URLSearchParams({
                    currency,
                    includeUnvestedEquity: 'true',
                });
                if (selectedOwnerId) params.set('ownerId', selectedOwnerId);

                const [rebRes, profRes] = await Promise.all([
                    fetch(`/api/rebalancer?${params.toString()}`, { signal: controller.signal, cache: 'no-store' }),
                    fetch(
                        selectedOwnerId
                            ? `/api/rebalancer/profiles?ownerId=${encodeURIComponent(selectedOwnerId)}`
                            : '/api/rebalancer/profiles',
                        { signal: controller.signal, cache: 'no-store' }
                    ),
                ]);
                if (controller.signal.aborted) return;
                if (rebRes.ok) {
                    const json = await rebRes.json();
                    setLiquidItems(Array.isArray(json?.data) ? (json.data as RebalancerLiteItem[]) : []);
                    setUnvestedConstituents(
                        Array.isArray(json?.unvestedEmployerEquity?.constituents)
                            ? (json.unvestedEmployerEquity.constituents as UnvestedConstituent[])
                            : []
                    );
                    setConcentrationNotice(null);
                } else if (rebRes.status === 403) {
                    setLiquidItems([]);
                    setUnvestedConstituents([]);
                    setConcentrationNotice(
                        selectedOwnerId
                            ? 'Concentration Guard exposure is unavailable for the selected owner.'
                            : 'Select a specific accessible household owner above to load Concentration Guard exposure.'
                    );
                } else {
                    setLiquidItems([]);
                    setUnvestedConstituents([]);
                    setConcentrationNotice('Concentration Guard exposure could not be loaded from /api/rebalancer.');
                }
                if (profRes.ok) {
                    const store = (await profRes.json()) as RebalanceProfileStore;
                    const active =
                        store.profiles?.find((p) => p.id === store.activeProfileId) || store.profiles?.[0] || null;
                    setActiveProfile(active);
                    const persisted = Boolean(active?.includeUnvestedEquity);
                    setSavedIncludeUnvestedCap(persisted);
                    if (!hasHydratedCapToggleRef.current) {
                        hasHydratedCapToggleRef.current = true;
                        setIncludeUnvestedCap(persisted);
                    }
                }
            } catch {
                if (!controller.signal.aborted) {
                    setConcentrationNotice('Concentration Guard exposure is temporarily unavailable.');
                }
            }
        };
        void run();
        return () => controller.abort();
    }, [currency, selectedOwnerId, refreshTick]);

    // Fetch equity grants & waterfall
    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            if (!hasLoadedGrantsRef.current) {
                setIsLoading(true);
            }
            setErrorBanner(null);
            try {
                const params = new URLSearchParams({ currency });
                if (selectedOwnerId) params.set('ownerId', selectedOwnerId);
                if (hasCustomTax) params.set('withholdingTaxPct', String(debouncedSimTaxPct));
                if (debouncedSimPrice !== null && debouncedSimPrice > 0 && simSymbol) {
                    params.set('overridePrice', String(debouncedSimPrice));
                    params.set('overrideSymbol', simSymbol);
                }
                const res = await fetch(`/api/instruments/equity-comp?${params.toString()}`, {
                    signal: controller.signal,
                    cache: 'no-store',
                });
                if (controller.signal.aborted) return;
                if (!res.ok) {
                    const errJson = await res.json().catch(() => ({}));
                    throw new Error(errJson.error || `Failed to load equity grants (HTTP ${res.status})`);
                }
                const payload = (await res.json()) as EquityCompResponse;
                if (controller.signal.aborted) return;
                hasLoadedGrantsRef.current = true;
                setData(payload);
                setBasePrices(payload.priceBySymbol || {});

                if (!simSymbol && payload.unvestedBySymbol.length > 0) {
                    setSimSymbol(payload.unvestedBySymbol[0].symbol);
                } else if (!simSymbol && payload.grants.length > 0) {
                    setSimSymbol(payload.grants[0].symbol);
                }
            } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                setErrorBanner(err instanceof Error ? err.message : 'Unable to load equity compensation data.');
            } finally {
                if (!controller.signal.aborted) {
                    setIsLoading(false);
                }
            }
        };
        void run();
        return () => controller.abort();
    }, [currency, selectedOwnerId, hasCustomTax, debouncedSimTaxPct, debouncedSimPrice, simSymbol, refreshTick]);

    const availableSymbols = useMemo(() => {
        const set = new Set<string>();
        (data?.grants || []).forEach((g) => set.add(g.symbol));
        return Array.from(set).sort();
    }, [data]);

    const activeSimSymbol = simSymbol && availableSymbols.includes(simSymbol)
        ? simSymbol
        : data?.unvestedBySymbol[0]?.symbol || availableSymbols[0] || '';

    const activeSpotPrice = activeSimSymbol ? basePrices[activeSimSymbol] || data?.priceBySymbol[activeSimSymbol] || 0 : 0;
    const simDisplayPrice = simPrice !== null ? simPrice : activeSpotPrice;

    const simSymbolCurrency = useMemo(() => {
        const grant = data?.grants.find((g) => g.symbol === activeSimSymbol);
        return grant?.currency || 'USD';
    }, [data, activeSimSymbol]);

    const priceSliderBounds = useMemo(() => {
        const anchor = activeSpotPrice > 0 ? activeSpotPrice : 100;
        const min = Math.max(1, Math.floor((anchor * 0.65) / 5) * 5);
        const max = Math.max(min + 20, Math.ceil((anchor * 1.5) / 5) * 5);
        const step = anchor >= 100 ? 5 : anchor >= 20 ? 1 : 0.5;
        return { min, max, step, anchor };
    }, [activeSpotPrice]);

    // Next tranche preview mirroring src/lib/equity-comp.ts (pure client math, zero node:crypto import)
    const nextSimTranche = useMemo(() => {
        const EPSILON = 1e-9;
        const candidates = (data?.grants || [])
            .filter((g) => (!activeSimSymbol || g.symbol === activeSimSymbol) && g.summary.nextTranche)
            .sort((a, b) =>
                (a.summary.nextTranche?.vestDate || '9999').localeCompare(b.summary.nextTranche?.vestDate || '9999')
            );
        if (candidates.length === 0) return null;
        const g = candidates[0];
        const t = g.summary.nextTranche!;
        const fmv = simDisplayPrice > 0 ? simDisplayPrice : g.summary.spotPrice;
        const safeShares = Number.isFinite(t.shares) && t.shares > 0 ? t.shares : 0;
        const safeFmv = Number.isFinite(fmv) && fmv > 0 ? fmv : 0;
        const taxRate = Math.max(0, Math.min(100, hasCustomTax ? simTaxPct : g.withholdingTaxPct));

        if (g.grantType === 'ESPP') {
            const hasStart = typeof g.offeringStartPrice === 'number' && Number.isFinite(g.offeringStartPrice) && g.offeringStartPrice > 0;
            const lookbackBase = hasStart ? Math.min(g.offeringStartPrice!, safeFmv) : safeFmv;
            const discountPct = Math.max(0, Math.min(100, g.esppDiscountPct ?? 0));
            const purchasePrice = lookbackBase * (1 - discountPct / 100);
            const discountGainValue = Math.max(0, safeFmv - purchasePrice) * safeShares;
            const grossValue = safeShares * safeFmv;
            return {
                grant: g,
                tranche: t,
                fmv: safeFmv,
                taxRate: 0,
                leftLabel: `Est. Purchase (${safeShares} sh)`,
                leftValue: purchasePrice * safeShares,
                rightLabel: `Lookback Gain (${discountPct}%)`,
                rightValue: discountGainValue,
                rightPrefix: '+',
                rightTone: 'success' as const,
                bottomLabel: `Market Value (${safeShares} sh)`,
                bottomValue: grossValue,
            };
        }

        if (g.grantType === 'ISO' || g.grantType === 'NSO') {
            const strike = typeof g.strikePrice === 'number' && Number.isFinite(g.strikePrice) && g.strikePrice >= 0 ? g.strikePrice : 0;
            const spreadPerShare = Math.max(0, safeFmv - strike);
            const intrinsicValue = spreadPerShare * safeShares;
            const taxWithheldValue = g.grantType === 'NSO' ? intrinsicValue * (taxRate / 100) : 0;
            const netValue = Math.max(0, intrinsicValue - taxWithheldValue);
            return {
                grant: g,
                tranche: t,
                fmv: safeFmv,
                taxRate: g.grantType === 'NSO' ? taxRate : 0,
                leftLabel: `Intrinsic Spread (${safeShares} sh)`,
                leftValue: intrinsicValue,
                rightLabel: g.grantType === 'NSO' ? `Est. Tax (${taxRate}%)` : 'Withholding (ISO)',
                rightValue: taxWithheldValue,
                rightPrefix: taxWithheldValue > 0 ? '-' : '',
                rightTone: 'warning' as const,
                bottomLabel: g.grantType === 'NSO' ? 'Net Spread Value' : 'Pre-AMT Spread Value',
                bottomValue: netValue,
            };
        }

        // RSU Sell-to-Cover matching computeSellToCover: min(grossShares, ceil(grossShares * r - 1e-9))
        const withheldShares =
            taxRate <= 0 || safeShares <= 0
                ? 0
                : Math.min(safeShares, Math.ceil(safeShares * (taxRate / 100) - EPSILON));
        const netShares = Math.max(0, Math.round((safeShares - withheldShares) * 1e6) / 1e6);
        return {
            grant: g,
            tranche: t,
            fmv: safeFmv,
            taxRate,
            leftLabel: `Gross (${safeShares} sh)`,
            leftValue: safeShares * safeFmv,
            rightLabel: `Withheld (${withheldShares} sh)`,
            rightValue: withheldShares * safeFmv,
            rightPrefix: '-',
            rightTone: 'warning' as const,
            bottomLabel: `Net Deposited (${netShares} sh)`,
            bottomValue: netShares * safeFmv,
        };
    }, [data, activeSimSymbol, simDisplayPrice, hasCustomTax, simTaxPct]);

    // Concentration Guard calculation using live rebalancer engine
    const concentrationCapPct =
        activeProfile && typeof activeProfile.maxSingleStockPercent === 'number' && Number.isFinite(activeProfile.maxSingleStockPercent)
            ? activeProfile.maxSingleStockPercent
            : 7.5;

    const scaledUnvestedConstituents = useMemo(() => {
        return unvestedConstituents.map((c) => {
            if (
                simPrice !== null &&
                activeSpotPrice > 0 &&
                c.symbol.toUpperCase() === activeSimSymbol.toUpperCase()
            ) {
                return { ...c, value: c.value * (simPrice / activeSpotPrice) };
            }
            return c;
        });
    }, [unvestedConstituents, simPrice, activeSpotPrice, activeSimSymbol]);

    const concentrationReport: SingleStockConcentrationReport | null = useMemo(() => {
        if (liquidItems.length === 0 && scaledUnvestedConstituents.length === 0) return null;
        return evaluateSingleStockConcentration(
            liquidItems.map((r) => ({
                symbol: r.symbol,
                name: r.name || r.symbol,
                type: r.investmentType || 'ETF',
                value: r.currentValue,
                currency: r.assetCurrency,
                sector: r.sector,
                country: r.country,
                topHoldings: Array.isArray(r.topHoldings) ? (r.topHoldings as UnderlyingHoldingEntry[]) : null,
            })),
            concentrationCapPct,
            {
                includeUnvestedEquity: includeUnvestedCap,
                unvestedConstituents: scaledUnvestedConstituents,
            }
        );
    }, [liquidItems, concentrationCapPct, includeUnvestedCap, scaledUnvestedConstituents]);

    const employerExposure = useMemo(() => {
        if (!concentrationReport || concentrationReport.totalPortfolioValue <= 0) return null;
        const targetSym = (activeSimSymbol || '').toUpperCase();
        const breachMatch = targetSym
            ? concentrationReport.breaches.find((b) => (b.ticker || '').toUpperCase() === targetSym)
            : concentrationReport.breaches[0];
        const stockMatch =
            (targetSym &&
                concentrationReport.topStocks.find((s) => (s.ticker || '').toUpperCase() === targetSym)) ||
            concentrationReport.topStocks[0];

        if (!breachMatch && !stockMatch) return null;
        const totalPort = concentrationReport.totalPortfolioValue;
        const unvestedMatch = includeUnvestedCap
            ? scaledUnvestedConstituents.find(
                  (u) => u.symbol.toUpperCase() === ((breachMatch?.ticker || stockMatch?.ticker || targetSym) || '').toUpperCase()
              )
            : undefined;
        const unvestedVal = breachMatch?.unvestedValue ?? unvestedMatch?.value ?? 0;
        const rawDirectVal = breachMatch?.directValue ?? Math.max(0, (stockMatch?.directValue ?? 0) - (breachMatch ? 0 : unvestedVal));
        const etfVal = breachMatch?.lookThroughValue ?? stockMatch?.lookThroughValue ?? 0;
        const totalPct = breachMatch?.totalPct ?? stockMatch?.percentage ?? 0;
        const symbol = breachMatch?.ticker || stockMatch?.ticker || stockMatch?.name || targetSym || '—';

        return {
            symbol,
            totalPct,
            limitPct: concentrationReport.limitPct,
            breached: totalPct > concentrationReport.limitPct + 0.001,
            directPct: (rawDirectVal / totalPort) * 100,
            etfPct: (etfVal / totalPort) * 100,
            unvestedPct: (unvestedVal / totalPort) * 100,
        };
    }, [concentrationReport, activeSimSymbol, includeUnvestedCap, scaledUnvestedConstituents]);

    const handleSyncToggleToProfile = async () => {
        if (!activeProfile || !canWrite) return;
        setIsSyncingProfile(true);
        try {
            const res = await fetch('/api/rebalancer/profiles', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    profile: {
                        ...activeProfile,
                        includeUnvestedEquity: includeUnvestedCap,
                        updatedAt: new Date().toISOString(),
                    },
                }),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                throw new Error(body.error || `Failed to update profile (HTTP ${res.status})`);
            }
            const store = (await res.json()) as RebalanceProfileStore;
            const nextActive = store.profiles.find((p) => p.id === store.activeProfileId) || store.profiles[0] || null;
            setActiveProfile(nextActive);
            setSavedIncludeUnvestedCap(includeUnvestedCap);
            setStatusBanner({
                tone: 'success',
                text: `Synced "Include Unvested Employer Equity" (${includeUnvestedCap ? 'ON' : 'OFF'}) to active Rebalancer profile "${nextActive?.name || activeProfile.name}".`,
            });
        } catch (err) {
            setStatusBanner({
                tone: 'error',
                text: err instanceof Error ? err.message : 'Unable to sync toggle to Rebalancer profile.',
            });
        } finally {
            setIsSyncingProfile(false);
        }
    };

    const filteredGrants = useMemo(() => {
        const list = data?.grants || [];
        return list.filter((g) => {
            if (grantFilter === 'ALL') return true;
            if (grantFilter === 'OPTIONS') return g.grantType === 'ISO' || g.grantType === 'NSO';
            return g.grantType === grantFilter;
        });
    }, [data, grantFilter]);

    const waterfallRows = useMemo(() => data?.waterfall || [], [data]);
    const clampedQuarterIdx = waterfallRows.length > 0 ? Math.min(selectedQuarterIdx, waterfallRows.length - 1) : 0;
    const activeQuarter = waterfallRows[clampedQuarterIdx] || null;

    const maxWaterfallVal = useMemo(() => {
        const vals = waterfallRows.map(
            (q) =>
                q.rsuNetValue +
                q.optionSpreadNetValue +
                q.rsuTaxWithheld +
                q.optionTaxWithheld +
                q.esppGainValue
        );
        return Math.max(1000, ...vals) * 1.14;
    }, [waterfallRows]);

    const handleResetSim = () => {
        setSimPrice(null);
        setDebouncedSimPrice(null);
        setSimTaxPct(42);
        setDebouncedSimTaxPct(42);
        setHasCustomTax(false);
    };

    const openAddGrantModal = () => {
        setEditingGrant(null);
        setGrantFormError(null);
        const defaultOwner = selectedOwnerId || owners[0]?.id || '';
        setFormState(getDefaultFormState(defaultOwner, currency || 'USD'));
        grantDialogRef.current?.showModal();
    };

    const openEditGrantModal = (grant: EquityGrantApiItem) => {
        setEditingGrant(grant);
        setGrantFormError(null);
        setFormState({
            ownerId: grant.ownerId,
            accountId: grant.accountId || '',
            symbol: grant.symbol,
            grantType: grant.grantType,
            grantName: grant.grantName,
            grantDate: grant.grantDate,
            currency: grant.currency,
            totalShares: String(grant.totalShares),
            vestedShares: String(grant.vestedShares),
            withholdingTaxPct: String(grant.withholdingTaxPct),
            strikePrice: grant.strikePrice !== null ? String(grant.strikePrice) : '',
            esppDiscountPct: grant.esppDiscountPct !== null ? String(grant.esppDiscountPct) : '15',
            offeringStartPrice: grant.offeringStartPrice !== null ? String(grant.offeringStartPrice) : '',
            frequency: grant.grantType === 'ESPP' ? 'ONCE' : 'QUARTERLY',
            cliffMonths: '12',
            cliffPct: '25',
            totalMonths: '48',
            notes: grant.notes || '',
        });
        grantDialogRef.current?.showModal();
    };

    const handleSubmitGrant = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setIsSubmittingGrant(true);
        setGrantFormError(null);

        try {
            const payload: Record<string, unknown> = {
                ownerId: formState.ownerId,
                accountId: formState.accountId || null,
                symbol: formState.symbol.trim().toUpperCase(),
                grantType: formState.grantType,
                grantName: formState.grantName.trim(),
                grantDate: formState.grantDate,
                currency: formState.currency.trim().toUpperCase(),
                totalShares: Number(formState.totalShares),
                vestedShares: Number(formState.vestedShares) || 0,
                withholdingTaxPct: Number(formState.withholdingTaxPct) || 0,
                notes: formState.notes.trim() || null,
            };

            if (formState.grantType === 'ISO' || formState.grantType === 'NSO') {
                payload.strikePrice = formState.strikePrice.trim() !== '' ? Number(formState.strikePrice) : null;
            } else {
                payload.strikePrice = null;
            }

            if (formState.grantType === 'ESPP') {
                payload.esppDiscountPct = formState.esppDiscountPct.trim() !== '' ? Number(formState.esppDiscountPct) : 15;
                payload.offeringStartPrice =
                    formState.offeringStartPrice.trim() !== '' ? Number(formState.offeringStartPrice) : null;
            } else {
                payload.esppDiscountPct = null;
                payload.offeringStartPrice = null;
            }

            if (!editingGrant) {
                payload.scheduleConfig = {
                    frequency: formState.grantType === 'ESPP' ? 'ONCE' : formState.frequency,
                    cliffMonths: Number(formState.cliffMonths) || 0,
                    cliffPct: Number(formState.cliffPct) || 0,
                    totalMonths: Number(formState.totalMonths) || (formState.grantType === 'ESPP' ? 6 : 48),
                };
            }

            const url = editingGrant
                ? `/api/instruments/equity-comp/${encodeURIComponent(editingGrant.id)}`
                : '/api/instruments/equity-comp';
            const method = editingGrant ? 'PATCH' : 'POST';

            const res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(body.error || `Failed to save grant (HTTP ${res.status})`);
            }

            grantDialogRef.current?.close();
            setStatusBanner({
                tone: 'success',
                text: editingGrant
                    ? `Updated ${payload.symbol} grant "${payload.grantName}".`
                    : `Added ${payload.symbol} ${payload.grantType} grant "${payload.grantName}".`,
            });
            setRefreshTick((t) => t + 1);
        } catch (err) {
            setGrantFormError(err instanceof Error ? err.message : 'Unable to save grant.');
        } finally {
            setIsSubmittingGrant(false);
        }
    };

    const openDeleteDialog = (grant: EquityGrantApiItem) => {
        setDeletingGrant(grant);
        deleteDialogRef.current?.showModal();
    };

    const handleConfirmDelete = async () => {
        if (!deletingGrant) return;
        setIsDeleting(true);
        try {
            const res = await fetch(`/api/instruments/equity-comp/${encodeURIComponent(deletingGrant.id)}`, {
                method: 'DELETE',
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(body.error || `Failed to delete grant (HTTP ${res.status})`);
            }
            deleteDialogRef.current?.close();
            setStatusBanner({
                tone: 'success',
                text: `Deleted ${deletingGrant.symbol} grant "${deletingGrant.grantName}".`,
            });
            setDeletingGrant(null);
            setRefreshTick((t) => t + 1);
        } catch (err) {
            setStatusBanner({
                tone: 'error',
                text: err instanceof Error ? err.message : 'Unable to delete grant.',
            });
            deleteDialogRef.current?.close();
        } finally {
            setIsDeleting(false);
        }
    };

    const openPostVestModal = (grant: EquityGrantApiItem) => {
        const unposted = grant.vestSchedule.find((t) => t.status !== 'POSTED' && t.status !== 'FORFEITED');
        const initialTranche = grant.summary.nextTranche || unposted || grant.vestSchedule[0];
        setPostVestGrant(grant);
        setPostTrancheId(initialTranche?.id || '');
        const spot =
            simPrice !== null && grant.symbol === activeSimSymbol
                ? simPrice
                : grant.summary.spotPrice || grant.offeringStartPrice || grant.strikePrice || 0;
        setPostVestFmv(spot > 0 ? spot.toFixed(2) : '');
        setPostWithholdingPct(String(hasCustomTax ? simTaxPct : grant.withholdingTaxPct));
        setPostSellToCover(grant.grantType === 'RSU' || grant.grantType === 'NSO');
        setPostAccountId(grant.accountId || '');
        setPostPreview(null);
        setPostVestError(null);
        postVestDialogRef.current?.showModal();
    };

    const fetchPostVestPreview = useCallback(
        async (signal?: AbortSignal) => {
            if (!postVestGrant || !postTrancheId) return;
            const parsedFmv = Number(postVestFmv);
            if (!Number.isFinite(parsedFmv) || parsedFmv <= 0) {
                setPostPreview(null);
                return;
            }
            setIsLoadingPreview(true);
            setPostVestError(null);
            try {
                const res = await fetch(
                    `/api/instruments/equity-comp/${encodeURIComponent(postVestGrant.id)}/post-vest`,
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        signal,
                        body: JSON.stringify({
                            trancheId: postTrancheId,
                            vestFmv: parsedFmv,
                            withholdingTaxPct: Number(postWithholdingPct) || 0,
                            sellToCover: postSellToCover,
                            accountId: postAccountId || null,
                            dryRun: true,
                        }),
                    }
                );
                if (signal?.aborted) return;
                const body = await res.json().catch(() => ({}));
                if (!res.ok) {
                    throw new Error(body.error || `Preview failed (HTTP ${res.status})`);
                }
                setPostPreview(body as PostVestResponse);
            } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                setPostVestError(err instanceof Error ? err.message : 'Unable to preview ledger entries.');
            } finally {
                if (!signal?.aborted) setIsLoadingPreview(false);
            }
        },
        [postVestGrant, postTrancheId, postVestFmv, postWithholdingPct, postSellToCover, postAccountId]
    );

    useEffect(() => {
        if (!postVestGrant || !postTrancheId) return;
        const controller = new AbortController();
        const timer = window.setTimeout(() => {
            const run = async () => {
                await fetchPostVestPreview(controller.signal);
            };
            void run();
        }, 200);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [postVestGrant, postTrancheId, postVestFmv, postWithholdingPct, postSellToCover, postAccountId, fetchPostVestPreview]);

    const handleConfirmPostVest = async () => {
        if (!postVestGrant || !postTrancheId) return;
        const parsedFmv = Number(postVestFmv);
        if (!Number.isFinite(parsedFmv) || parsedFmv <= 0) {
            setPostVestError('Enter a positive Vest FMV price.');
            return;
        }
        setIsPostingVest(true);
        setPostVestError(null);
        try {
            const res = await fetch(
                `/api/instruments/equity-comp/${encodeURIComponent(postVestGrant.id)}/post-vest`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        trancheId: postTrancheId,
                        vestFmv: parsedFmv,
                        withholdingTaxPct: Number(postWithholdingPct) || 0,
                        sellToCover: postSellToCover,
                        accountId: postAccountId || null,
                        dryRun: false,
                    }),
                }
            );
            const body = (await res.json().catch(() => ({}))) as PostVestResponse & { error?: string };
            if (!res.ok) {
                throw new Error(body.error || `Failed to post vest (HTTP ${res.status})`);
            }
            postVestDialogRef.current?.close();
            setStatusBanner({
                tone: 'success',
                text: body.alreadyPosted
                    ? `${postVestGrant.symbol} tranche was already posted (idempotent importHash matched).`
                    : `Posted ${postVestGrant.symbol} vest (${body.createdActivities?.length || 0} ledger activity row${body.createdActivities?.length === 1 ? '' : 's'}). Tax cost basis locked at ${formatNativeCurrency(parsedFmv, postVestGrant.currency, 2)}.`,
            });
            setPostVestGrant(null);
            setRefreshTick((t) => t + 1);
        } catch (err) {
            setPostVestError(err instanceof Error ? err.message : 'Unable to post vest to ledger.');
        } finally {
            setIsPostingVest(false);
        }
    };

    const handleBarKeyDown = (event: KeyboardEvent<SVGGElement>, idx: number) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setSelectedQuarterIdx(idx);
        }
    };

    const svgW = 760;
    const svgH = 264;
    const padL = 64;
    const padR = 16;
    const padT = 18;
    const padB = 38;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;
    const yScale = (v: number) => padT + plotH - (v / maxWaterfallVal) * plotH;
    const slotW = waterfallRows.length > 0 ? plotW / waterfallRows.length : plotW;
    const barW = Math.min(54, slotW * 0.62);

    const toggleDiffersFromProfile =
        savedIncludeUnvestedCap !== null && activeProfile !== null && includeUnvestedCap !== savedIncludeUnvestedCap;

    return (
        <div className={styles.stack}>
            {/* Toolbar */}
            <section className={styles.toolbar} aria-label="Equity compensation controls">
                <div className={styles.toolbarControls}>
                    <label className={styles.fieldGroup} htmlFor="equity-owner-select">
                        <span>Household Owner</span>
                        <select
                            id="equity-owner-select"
                            className={styles.select}
                            value={selectedOwnerId}
                            onChange={(e) => {
                                setSelectedOwnerId(e.target.value);
                                setSimSymbol('');
                                setSimPrice(null);
                                setDebouncedSimPrice(null);
                            }}
                        >
                            <option value="">All Accessible Owners</option>
                            {owners.map((o) => (
                                <option key={o.id} value={o.id}>
                                    {o.name} ({o.taxJurisdiction})
                                </option>
                            ))}
                        </select>
                    </label>

                    <label className={styles.toggleChip}>
                        <input
                            type="checkbox"
                            checked={includeUnvestedCap}
                            onChange={(e) => setIncludeUnvestedCap(e.target.checked)}
                        />
                        <span>Include Unvested Pipeline in Concentration Guard</span>
                    </label>

                    {toggleDiffersFromProfile && canWrite && (
                        <button
                            type="button"
                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                            disabled={isSyncingProfile}
                            onClick={handleSyncToggleToProfile}
                        >
                            {isSyncingProfile ? 'Saving…' : 'Sync to /rebalancer Profile'}
                        </button>
                    )}
                </div>

                <button
                    type="button"
                    className={styles.primaryBtn}
                    disabled={!canWrite}
                    title={canWrite ? 'Add a new equity grant' : 'Requires Admin or Editor role'}
                    onClick={openAddGrantModal}
                >
                    <MdAdd size={17} aria-hidden="true" />
                    Add Grant
                </button>
            </section>

            {/* Banners */}
            {errorBanner && (
                <div role="alert" className={`${styles.banner} ${styles.bannerError}`}>
                    <span>{errorBanner}</span>
                    <button
                        type="button"
                        className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                        onClick={() => setErrorBanner(null)}
                    >
                        Dismiss
                    </button>
                </div>
            )}

            {statusBanner && (
                <div
                    role="status"
                    className={`${styles.banner} ${
                        statusBanner.tone === 'success'
                            ? styles.bannerSuccess
                            : statusBanner.tone === 'error'
                              ? styles.bannerError
                              : styles.bannerInfo
                    }`}
                >
                    <span>{statusBanner.text}</span>
                    <button
                        type="button"
                        className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                        onClick={() => setStatusBanner(null)}
                    >
                        Dismiss
                    </button>
                </div>
            )}

            {/* 4 KPI Summary Cards */}
            <section className={styles.kpiGrid} aria-label="Equity compensation summary">
                <article className={styles.kpiCard}>
                    <div className={styles.kpiTopRow}>
                        <span className={styles.kpiLabel}>Vested Equity Value</span>
                        <span className={`${styles.pillBadge} ${styles.badgeSuccess}`}>In Net Worth</span>
                    </div>
                    <div className={styles.kpiValue}>
                        {format(data?.totals.vestedValueDisplay ?? 0, { maximumFractionDigits: 0 })}
                    </div>
                    <div className={styles.kpiSub}>Settled shares &amp; vested ISO/NSO spread</div>
                </article>

                <article className={styles.kpiCard}>
                    <div className={styles.kpiTopRow}>
                        <span className={styles.kpiLabel}>Unvested Pipeline Value</span>
                        <span className={styles.pillBadge}>Excl. Liquid NW</span>
                    </div>
                    <div className={styles.kpiValue}>
                        {format(data?.totals.unvestedGrossValueDisplay ?? 0, { maximumFractionDigits: 0 })}
                    </div>
                    <div className={styles.kpiSub}>
                        Est. post-tax: {format(data?.totals.unvestedNetValueDisplay ?? 0, { maximumFractionDigits: 0 })}
                    </div>
                </article>

                <article className={styles.kpiCard}>
                    <div className={styles.kpiTopRow}>
                        <span className={styles.kpiLabel}>Next 12-Mo Net Vesting</span>
                        <button
                            type="button"
                            className={styles.helpBtn}
                            aria-label="Explain Next 12-Month Net Vesting"
                            onClick={() =>
                                setStatusBanner({
                                    tone: 'info',
                                    text: 'Estimated value retained over the next 4 quarters after Sell-to-Cover tax withholding at your simulated share price and withholding tax rate.',
                                })
                            }
                        >
                            ?
                        </button>
                    </div>
                    <div className={`${styles.kpiValue} ${styles.kpiValuePrimary}`}>
                        {format(data?.totals.next12MonthsNetValueDisplay ?? 0, { maximumFractionDigits: 0 })}
                    </div>
                    <div className={styles.kpiSub}>
                        {data?.totals.next12MonthsTrancheCount ?? 0} upcoming tranche
                        {(data?.totals.next12MonthsTrancheCount ?? 0) === 1 ? '' : 's'}
                    </div>
                </article>

                <article
                    className={`${styles.kpiCard} ${
                        employerExposure
                            ? employerExposure.breached
                                ? styles.kpiCardBreach
                                : styles.kpiCardSafe
                            : ''
                    }`}
                >
                    <div className={styles.kpiTopRow}>
                        <span className={styles.kpiLabel}>
                            Employer Exposure ({employerExposure?.symbol || activeSimSymbol || '—'})
                        </span>
                        {employerExposure && (
                            <span
                                className={`${styles.pillBadge} ${
                                    employerExposure.breached ? styles.badgeDanger : styles.badgeSuccess
                                }`}
                            >
                                {employerExposure.breached ? 'Cap Breach' : 'Within Cap'}
                            </span>
                        )}
                    </div>
                    <div className={styles.kpiInlinePair}>
                        <span
                            className={`${styles.kpiValue} ${
                                employerExposure
                                    ? employerExposure.breached
                                        ? styles.kpiValueDanger
                                        : styles.kpiValueSuccess
                                    : ''
                            }`}
                        >
                            {employerExposure ? `${employerExposure.totalPct.toFixed(1)}%` : '—'}
                        </span>
                        <span className={styles.kpiSub}>vs {concentrationCapPct.toFixed(1)}% Cap</span>
                    </div>
                    {employerExposure && (
                        (() => {
                            const barScaleMax = Math.max(employerExposure.limitPct * 1.4, employerExposure.totalPct, 10);
                            const scalePct = (val: number) => `${Math.min(100, Math.max(0, (val / barScaleMax) * 100))}%`;
                            return (
                                <>
                                    <div className={styles.concTrack} aria-hidden="true">
                                        <div
                                            className={styles.concSegDirect}
                                            style={{ width: scalePct(employerExposure.directPct) }}
                                        />
                                        <div
                                            className={styles.concSegEtf}
                                            style={{ width: scalePct(employerExposure.etfPct) }}
                                        />
                                        {includeUnvestedCap && (
                                            <div
                                                className={styles.concSegUnvested}
                                                style={{ width: scalePct(employerExposure.unvestedPct) }}
                                            />
                                        )}
                                    </div>
                                    <div className={styles.kpiSub}>
                                        Direct {employerExposure.directPct.toFixed(1)}% + ETF {employerExposure.etfPct.toFixed(1)}%
                                        {includeUnvestedCap
                                            ? ` + Unvested ${employerExposure.unvestedPct.toFixed(1)}%`
                                            : ' (Unvested excl.)'}
                                    </div>
                                </>
                            );
                        })()
                    )}
                </article>
            </section>

            {/* Concentration Guard Restricted-Scope / Error Notice */}
            {concentrationNotice && !employerExposure && (
                <section className={`${styles.banner} ${styles.bannerInfo}`} role="status" aria-label="Concentration guard notice">
                    <span>{concentrationNotice}</span>
                </section>
            )}

            {/* Concentration Guard Banner */}
            {employerExposure && (
                <section
                    className={`${styles.banner} ${
                        employerExposure.breached ? styles.bannerError : styles.bannerSuccess
                    }`}
                    aria-label="Concentration guard status"
                >
                    <div>
                        <div
                            className={`${styles.bannerTitle} ${
                                employerExposure.breached ? styles.textDanger : styles.textSuccess
                            }`}
                        >
                            {employerExposure.breached
                                ? `Rebalancer Single-Stock Cap Alert: ${employerExposure.symbol} at ${employerExposure.totalPct.toFixed(1)}% (Cap: ${employerExposure.limitPct.toFixed(1)}%)`
                                : `Concentration Guard Clear: ${employerExposure.symbol} at ${employerExposure.totalPct.toFixed(1)}% (Cap: ${employerExposure.limitPct.toFixed(1)}%)`}
                        </div>
                        <div className={styles.bannerBody}>
                            {employerExposure.breached
                                ? `Total exposure exceeds your household cap. Enable Single-Stock Concentration Guard and Unvested Equity in /rebalancer to suppress additional buys for ${employerExposure.symbol} and heavy wrappers.`
                                : includeUnvestedCap
                                  ? 'Combined direct, ETF look-through, and unvested equity remain within your single-stock cap.'
                                  : 'Unvested pipeline equity is currently excluded from the cap check. Toggle above to stress-test full employer exposure.'}
                        </div>
                    </div>
                    <Link href="/rebalancer" className={styles.bannerLink}>
                        Open /rebalancer
                    </Link>
                </section>
            )}

            {/* 12-Col Waterfall Chart + What-If Simulator */}
            <section className={styles.simGrid}>
                <div className={styles.card}>
                    <div className={styles.cardHeader}>
                        <div>
                            <h2 className={styles.cardTitle}>Quarterly Post-Tax Vesting Waterfall (Next 8 Quarters)</h2>
                            <p className={styles.cardSub}>
                                Select any quarter bar to inspect net retained equity, tax withheld, and ESPP purchase gains.
                            </p>
                        </div>
                        <div className={styles.legendRow}>
                            <span className={styles.legendItem}>
                                <span className={`${styles.legendSwatch} ${styles.swatchNet}`} aria-hidden="true" />
                                Net Retained
                            </span>
                            <span className={styles.legendItem}>
                                <span className={`${styles.legendSwatch} ${styles.swatchTax}`} aria-hidden="true" />
                                Sell-to-Cover Tax
                            </span>
                            <span className={styles.legendItem}>
                                <span className={`${styles.legendSwatch} ${styles.swatchEspp}`} aria-hidden="true" />
                                ESPP Lookback Gain
                            </span>
                        </div>
                    </div>

                    {isLoading && !data ? (
                        <div className={styles.emptyState}>Loading vesting waterfall…</div>
                    ) : waterfallRows.length === 0 ? (
                        <div className={styles.emptyState}>No upcoming vesting quarters yet. Add an equity grant to populate the waterfall.</div>
                    ) : (
                        <>
                            <div className={styles.chartWrap}>
                                <svg
                                    viewBox={`0 0 ${svgW} ${svgH}`}
                                    className={styles.chartSvg}
                                    role="img"
                                    aria-label="8-quarter vesting waterfall chart"
                                >
                                    {[0, 1, 2, 3, 4].map((tick) => {
                                        const val = (maxWaterfallVal / 4) * tick;
                                        const y = yScale(val);
                                        return (
                                            <g key={tick}>
                                                <line
                                                    x1={padL}
                                                    y1={y}
                                                    x2={svgW - padR}
                                                    y2={y}
                                                    stroke="var(--card-border)"
                                                    strokeDasharray={tick === 0 ? undefined : '3 3'}
                                                />
                                                <text
                                                    x={padL - 8}
                                                    y={y + 4}
                                                    textAnchor="end"
                                                    fill="var(--text-secondary)"
                                                    fontSize="11"
                                                >
                                                    {Math.round(val / 1000)}k
                                                </text>
                                            </g>
                                        );
                                    })}

                                    {waterfallRows.map((q, idx) => {
                                        const netVal = q.rsuNetValue + q.optionSpreadNetValue;
                                        const taxVal = q.rsuTaxWithheld + q.optionTaxWithheld;
                                        const esppVal = q.esppGainValue;

                                        const hNet = (netVal / maxWaterfallVal) * plotH;
                                        const hTax = (taxVal / maxWaterfallVal) * plotH;
                                        const hEspp = (esppVal / maxWaterfallVal) * plotH;

                                        const cx = padL + slotW * idx + slotW / 2;
                                        const x = cx - barW / 2;
                                        const yNet = padT + plotH - hNet;
                                        const yTax = yNet - hTax;
                                        const yEspp = yTax - hEspp;
                                        const isSelected = idx === clampedQuarterIdx;

                                        return (
                                            <g
                                                key={q.quarterKey}
                                                className={styles.barGroup}
                                                tabIndex={0}
                                                role="button"
                                                aria-pressed={isSelected}
                                                aria-label={`${q.label}: ${format(netVal + esppVal, { maximumFractionDigits: 0 })} net retained`}
                                                onClick={() => setSelectedQuarterIdx(idx)}
                                                onKeyDown={(e) => handleBarKeyDown(e, idx)}
                                            >
                                                {isSelected && (
                                                    <rect
                                                        x={x - 5}
                                                        y={padT}
                                                        width={barW + 10}
                                                        height={plotH + 2}
                                                        rx="6"
                                                        fill="var(--primary)"
                                                        fillOpacity="0.09"
                                                        stroke="var(--primary)"
                                                        strokeWidth="1.5"
                                                    />
                                                )}
                                                <rect
                                                    x={x}
                                                    y={padT}
                                                    width={barW}
                                                    height={plotH}
                                                    fill="transparent"
                                                />
                                                {hNet > 0.5 && (
                                                    <rect x={x} y={yNet} width={barW} height={hNet} rx="3" fill="var(--primary)" />
                                                )}
                                                {hTax > 0.5 && (
                                                    <rect x={x} y={yTax} width={barW} height={hTax} fill="var(--warning)" />
                                                )}
                                                {hEspp > 0.5 && (
                                                    <rect
                                                        x={x}
                                                        y={yEspp}
                                                        width={barW}
                                                        height={hEspp}
                                                        rx="3"
                                                        fill="color-mix(in oklab, var(--primary) 45%, var(--success))"
                                                    />
                                                )}
                                                <text
                                                    x={cx}
                                                    y={svgH - 13}
                                                    textAnchor="middle"
                                                    fill={isSelected ? 'var(--text-primary)' : 'var(--text-secondary)'}
                                                    fontSize="11.5"
                                                    fontWeight={isSelected ? '700' : '500'}
                                                >
                                                    {q.label}
                                                </text>
                                            </g>
                                        );
                                    })}
                                </svg>
                            </div>

                            {activeQuarter && (
                                <div className={styles.quarterDetail}>
                                    <div>
                                        <strong>{activeQuarter.label}</strong>
                                        <span className={styles.grantMeta} style={{ marginLeft: '0.5rem' }}>
                                            {activeQuarter.items.length > 0
                                                ? activeQuarter.items.map((it) => `${it.symbol} (${it.shares} sh)`).join(', ')
                                                : 'No scheduled tranches'}
                                        </span>
                                    </div>
                                    <div className={styles.quarterMetrics}>
                                        <span>
                                            Net:{' '}
                                            <strong className={styles.textPrimary}>
                                                {format(activeQuarter.rsuNetValue + activeQuarter.optionSpreadNetValue, {
                                                    maximumFractionDigits: 0,
                                                })}
                                            </strong>
                                        </span>
                                        <span>
                                            Withheld Tax:{' '}
                                            <strong className={styles.textWarning}>
                                                {format(activeQuarter.rsuTaxWithheld + activeQuarter.optionTaxWithheld, {
                                                    maximumFractionDigits: 0,
                                                })}
                                            </strong>
                                        </span>
                                        <span>
                                            ESPP Gain:{' '}
                                            <strong className={styles.textSuccess}>
                                                {format(activeQuarter.esppGainValue, { maximumFractionDigits: 0 })}
                                            </strong>
                                        </span>
                                    </div>
                                </div>
                            )}
                        </>
                    )}
                </div>

                {/* What-If Simulator */}
                <aside className={styles.card} aria-label="Sell-to-Cover and price sensitivity simulator">
                    <div className={styles.cardHeader}>
                        <div>
                            <div className={styles.eyebrowMicro}>What-If Simulator</div>
                            <h2 className={styles.cardTitle}>Sell-to-Cover &amp; Price Sensitivity</h2>
                            <p className={styles.cardSub}>
                                Stress-test employer share price and withholding tax rate across all KPIs, bars, and exposure.
                            </p>
                        </div>
                    </div>

                    {availableSymbols.length > 1 && (
                        <label className={styles.fieldGroup} htmlFor="sim-symbol-select">
                            <span>Simulated Symbol</span>
                            <select
                                id="sim-symbol-select"
                                className={styles.select}
                                value={activeSimSymbol}
                                onChange={(e) => {
                                    setSimSymbol(e.target.value);
                                    setSimPrice(null);
                                    setDebouncedSimPrice(null);
                                }}
                            >
                                {availableSymbols.map((sym) => (
                                    <option key={sym} value={sym}>
                                        {sym}
                                    </option>
                                ))}
                            </select>
                        </label>
                    )}

                    <div className={styles.sliderBlock}>
                        <div className={styles.sliderLabelRow}>
                            <label htmlFor="equity-price-slider">
                                Assumed {activeSimSymbol || 'Share'} Price ({simSymbolCurrency})
                            </label>
                            <span className={styles.sliderReadout}>
                                {simDisplayPrice > 0
                                    ? formatNativeCurrency(simDisplayPrice, simSymbolCurrency, simDisplayPrice >= 20 ? 0 : 2)
                                    : '—'}
                            </span>
                        </div>
                        <input
                            id="equity-price-slider"
                            type="range"
                            className={styles.rangeSlider}
                            min={priceSliderBounds.min}
                            max={priceSliderBounds.max}
                            step={priceSliderBounds.step}
                            value={simDisplayPrice > 0 ? Math.min(priceSliderBounds.max, Math.max(priceSliderBounds.min, simDisplayPrice)) : priceSliderBounds.anchor}
                            disabled={!activeSimSymbol}
                            onChange={(e) => setSimPrice(Number(e.target.value))}
                        />
                        <div className={styles.sliderTicks}>
                            <span>{formatNativeCurrency(priceSliderBounds.min, simSymbolCurrency, 0)}</span>
                            <span>Spot {activeSpotPrice > 0 ? formatNativeCurrency(activeSpotPrice, simSymbolCurrency, 0) : 'N/A'}</span>
                            <span>{formatNativeCurrency(priceSliderBounds.max, simSymbolCurrency, 0)}</span>
                        </div>
                    </div>

                    <div className={styles.sliderBlock}>
                        <div className={styles.sliderLabelRow}>
                            <label htmlFor="equity-tax-slider">Sell-to-Cover Tax Withholding %</label>
                            <span className={styles.sliderReadout}>
                                {hasCustomTax ? `${simTaxPct}%` : 'Grant Default'}
                            </span>
                        </div>
                        <input
                            id="equity-tax-slider"
                            type="range"
                            className={styles.rangeSlider}
                            min={0}
                            max={60}
                            step={1}
                            value={simTaxPct}
                            onChange={(e) => {
                                setHasCustomTax(true);
                                setSimTaxPct(Number(e.target.value));
                            }}
                        />
                        <div className={styles.sliderTicks}>
                            <span>0%</span>
                            <span>22% US Supp</span>
                            <span>42% Default</span>
                            <span>54% Top CA</span>
                        </div>
                    </div>

                    <div className={styles.previewBox}>
                        {nextSimTranche ? (
                            <>
                                <div className={styles.kpiTopRow}>
                                    <strong>Next Vest · {nextSimTranche.tranche.vestDate}</strong>
                                    <span className={styles.pillBadge}>
                                        {nextSimTranche.grant.symbol} {nextSimTranche.grant.grantType}
                                    </span>
                                </div>
                                <div className={styles.previewGrid}>
                                    <div className={styles.previewStat}>
                                        <div className={styles.kpiSub}>{nextSimTranche.leftLabel}</div>
                                        <div className={styles.previewStatVal}>
                                            {formatNativeCurrency(nextSimTranche.leftValue, nextSimTranche.grant.currency, 0)}
                                        </div>
                                    </div>
                                    <div className={styles.previewStat}>
                                        <div className={styles.kpiSub}>{nextSimTranche.rightLabel}</div>
                                        <div
                                            className={`${styles.previewStatVal} ${
                                                nextSimTranche.rightTone === 'success' ? styles.textSuccess : styles.textWarning
                                            }`}
                                        >
                                            {nextSimTranche.rightPrefix}
                                            {formatNativeCurrency(nextSimTranche.rightValue, nextSimTranche.grant.currency, 0)}
                                        </div>
                                    </div>
                                </div>
                                <div className={styles.previewNetRow}>
                                    <span>{nextSimTranche.bottomLabel}</span>
                                    <strong className={styles.textSuccess}>
                                        {formatNativeCurrency(nextSimTranche.bottomValue, nextSimTranche.grant.currency, 0)}
                                    </strong>
                                </div>
                            </>
                        ) : (
                            <div className={styles.kpiSub}>No upcoming unvested tranche to preview yet.</div>
                        )}
                        <button
                            type="button"
                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                            onClick={handleResetSim}
                        >
                            Reset to Spot &amp; Grant Defaults
                        </button>
                    </div>
                </aside>
            </section>

            {/* Active Grants Table */}
            <section className={styles.tableCard}>
                <div className={styles.tableHeader}>
                    <div>
                        <h2 className={styles.cardTitle}>Active Grants &amp; Upcoming Vesting Tranches</h2>
                        <p className={styles.cardSub}>
                            Preview auto-generated ledger entries before committing a vest into Ascend&apos;s tax-lot history.
                        </p>
                    </div>
                    <div className={styles.pillGroup} role="group" aria-label="Filter grants by type">
                        {(
                            [
                                { id: 'ALL', label: 'All' },
                                { id: 'RSU', label: 'RSU' },
                                { id: 'ESPP', label: 'ESPP' },
                                { id: 'OPTIONS', label: 'ISO/NSO' },
                            ] as const
                        ).map((opt) => (
                            <button
                                key={opt.id}
                                type="button"
                                aria-pressed={grantFilter === opt.id}
                                className={`${styles.pillBtn} ${grantFilter === opt.id ? styles.pillBtnActive : ''}`}
                                onClick={() => setGrantFilter(opt.id)}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                </div>

                <div tabIndex={0} role="region" aria-label="Active equity grants table" className={styles.tableScroll}>
                    <table className={styles.table}>
                        <thead>
                            <tr>
                                <th scope="col">Grant &amp; Schedule</th>
                                <th scope="col">Type</th>
                                <th scope="col" className={styles.numRight}>Progress</th>
                                <th scope="col" className={styles.numRight}>Unvested / Spread</th>
                                <th scope="col">Next Tranche</th>
                                <th scope="col" className={styles.numRight}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {isLoading && !data ? (
                                <tr>
                                    <td colSpan={6} className={styles.emptyState}>
                                        Loading equity grants…
                                    </td>
                                </tr>
                            ) : filteredGrants.length === 0 ? (
                                <tr>
                                    <td colSpan={6} className={styles.emptyState}>
                                        No equity grants match the selected owner or type filter.
                                    </td>
                                </tr>
                            ) : (
                                filteredGrants.map((g) => {
                                    const badgeClass =
                                        g.grantType === 'RSU'
                                            ? styles.badgePrimary
                                            : g.grantType === 'ESPP'
                                              ? styles.badgeEspp
                                              : styles.badgeSuccess;

                                    const nextT = g.summary.nextTranche;
                                    const hasUnposted = g.vestSchedule.some(
                                        (t) => t.status !== 'POSTED' && t.status !== 'FORFEITED'
                                    );
                                    const progressPct = Math.min(100, Math.max(0, Math.round(g.summary.vestProgressPct)));

                                    return (
                                        <tr key={g.id}>
                                            <td>
                                                <div className={styles.grantTitle}>
                                                    {g.symbol}{' '}
                                                    <span className={styles.grantName}>— {g.grantName}</span>
                                                </div>
                                                <div className={styles.grantMeta}>
                                                    {g.owner.name} · {g.totalShares} sh ·{' '}
                                                    {g.grantType === 'ESPP'
                                                        ? `${g.esppDiscountPct ?? 15}% discount${g.offeringStartPrice ? ` · start ${formatNativeCurrency(g.offeringStartPrice, g.currency, 2)}` : ''}`
                                                        : g.grantType === 'ISO' || g.grantType === 'NSO'
                                                          ? `Strike ${g.strikePrice !== null ? formatNativeCurrency(g.strikePrice, g.currency, 2) : '—'} · Spot ${formatNativeCurrency(g.summary.spotPrice, g.currency, 2)}`
                                                          : `${g.summary.effectiveWithholdingPct}% sell-to-cover`}
                                                </div>
                                            </td>
                                            <td>
                                                <span className={`${styles.pillBadge} ${badgeClass}`}>{g.grantType}</span>
                                            </td>
                                            <td className={styles.numRight}>
                                                <div>
                                                    <strong>{progressPct}%</strong>
                                                </div>
                                                <div className={styles.progressBarWrap} aria-hidden="true">
                                                    <div className={styles.progressBarFill} style={{ width: `${progressPct}%` }} />
                                                </div>
                                            </td>
                                            <td className={styles.numRight}>
                                                <div>
                                                    <strong>{formatNativeCurrency(g.summary.unvestedGrossValue, g.currency, 0)}</strong>
                                                </div>
                                                <div className={styles.grantMeta}>
                                                    {g.grantType === 'ESPP' && g.summary.esppEstimate
                                                        ? `est. buy ${formatNativeCurrency(g.summary.esppEstimate.purchasePrice, g.currency, 2)}/sh`
                                                        : g.grantType === 'ISO' || g.grantType === 'NSO'
                                                          ? `spread ${formatNativeCurrency(g.summary.optionSpread?.spreadPerShare ?? 0, g.currency, 2)}/sh`
                                                          : `${g.summary.unvestedShares} sh unvested`}
                                                </div>
                                            </td>
                                            <td>
                                                {nextT ? (
                                                    <>
                                                        <div>
                                                            <strong>{nextT.vestDate}</strong>
                                                        </div>
                                                        <div className={styles.grantMeta}>
                                                            {nextT.shares} sh · {nextT.status}
                                                        </div>
                                                    </>
                                                ) : (
                                                    <span className={styles.grantMeta}>All tranches settled</span>
                                                )}
                                            </td>
                                            <td className={styles.numRight}>
                                                <div className={styles.actionCell}>
                                                    {hasUnposted ? (
                                                        <button
                                                            type="button"
                                                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                                            disabled={!canWrite}
                                                            title={
                                                                canWrite
                                                                    ? 'Preview and post vest to ledger'
                                                                    : 'Requires Admin or Editor role'
                                                            }
                                                            onClick={() => openPostVestModal(g)}
                                                        >
                                                            Post Vest to Ledger
                                                        </button>
                                                    ) : (
                                                        <span className={`${styles.pillBadge} ${styles.badgeSuccess}`}>
                                                            All Posted
                                                        </span>
                                                    )}
                                                    <button
                                                        type="button"
                                                        className={styles.iconBtn}
                                                        disabled={!canWrite}
                                                        aria-label={`Edit ${g.symbol} ${g.grantName}`}
                                                        title={canWrite ? 'Edit grant' : 'Requires Admin or Editor role'}
                                                        onClick={() => openEditGrantModal(g)}
                                                    >
                                                        <MdEdit size={16} aria-hidden="true" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
                                                        disabled={!canWrite}
                                                        aria-label={`Delete ${g.symbol} ${g.grantName}`}
                                                        title={canWrite ? 'Delete grant' : 'Requires Admin or Editor role'}
                                                        onClick={() => openDeleteDialog(g)}
                                                    >
                                                        <MdDeleteOutline size={16} aria-hidden="true" />
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>
            </section>

            {/* Plain-English Explainer */}
            <details className={styles.detailsBox}>
                <summary className={styles.summaryTrigger}>
                    ? How does RSU vesting affect my tax cost basis and concentration risk?
                </summary>
                <p className={styles.detailsBody}>
                    When an RSU tranche vests, its Fair Market Value (FMV) on vest day is taxed as ordinary employment income—usually via automatic <strong>Sell-to-Cover</strong> withholding. That vest FMV becomes your tax cost basis (<code className={styles.inlineCode}>BUY</code> at vest FMV, paired with <code className={styles.inlineCode}>SELL</code> for withheld shares) so selling right away triggers zero extra capital gain. Keeping unvested grants outside liquid Net Worth avoids overstating spendable cash while optionally letting the Rebalancer warn you before ETFs push total employer exposure past your single-stock cap.
                </p>
            </details>

            {/* Add / Edit Grant Native Modal Dialog */}
            <dialog
                ref={grantDialogRef}
                aria-labelledby="equity-grant-dialog-title"
                className={styles.dialog}
                {...DIALOG_CLOSEDBY_ATTR}
                onClose={() => {
                    if (grantDialogRef.current) grantDialogRef.current.returnValue = '';
                }}
            >
                <form className={styles.dialogInner} onSubmit={handleSubmitGrant}>
                    <div className={styles.dialogHeader}>
                        <div>
                            <h1 id="equity-grant-dialog-title" className={styles.dialogTitle}>
                                {editingGrant ? `Edit ${editingGrant.symbol} Grant` : 'Add Equity Grant'}
                            </h1>
                            <p className={styles.dialogSubtitle}>
                                {editingGrant
                                    ? 'Already-posted vest tranches retain their ledger importHash links.'
                                    : 'Configure grant parameters and auto-generate a vesting schedule.'}
                            </p>
                        </div>
                        <button
                            type="button"
                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                            onClick={() => grantDialogRef.current?.close()}
                            aria-label="Close grant dialog"
                        >
                            <MdClose size={16} aria-hidden="true" />
                        </button>
                    </div>

                    {grantFormError && (
                        <div role="alert" className={`${styles.banner} ${styles.bannerError}`}>
                            {grantFormError}
                        </div>
                    )}

                    <div className={styles.formGrid}>
                        <label className={styles.fieldGroup}>
                            <span>Household Owner</span>
                            <select
                                className={styles.select}
                                required
                                value={formState.ownerId}
                                onChange={(e) => setFormState((s) => ({ ...s, ownerId: e.target.value }))}
                            >
                                <option value="" disabled>
                                    Select owner
                                </option>
                                {owners.map((o) => (
                                    <option key={o.id} value={o.id}>
                                        {o.name} ({o.taxJurisdiction})
                                    </option>
                                ))}
                            </select>
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Brokerage Account (Optional)</span>
                            <select
                                className={styles.select}
                                value={formState.accountId}
                                onChange={(e) => setFormState((s) => ({ ...s, accountId: e.target.value }))}
                            >
                                <option value="">Unlinked</option>
                                {accounts.map((a) => (
                                    <option key={a.id} value={a.id}>
                                        {a.name} ({a.type})
                                    </option>
                                ))}
                            </select>
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Ticker Symbol</span>
                            <input
                                type="text"
                                className={styles.input}
                                required
                                autoFocus
                                placeholder="e.g. MSFT"
                                value={formState.symbol}
                                onChange={(e) => setFormState((s) => ({ ...s, symbol: e.target.value.toUpperCase() }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Grant Type</span>
                            <select
                                className={styles.select}
                                value={formState.grantType}
                                onChange={(e) => {
                                    const nextType = e.target.value as GrantType;
                                    setFormState((s) => ({
                                        ...s,
                                        grantType: nextType,
                                        frequency: nextType === 'ESPP' ? 'ONCE' : s.frequency === 'ONCE' ? 'QUARTERLY' : s.frequency,
                                        totalMonths: nextType === 'ESPP' ? '6' : s.totalMonths === '6' ? '48' : s.totalMonths,
                                    }));
                                }}
                            >
                                <option value="RSU">RSU (Restricted Stock Unit)</option>
                                <option value="ESPP">ESPP (Lookback Purchase)</option>
                                <option value="ISO">ISO (Incentive Stock Option)</option>
                                <option value="NSO">NSO (Non-Qualified Option)</option>
                            </select>
                        </label>

                        <label className={`${styles.fieldGroup} ${styles.formSpan2}`}>
                            <span>Grant Name</span>
                            <input
                                type="text"
                                className={styles.input}
                                required
                                placeholder="e.g. 2027 Annual Refresh"
                                value={formState.grantName}
                                onChange={(e) => setFormState((s) => ({ ...s, grantName: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Grant Date</span>
                            <input
                                type="date"
                                className={styles.input}
                                required
                                value={formState.grantDate}
                                onChange={(e) => setFormState((s) => ({ ...s, grantDate: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Currency</span>
                            <select
                                className={styles.select}
                                value={formState.currency}
                                onChange={(e) => setFormState((s) => ({ ...s, currency: e.target.value }))}
                            >
                                {SUPPORTED_CURRENCIES.map((c) => (
                                    <option key={c.code} value={c.code}>
                                        {c.code} ({c.symbol})
                                    </option>
                                ))}
                            </select>
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Total Shares</span>
                            <input
                                type="number"
                                className={styles.input}
                                required
                                min={0.0001}
                                step="any"
                                value={formState.totalShares}
                                onChange={(e) => setFormState((s) => ({ ...s, totalShares: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Already Vested Shares</span>
                            <input
                                type="number"
                                className={styles.input}
                                min={0}
                                step="any"
                                value={formState.vestedShares}
                                onChange={(e) => setFormState((s) => ({ ...s, vestedShares: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Withholding Tax (%)</span>
                            <input
                                type="number"
                                className={styles.input}
                                min={0}
                                max={100}
                                step="0.5"
                                value={formState.withholdingTaxPct}
                                onChange={(e) => setFormState((s) => ({ ...s, withholdingTaxPct: e.target.value }))}
                            />
                        </label>

                        {(formState.grantType === 'ISO' || formState.grantType === 'NSO') && (
                            <label className={styles.fieldGroup}>
                                <span>Strike Price</span>
                                <input
                                    type="number"
                                    className={styles.input}
                                    min={0}
                                    step="0.01"
                                    value={formState.strikePrice}
                                    onChange={(e) => setFormState((s) => ({ ...s, strikePrice: e.target.value }))}
                                />
                            </label>
                        )}

                        {formState.grantType === 'ESPP' && (
                            <>
                                <label className={styles.fieldGroup}>
                                    <span>ESPP Discount (%)</span>
                                    <input
                                        type="number"
                                        className={styles.input}
                                        min={0}
                                        max={50}
                                        step="0.5"
                                        value={formState.esppDiscountPct}
                                        onChange={(e) => setFormState((s) => ({ ...s, esppDiscountPct: e.target.value }))}
                                    />
                                </label>
                                <label className={styles.fieldGroup}>
                                    <span>Offering Start Price</span>
                                    <input
                                        type="number"
                                        className={styles.input}
                                        min={0}
                                        step="0.01"
                                        value={formState.offeringStartPrice}
                                        onChange={(e) => setFormState((s) => ({ ...s, offeringStartPrice: e.target.value }))}
                                    />
                                </label>
                            </>
                        )}

                        {!editingGrant && (
                            <>
                                <label className={styles.fieldGroup}>
                                    <span>Vest Frequency</span>
                                    <select
                                        className={styles.select}
                                        value={formState.frequency}
                                        onChange={(e) =>
                                            setFormState((s) => ({ ...s, frequency: e.target.value as VestFrequency }))
                                        }
                                    >
                                        <option value="QUARTERLY">Quarterly</option>
                                        <option value="MONTHLY">Monthly</option>
                                        <option value="SEMI_ANNUAL">Semi-Annual</option>
                                        <option value="ANNUAL">Annual</option>
                                        <option value="ONCE">Single Cliff / Purchase</option>
                                    </select>
                                </label>

                                <label className={styles.fieldGroup}>
                                    <span>Total Vest Period (Months)</span>
                                    <input
                                        type="number"
                                        className={styles.input}
                                        min={1}
                                        max={120}
                                        step={1}
                                        value={formState.totalMonths}
                                        onChange={(e) => setFormState((s) => ({ ...s, totalMonths: e.target.value }))}
                                    />
                                </label>

                                <label className={styles.fieldGroup}>
                                    <span>Cliff (Months)</span>
                                    <input
                                        type="number"
                                        className={styles.input}
                                        min={0}
                                        max={60}
                                        step={1}
                                        value={formState.cliffMonths}
                                        onChange={(e) => setFormState((s) => ({ ...s, cliffMonths: e.target.value }))}
                                    />
                                </label>

                                <label className={styles.fieldGroup}>
                                    <span>Cliff Share (%)</span>
                                    <input
                                        type="number"
                                        className={styles.input}
                                        min={0}
                                        max={100}
                                        step="1"
                                        value={formState.cliffPct}
                                        onChange={(e) => setFormState((s) => ({ ...s, cliffPct: e.target.value }))}
                                    />
                                </label>
                            </>
                        )}

                        <label className={`${styles.fieldGroup} ${styles.formSpan2}`}>
                            <span>Notes (Optional)</span>
                            <input
                                type="text"
                                className={styles.input}
                                placeholder="Plan rules, trading window reminder, etc."
                                value={formState.notes}
                                onChange={(e) => setFormState((s) => ({ ...s, notes: e.target.value }))}
                            />
                        </label>
                    </div>

                    <div className={styles.dialogFooter}>
                        <button
                            type="button"
                            className={styles.secondaryBtn}
                            onClick={() => grantDialogRef.current?.close()}
                        >
                            Cancel
                        </button>
                        <button type="submit" className={styles.primaryBtn} disabled={isSubmittingGrant}>
                            {isSubmittingGrant ? 'Saving…' : editingGrant ? 'Save Changes' : 'Create Grant'}
                        </button>
                    </div>
                </form>
            </dialog>

            {/* Delete Grant Confirmation Native Dialog */}
            <dialog
                ref={deleteDialogRef}
                aria-labelledby="delete-grant-title"
                className={styles.dialog}
                {...DIALOG_CLOSEDBY_ATTR}
                onClose={() => {
                    if (deleteDialogRef.current) deleteDialogRef.current.returnValue = '';
                }}
            >
                <div className={styles.dialogInner}>
                    <div className={styles.dialogHeader}>
                        <div>
                            <h1 id="delete-grant-title" className={styles.dialogTitle}>
                                Delete Equity Grant?
                            </h1>
                            <p className={styles.dialogSubtitle}>
                                {deletingGrant
                                    ? `${deletingGrant.symbol} — ${deletingGrant.grantName}. Previously posted ledger activities are kept intact.`
                                    : ''}
                            </p>
                        </div>
                    </div>
                    <div className={styles.dialogFooter}>
                        <button
                            type="button"
                            autoFocus
                            className={styles.secondaryBtn}
                            onClick={() => deleteDialogRef.current?.close()}
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            className={styles.dangerBtn}
                            disabled={isDeleting}
                            onClick={handleConfirmDelete}
                        >
                            {isDeleting ? 'Deleting…' : 'Delete Grant'}
                        </button>
                    </div>
                </div>
            </dialog>

            {/* Post Vest to Ledger Preview & Confirm Native Dialog */}
            <dialog
                ref={postVestDialogRef}
                aria-labelledby="post-vest-title"
                className={styles.dialog}
                {...DIALOG_CLOSEDBY_ATTR}
                onClose={() => {
                    if (postVestDialogRef.current) postVestDialogRef.current.returnValue = '';
                }}
            >
                <div className={styles.dialogInner}>
                    <div className={styles.dialogHeader}>
                        <div>
                            <h1 id="post-vest-title" className={styles.dialogTitle}>
                                Post Vest to Ledger (Preview)
                            </h1>
                            <p className={styles.dialogSubtitle}>
                                {postVestGrant
                                    ? `${postVestGrant.symbol} — ${postVestGrant.grantName} (${postVestGrant.grantType})`
                                    : ''}
                            </p>
                        </div>
                        <button
                            type="button"
                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                            onClick={() => postVestDialogRef.current?.close()}
                            aria-label="Close post vest dialog"
                        >
                            <MdClose size={16} aria-hidden="true" />
                        </button>
                    </div>

                    {postVestGrant && (
                        <div className={styles.formGrid}>
                            <label className={`${styles.fieldGroup} ${styles.formSpan2}`}>
                                <span>Select Tranche</span>
                                <select
                                    className={styles.select}
                                    autoFocus
                                    value={postTrancheId}
                                    onChange={(e) => setPostTrancheId(e.target.value)}
                                >
                                    {postVestGrant.vestSchedule.map((t) => (
                                        <option key={t.id} value={t.id}>
                                            {t.vestDate} — {t.shares} sh ({t.status})
                                        </option>
                                    ))}
                                </select>
                            </label>

                            <label className={styles.fieldGroup}>
                                <span>Vest FMV ({postVestGrant.currency})</span>
                                <input
                                    type="number"
                                    className={styles.input}
                                    min={0.01}
                                    step="0.01"
                                    value={postVestFmv}
                                    onChange={(e) => setPostVestFmv(e.target.value)}
                                />
                            </label>

                            <label className={styles.fieldGroup}>
                                <span>Withholding Tax (%)</span>
                                <input
                                    type="number"
                                    className={styles.input}
                                    min={0}
                                    max={100}
                                    step="0.5"
                                    disabled={postVestGrant.grantType === 'ESPP' || postVestGrant.grantType === 'ISO'}
                                    title={
                                        postVestGrant.grantType === 'ESPP' || postVestGrant.grantType === 'ISO'
                                            ? `No payroll withholding applies to ${postVestGrant.grantType} vesting`
                                            : undefined
                                    }
                                    value={postWithholdingPct}
                                    onChange={(e) => setPostWithholdingPct(e.target.value)}
                                />
                            </label>

                            <label className={styles.fieldGroup}>
                                <span>Destination Account</span>
                                <select
                                    className={styles.select}
                                    value={postAccountId}
                                    onChange={(e) => setPostAccountId(e.target.value)}
                                >
                                    <option value="">Grant Default / Unlinked</option>
                                    {accounts.map((a) => (
                                        <option key={a.id} value={a.id}>
                                            {a.name} ({a.type})
                                        </option>
                                    ))}
                                </select>
                            </label>

                            <label
                                className={styles.toggleChip}
                                style={{
                                    alignSelf: 'end',
                                    opacity:
                                        postVestGrant.grantType === 'ESPP' || postVestGrant.grantType === 'ISO' ? 0.55 : 1,
                                }}
                            >
                                <input
                                    type="checkbox"
                                    disabled={postVestGrant.grantType === 'ESPP' || postVestGrant.grantType === 'ISO'}
                                    checked={
                                        postVestGrant.grantType === 'ESPP' || postVestGrant.grantType === 'ISO'
                                            ? false
                                            : postSellToCover
                                    }
                                    onChange={(e) => setPostSellToCover(e.target.checked)}
                                />
                                <span>Auto Sell-to-Cover</span>
                            </label>
                        </div>
                    )}

                    {postVestError && (
                        <div role="alert" className={`${styles.banner} ${styles.bannerError}`}>
                            {postVestError}
                        </div>
                    )}

                    {isLoadingPreview ? (
                        <div className={styles.emptyState}>Computing atomic ledger preview…</div>
                    ) : postPreview ? (
                        <div className={styles.stack} style={{ gap: '0.6rem' }}>
                            {postPreview.alreadyPosted && (
                                <div className={`${styles.banner} ${styles.bannerWarning}`}>
                                    This tranche is already posted. Re-confirming is a safe no-op.
                                </div>
                            )}
                            {postPreview.plan.activities.map((act) => (
                                <div key={act.importHash} className={styles.ledgerPreviewRow}>
                                    <div>
                                        <div>
                                            <strong className={act.type === 'BUY' ? styles.textSuccess : styles.textWarning}>
                                                {act.type}
                                            </strong>{' '}
                                            {act.quantity} sh {postPreview.plan.symbol} @{' '}
                                            {formatNativeCurrency(act.price, act.currency, 2)}
                                        </div>
                                        <div className={styles.grantMeta}>{act.notes}</div>
                                    </div>
                                    <strong>
                                        {act.type === 'SELL' ? '-' : ''}
                                        {formatNativeCurrency(act.quantity * act.price, act.currency, 0)}
                                    </strong>
                                </div>
                            ))}
                            <div className={`${styles.ledgerPreviewRow} ${styles.ledgerNetRow}`}>
                                <strong>Net Shares Added to Tax Lots</strong>
                                <strong>
                                    {postPreview.plan.netShares} sh (
                                    {formatNativeCurrency(postPreview.plan.netValue, postVestGrant?.currency || 'USD', 0)})
                                </strong>
                            </div>
                            <div className={styles.grantMeta}>
                                Deterministic <code className={styles.inlineCode}>importHash</code>:{' '}
                                <code className={styles.inlineCode}>{postPreview.plan.importHash}</code>
                            </div>
                        </div>
                    ) : null}

                    <div className={styles.dialogFooter}>
                        <button
                            type="button"
                            className={styles.secondaryBtn}
                            onClick={() => postVestDialogRef.current?.close()}
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            className={styles.primaryBtn}
                            disabled={isPostingVest || isLoadingPreview || !postPreview || Boolean(postPreview.alreadyPosted)}
                            onClick={handleConfirmPostVest}
                        >
                            {isPostingVest ? 'Posting…' : postPreview?.alreadyPosted ? 'Already Posted' : 'Confirm Atomic Post'}
                        </button>
                    </div>
                </div>
            </dialog>
        </div>
    );
}
