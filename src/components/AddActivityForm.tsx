/* eslint-disable @typescript-eslint/no-explicit-any */
'use client';

import { useState, useEffect, useRef, useCallback, useId, useMemo } from 'react';
import { FaSpinner } from 'react-icons/fa';
import styles from './AddActivityForm.module.css';
import DateInput from './DateInput';
import { filterSelectableAccounts, type SelectableAccount } from '@/lib/activity-accounts';
import { computeActivityNetAmount } from '@/lib/activities-filters';
import { ACTIVE_QUANTITY_EPSILON, isCashLedgerActivityType, normalizeActivityType } from '@/lib/activity-helpers';
import { formatQuantity } from '@/lib/format';
import {
    canonicalizeSymbolInput,
    parseStrictActivityDate,
    parseStrictNumber,
    requiresExistingHolding,
    resolveHoldingAutofill,
    validateHoldingForActivity,
    type SymbolHoldingsSnapshot,
} from '@/lib/symbol-holdings';

interface SearchResult {
    symbol: string;
    name: string;
    exchange: string;
    type: string;
}

export interface ActivityFormPreset {
    symbol: string;
    symbolName?: string;
    investmentType?: string;
    currency?: string;
    type?: string;
    price?: number;
    lockSymbol?: boolean;
    mode?: 'add' | 'exit-position';
}

interface AddActivityFormProps {
    onSuccess?: () => void;
    initialData?: any;
    preset?: ActivityFormPreset | null;
    onCancel?: () => void;
    accountsRefreshKey?: number;
    inModal?: boolean;
}

interface InvestmentType {
    id: string;
    name: string;
    yahooInvestmentType?: { name: string };
}

function toLocalDateString(d: Date | string): string {
    if (!d) return '';
    if (typeof d === 'string') {
        const trimmed = d.trim();
        if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
            return trimmed.split('T')[0];
        }
        const parsed = new Date(trimmed);
        if (!isNaN(parsed.getTime())) {
            const pad = (n: number) => n.toString().padStart(2, '0');
            return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
        }
        return '';
    }
    if (d instanceof Date && !isNaN(d.getTime())) {
        const pad = (n: number) => n.toString().padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }
    return '';
}

function handleNumericKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (
        !/[0-9.]/.test(e.key) &&
        !['Backspace', 'Delete', 'Tab', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(e.key)
    ) {
        e.preventDefault();
    }
}

export default function AddActivityForm({
    onSuccess,
    initialData,
    preset,
    onCancel,
    accountsRefreshKey,
    inModal = false
}: AddActivityFormProps) {
    const [symbol, setSymbol] = useState('');
    const [symbolName, setSymbolName] = useState('');
    const [results, setResults] = useState<SearchResult[]>([]);
    const [showResults, setShowResults] = useState(false);
    const [searching, setSearching] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [formError, setFormError] = useState<string | null>(null);

    const isSelectionRef = useRef(false);
    const wasEditingRef = useRef(false);
    const wasPresetRef = useRef(false);
    const autocompleteRef = useRef<HTMLDivElement>(null);
    const symbolInputRef = useRef<HTMLInputElement>(null);
    const accountSelectRef = useRef<HTMLSelectElement>(null);
    const quantityInputRef = useRef<HTMLInputElement>(null);
    const priceInputRef = useRef<HTMLInputElement>(null);
    const selectAbortRef = useRef<AbortController | null>(null);
    const autoSelectedForKeyRef = useRef<string | null>(null);
    const lastAutofillKeyRef = useRef<string | null>(null);
    const userEditedQtyRef = useRef(false);

    const resultsListboxId = useId();
    const symbolErrorId = useId();
    const accountErrorId = useId();
    const accountHintId = useId();
    const quantityErrorId = useId();

    const [type, setType] = useState('BUY');
    const [date, setDate] = useState(toLocalDateString(new Date()));
    const [quantity, setQuantity] = useState('');
    const [price, setPrice] = useState('');
    const [fee, setFee] = useState('');
    const [fxRateToUsd, setFxRateToUsd] = useState('');
    const [fxRateDirty, setFxRateDirty] = useState(false);
    const [notes, setNotes] = useState('');
    const [fxToCurrency, setFxToCurrency] = useState('USD');
    const [fxToAmount, setFxToAmount] = useState('');
    const [platformId, setPlatformId] = useState('');
    const [accountId, setAccountId] = useState('');
    const [investmentType, setInvestmentType] = useState('EQUITY');
    const [symbolType, setSymbolType] = useState('');
    const [currency, setCurrency] = useState('CAD');
    const [availableLots, setAvailableLots] = useState<Array<{
        lotId: string;
        ownerName?: string;
        acquiredDate: string;
        remainingQuantity: number;
        unitCostNative: number;
        holdingTerm: string;
        accountId: string | null;
    }>>([]);
    const [lotSelectionMap, setLotSelectionMap] = useState<Record<string, string>>({});

    const [platforms, setPlatforms] = useState<{ id: string; name: string }[]>([]);
    const [accounts, setAccounts] = useState<Array<SelectableAccount & {
        costBasisMethodOverride?: string | null;
        ownerships?: Array<{ owner?: { costBasisMethod?: string | null } }>;
    }>>([]);
    const [investmentTypes, setInvestmentTypes] = useState<InvestmentType[]>([]);
    const [activityTypes, setActivityTypes] = useState<{ id: string; name: string }[]>([]);
    const [users, setUsers] = useState<{ id: string; username: string; name?: string }[]>([]);
    const [isInvestmentTypeLocked, setIsInvestmentTypeLocked] = useState(false);

    const [symbolHoldings, setSymbolHoldings] = useState<{
        symbol: string;
        excludeActivityId: string;
        snapshot: SymbolHoldingsSnapshot;
    } | null>(null);
    const [holdingsLoading, setHoldingsLoading] = useState(false);
    const [holdingsRefreshTick, setHoldingsRefreshTick] = useState(0);
    const [washWarning, setWashWarning] = useState<{
        checkedSymbol: string;
        isHazard: boolean;
        severity: string | null;
        reason: string | null;
        safeRebuyDate: string | null;
        isRegisteredPermanentDenial: boolean;
        suggestedProxies: Array<{ proxySymbol: string; reason: string | null }>;
    } | null>(null);

    useEffect(() => {
        const upperType = type.trim().toUpperCase();
        const cleanSym = symbol.trim().toUpperCase();
        if ((upperType !== 'BUY' && upperType !== 'DRIP') || !cleanSym || !date) {
            return;
        }
        const controller = new AbortController();
        const timer = window.setTimeout(async () => {
            try {
                const res = await fetch('/api/analytics/tax-alpha/check-wash', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    signal: controller.signal,
                    body: JSON.stringify({
                        symbol: cleanSym,
                        date,
                        type: upperType,
                        accountId: accountId || null,
                    }),
                });
                if (!res.ok) return;
                const payload = await res.json();
                if (!controller.signal.aborted) {
                    setWashWarning(payload?.isHazard ? { ...payload, checkedSymbol: cleanSym } : null);
                }
            } catch {
                // Non-blocking check fails soft
            }
        }, 350);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [symbol, date, type, accountId]);

    const isEditingMode = Boolean(initialData);
    const isExitPosition = !initialData && preset?.mode === 'exit-position';
    const isSymbolLocked = Boolean(initialData?.investment || preset?.lockSymbol);
    const currentExcludeId = initialData?.id ? String(initialData.id) : '';

    const fetchAccounts = useCallback(async (signal?: AbortSignal) => {
        try {
            const res = await fetch('/api/accounts?includeInactive=true', { signal });
            const data = await res.json();
            if (!signal?.aborted && Array.isArray(data)) {
                setAccounts(data);
            }
        } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') return;
            console.error('Failed to fetch accounts', error);
        }
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        Promise.allSettled([
            fetch('/api/platforms', { signal: controller.signal }).then((res) => res.json()),
            fetch('/api/accounts?includeInactive=true', { signal: controller.signal }).then((res) => res.json()),
            fetch('/api/settings/investment-types', { signal: controller.signal }).then((res) => res.json()),
            fetch('/api/settings/activity-types', { signal: controller.signal }).then((res) => res.json()),
            fetch('/api/users', { signal: controller.signal }).then((res) => res.json())
        ]).then((settled) => {
            if (controller.signal.aborted) return;
            const [platformsRes, accountsRes, invTypesRes, actTypesRes, usersRes] = settled;

            if (platformsRes.status === 'fulfilled' && Array.isArray(platformsRes.value)) {
                setPlatforms(platformsRes.value);
            }
            if (accountsRes.status === 'fulfilled' && Array.isArray(accountsRes.value)) {
                setAccounts(accountsRes.value);
            }
            if (invTypesRes.status === 'fulfilled' && Array.isArray(invTypesRes.value)) {
                setInvestmentTypes(invTypesRes.value);
            }
            if (actTypesRes.status === 'fulfilled' && Array.isArray(actTypesRes.value)) {
                setActivityTypes(actTypesRes.value);
            }
            if (usersRes.status === 'fulfilled' && Array.isArray(usersRes.value)) {
                setUsers(usersRes.value);
            }
        });

        return () => {
            controller.abort();
            selectAbortRef.current?.abort();
        };
    }, []);

    useEffect(() => {
        if (!accountsRefreshKey) return;
        const controller = new AbortController();
        void fetchAccounts(controller.signal);
        return () => controller.abort();
    }, [accountsRefreshKey, fetchAccounts]);

    useEffect(() => {
        const handleOutside = (event: MouseEvent) => {
            if (autocompleteRef.current && !autocompleteRef.current.contains(event.target as Node)) {
                setShowResults(false);
            }
        };
        document.addEventListener('mousedown', handleOutside);
        return () => document.removeEventListener('mousedown', handleOutside);
    }, []);

    useEffect(() => {
        selectAbortRef.current?.abort();
        setFormError(null);
        setSymbolHoldings(null);
        autoSelectedForKeyRef.current = null;
        lastAutofillKeyRef.current = null;
        userEditedQtyRef.current = false;

        if (initialData) {
            wasEditingRef.current = true;
            wasPresetRef.current = false;
            setSymbol(initialData.investment?.symbol || '');
            setSymbolName(initialData.investment?.name || '');
            setSymbolType(initialData.investment?.type || '');
            setInvestmentType(initialData.investment?.type || 'EQUITY');
            setCurrency(initialData.currency || initialData.investment?.currencyCode || 'CAD');

            setType(initialData.type);
            setDate(toLocalDateString(initialData.date));
            setQuantity(initialData.quantity.toString());
            setPrice(initialData.price.toString());
            setFee(initialData.fee ? initialData.fee.toString() : '');
            setFxRateToUsd(
                typeof initialData.fxRateToUsd === 'number' && initialData.fxRateToUsd > 0
                    ? initialData.fxRateToUsd.toString()
                    : ''
            );
            setFxRateDirty(false);
            setNotes(typeof initialData.notes === 'string' ? initialData.notes : '');
            const initMeta = initialData.meta && typeof initialData.meta === 'object' ? initialData.meta : null;
            setFxToCurrency(typeof initMeta?.toCurrency === 'string' ? initMeta.toCurrency : 'USD');
            setFxToAmount(initMeta?.toAmount ? String(initMeta.toAmount) : '');
            if (Array.isArray(initialData.lotSelection)) {
                const map: Record<string, string> = {};
                for (const entry of initialData.lotSelection) {
                    if (entry && typeof entry.lotId === 'string' && entry.quantity > 0) {
                        map[entry.lotId] = String(entry.quantity);
                    }
                }
                setLotSelectionMap(map);
            } else {
                setLotSelectionMap({});
            }
            setIsInvestmentTypeLocked(Boolean(initialData.investment));

            if (initialData.account) {
                setAccountId(initialData.account.id);
                if (initialData.platform) {
                    setPlatformId(initialData.platform.id);
                } else if (initialData.account.platformId) {
                    setPlatformId(initialData.account.platformId);
                }
            } else if (initialData.platform) {
                setPlatformId(initialData.platform.id);
                setAccountId('');
            } else {
                setAccountId('');
                setPlatformId('');
            }
            return;
        }

        if (preset) {
            const controller = new AbortController();
            wasEditingRef.current = false;
            wasPresetRef.current = true;
            isSelectionRef.current = true;

            setSymbol(preset.symbol);
            setSymbolName(preset.symbolName || '');
            setSymbolType('');
            setCurrency(preset.currency || 'CAD');
            setType(preset.mode === 'exit-position' ? 'SELL' : preset.type || 'BUY');
            setDate(toLocalDateString(new Date()));
            setQuantity('');
            setPrice(preset.price !== undefined && preset.price > 0 ? preset.price.toString() : '');
            setFee('');
            setFxRateToUsd('');
            setFxRateDirty(false);
            setNotes('');
            setFxToCurrency('USD');
            setFxToAmount('');
            setLotSelectionMap({});
            setPlatformId('');
            setAccountId('');
            setResults([]);
            setShowResults(false);

            if (preset.investmentType) {
                setInvestmentType(preset.investmentType);
                setIsInvestmentTypeLocked(true);
            } else {
                setIsInvestmentTypeLocked(false);
                fetch(`/api/investments?symbol=${encodeURIComponent(preset.symbol)}`, {
                    signal: controller.signal,
                })
                    .then((res) => res.json())
                    .then((existingInvestments) => {
                        if (controller.signal.aborted) return;
                        if (Array.isArray(existingInvestments) && existingInvestments.length > 0) {
                            const existingType = existingInvestments[0].type;
                            if (existingType) {
                                setInvestmentType(existingType);
                                setIsInvestmentTypeLocked(true);
                            }
                        }
                    })
                    .catch((err) => {
                        if (err instanceof DOMException && err.name === 'AbortError') return;
                        console.error('Failed to resolve preset investment type', err);
                    });
            }

            if (preset.price === undefined || !preset.currency) {
                fetch(`/api/market-data?symbol=${encodeURIComponent(preset.symbol)}`, {
                    signal: controller.signal,
                })
                    .then((res) => res.json())
                    .then((data) => {
                        if (controller.signal.aborted) return;
                        if (!preset.currency && data.currency) {
                            setCurrency(data.currency);
                        }
                        if (preset.price === undefined && data.price) {
                            setPrice(data.price.toString());
                        }
                    })
                    .catch((err) => {
                        if (err instanceof DOMException && err.name === 'AbortError') return;
                        console.error('Failed to fetch preset market data', err);
                    });
            }

            return () => controller.abort();
        }

        if (wasEditingRef.current || wasPresetRef.current) {
            wasEditingRef.current = false;
            wasPresetRef.current = false;
            setSymbol('');
            setSymbolName('');
            setSymbolType('');
            setInvestmentType('EQUITY');
            setCurrency('CAD');
            setType('BUY');
            setDate(toLocalDateString(new Date()));
            setQuantity('');
            setPrice('');
            setFee('');
            setFxRateToUsd('');
            setFxRateDirty(false);
            setNotes('');
            setFxToCurrency('USD');
            setFxToAmount('');
            setLotSelectionMap({});
            setPlatformId('');
            setAccountId('');
            setIsInvestmentTypeLocked(false);
            setResults([]);
            setShowResults(false);
        }
    }, [initialData, preset]);

    const handleSelectSymbol = async (result: SearchResult) => {
        selectAbortRef.current?.abort();
        const controller = new AbortController();
        selectAbortRef.current = controller;

        isSelectionRef.current = true;
        autoSelectedForKeyRef.current = null;
        lastAutofillKeyRef.current = null;
        userEditedQtyRef.current = false;
        setSymbol(result.symbol);
        setSymbolName(result.name);
        setSymbolType(result.type);
        setFormError(null);
        setShowResults(false);

        const [invRes, marketRes] = await Promise.allSettled([
            fetch(`/api/investments?symbol=${encodeURIComponent(result.symbol)}`, {
                signal: controller.signal,
            }).then((res) => res.json()),
            fetch(`/api/market-data?symbol=${encodeURIComponent(result.symbol)}`, {
                signal: controller.signal,
            }).then((res) => res.json()),
        ]);

        if (controller.signal.aborted) return;

        if (invRes.status === 'fulfilled') {
            const existingInvestments = invRes.value;
            if (Array.isArray(existingInvestments) && existingInvestments.length > 0) {
                const existingType = existingInvestments[0].type;
                if (existingType) {
                    setInvestmentType(existingType);
                    setIsInvestmentTypeLocked(true);
                }
            } else {
                setIsInvestmentTypeLocked(false);
                const yahooType = result.type.toUpperCase();
                const matchedType = investmentTypes.find(
                    (it) => it.yahooInvestmentType?.name === yahooType
                );

                if (matchedType) {
                    setInvestmentType(matchedType.name);
                } else if (yahooType === 'EQUITY' || yahooType === 'ETF' || yahooType === 'MUTUALFUND') {
                    const stockType = investmentTypes.find((t) => t.name === 'Stock' || t.name === 'Equity');
                    if (stockType) setInvestmentType(stockType.name);
                }
            }
        } else if (!(invRes.reason instanceof DOMException && invRes.reason.name === 'AbortError')) {
            console.error('Failed to check existing investment', invRes.reason);
            setIsInvestmentTypeLocked(false);
        }

        if (marketRes.status === 'fulfilled') {
            const data = marketRes.value;
            if (data?.currency) {
                setCurrency(data.currency);
            }
            if (data?.price) {
                setPrice(data.price.toString());
            }
        } else if (!(marketRes.reason instanceof DOMException && marketRes.reason.name === 'AbortError')) {
            console.error('Failed to fetch currency/price', marketRes.reason);
        }
    };

    useEffect(() => {
        if (initialData || preset?.lockSymbol) {
            isSelectionRef.current = false;
            return;
        }

        const controller = new AbortController();
        const delayDebounceFn = setTimeout(async () => {
            if (symbol.length > 1 && !isSelectionRef.current) {
                setSearching(true);
                try {
                    const res = await fetch(`/api/search?q=${encodeURIComponent(symbol)}`, {
                        signal: controller.signal,
                    });
                    const data = await res.json();
                    if (!controller.signal.aborted) {
                        setResults(Array.isArray(data) ? data : []);
                        setShowResults(true);
                    }
                } catch (error) {
                    if (!(error instanceof DOMException && error.name === 'AbortError')) {
                        console.error('Search failed', error);
                    }
                } finally {
                    if (!controller.signal.aborted) {
                        setSearching(false);
                    }
                }
            } else if (symbol.length <= 1) {
                setResults([]);
                setShowResults(false);
            }
            isSelectionRef.current = false;
        }, 300);

        return () => {
            clearTimeout(delayDebounceFn);
            controller.abort();
        };
    }, [symbol, initialData, preset?.lockSymbol]);

    const canonicalSymbol = useMemo(() => canonicalizeSymbolInput(symbol), [symbol]);
    const presetCanonicalSymbol = useMemo(
        () => (preset?.symbol ? canonicalizeSymbolInput(preset.symbol) : ''),
        [preset?.symbol]
    );

    // Race-safe per-symbol & per-account holdings lookup
    useEffect(() => {
        if (!canonicalSymbol) {
            setSymbolHoldings(null);
            setHoldingsLoading(false);
            return;
        }

        const controller = new AbortController();
        const immediate = Boolean(
            isEditingMode ||
            (presetCanonicalSymbol && presetCanonicalSymbol === canonicalSymbol) ||
            isSelectionRef.current
        );
        const delayMs = immediate ? 0 : 350;

        setHoldingsLoading(true);
        const timer = setTimeout(async () => {
            try {
                const excludeParam = currentExcludeId
                    ? `&excludeActivityId=${encodeURIComponent(currentExcludeId)}`
                    : '';
                const res = await fetch(
                    `/api/holdings?symbol=${encodeURIComponent(canonicalSymbol)}${excludeParam}`,
                    { cache: 'no-store', signal: controller.signal }
                );
                if (!res.ok) {
                    if (!controller.signal.aborted) {
                        setSymbolHoldings(null);
                    }
                    return;
                }
                const data = await res.json();
                if (controller.signal.aborted) return;
                setSymbolHoldings({
                    symbol: canonicalSymbol,
                    excludeActivityId: currentExcludeId,
                    snapshot: {
                        quantity: Number(data.quantity) || 0,
                        byAccount: Array.isArray(data.byAccount) ? data.byAccount : [],
                        unassignedQuantity: Number(data.unassignedQuantity) || 0,
                    },
                });
            } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                console.error('Failed to fetch holdings', err);
                if (!controller.signal.aborted) {
                    setSymbolHoldings(null);
                }
            } finally {
                if (!controller.signal.aborted) {
                    setHoldingsLoading(false);
                }
            }
        }, delayMs);

        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [canonicalSymbol, presetCanonicalSymbol, isEditingMode, currentExcludeId, holdingsRefreshTick]);

    const activeHoldings =
        symbolHoldings &&
        symbolHoldings.symbol === canonicalSymbol &&
        symbolHoldings.excludeActivityId === currentExcludeId
            ? symbolHoldings.snapshot
            : null;

    const selectableAccounts = useMemo(() => {
        const base = filterSelectableAccounts(
            accounts,
            currency,
            initialData?.account?.id ?? initialData?.accountId
        );
        if (
            !requiresExistingHolding(type) ||
            !activeHoldings ||
            activeHoldings.byAccount.length === 0
        ) {
            return base;
        }
        const baseIds = new Set(base.map((a) => a.id));
        const heldIds = new Set(activeHoldings.byAccount.map((h) => h.accountId));
        const extraHeldAccounts = accounts.filter(
            (a) => !baseIds.has(a.id) && heldIds.has(a.id) && a.isActive !== false
        );
        return extraHeldAccounts.length > 0 ? [...base, ...extraHeldAccounts] : base;
    }, [accounts, currency, initialData, type, activeHoldings]);

    // Clear stale account selection if currency changed and selected account is no longer selectable
    useEffect(() => {
        if (initialData || !accountId || accounts.length === 0) return;
        if (!selectableAccounts.some((a) => a.id === accountId)) {
            setAccountId('');
            setPlatformId('');
            autoSelectedForKeyRef.current = null;
            lastAutofillKeyRef.current = null;
        }
    }, [initialData, accountId, accounts.length, selectableAccounts]);

    const normalizedType = normalizeActivityType(type);
    const autoSelectKey = `${canonicalSymbol}:${normalizedType}:${currency}`;

    const autofill = useMemo(
        () =>
            resolveHoldingAutofill({
                type,
                accountId,
                holdings: activeHoldings,
                selectableAccounts,
                allowAccountAutoSelect:
                    !initialData && autoSelectedForKeyRef.current !== autoSelectKey,
            }),
        [type, accountId, activeHoldings, selectableAccounts, initialData, autoSelectKey]
    );

    useEffect(() => {
        if (initialData) return;

        if (!requiresExistingHolding(type)) {
            autoSelectedForKeyRef.current = null;
            if (!userEditedQtyRef.current && lastAutofillKeyRef.current !== null) {
                setQuantity('');
            }
            lastAutofillKeyRef.current = null;
            return;
        }

        if (!activeHoldings) return;

        if (autofill.autoSelectAccount) {
            autoSelectedForKeyRef.current = autoSelectKey;
            setAccountId(autofill.autoSelectAccount.accountId);
            setPlatformId(autofill.autoSelectAccount.platformId);
        }

        const effectiveAccountId = autofill.autoSelectAccount?.accountId || accountId;
        const fillKey = `${canonicalSymbol}:${normalizedType}:${effectiveAccountId}`;

        if (autofill.suggestedQuantity !== null) {
            if (!userEditedQtyRef.current && lastAutofillKeyRef.current !== fillKey) {
                lastAutofillKeyRef.current = fillKey;
                setQuantity(autofill.suggestedQuantity);
            }
        } else if (
            normalizedType === 'DRIP' ||
            (effectiveAccountId && (normalizedType === 'SELL' || normalizedType === 'DIVIDEND'))
        ) {
            if (!userEditedQtyRef.current && lastAutofillKeyRef.current !== null && lastAutofillKeyRef.current !== fillKey) {
                setQuantity('');
            }
            if (lastAutofillKeyRef.current !== null) {
                lastAutofillKeyRef.current = normalizedType === 'DRIP' ? null : fillKey;
            }
        }
    }, [
        initialData,
        type,
        normalizedType,
        canonicalSymbol,
        accountId,
        activeHoldings,
        autofill,
        autoSelectKey,
    ]);

    const initialAccountId = initialData?.account?.id ?? initialData?.accountId ?? '';
    const shouldValidateHolding =
        Boolean(canonicalSymbol) &&
        requiresExistingHolding(type) &&
        (!initialData ||
            normalizedType === 'SELL' ||
            normalizeActivityType(initialData.type) !== normalizedType ||
            initialAccountId !== accountId);

    const parsedQtyStrict = parseStrictNumber(quantity);

    const holdingValidation = useMemo(() => {
        if (!shouldValidateHolding || !activeHoldings) return null;
        const candidateQty =
            normalizedType === 'SELL' &&
            quantity.trim() !== '' &&
            parsedQtyStrict !== null &&
            parsedQtyStrict > 0
                ? parsedQtyStrict
                : undefined;
        if (activeHoldings.quantity <= ACTIVE_QUANTITY_EPSILON || Boolean(accountId)) {
            return validateHoldingForActivity({
                symbol: canonicalSymbol,
                type,
                accountId: accountId || null,
                holdings: activeHoldings,
                quantity: candidateQty,
            });
        }
        return null;
    }, [
        shouldValidateHolding,
        activeHoldings,
        accountId,
        canonicalSymbol,
        type,
        normalizedType,
        quantity,
        parsedQtyStrict,
    ]);

    const heldQtyByAccountMap = useMemo(() => {
        const map = new Map<string, number>();
        if (activeHoldings) {
            for (const entry of activeHoldings.byAccount) {
                map.set(entry.accountId, entry.quantity);
            }
        }
        return map;
    }, [activeHoldings]);

    const selectedAccountMeta = useMemo(
        () => accounts.find((a) => a.id === accountId) || null,
        [accounts, accountId]
    );
    const isSpecIdAccount = useMemo(() => {
        if (!selectedAccountMeta) return false;
        if (selectedAccountMeta.costBasisMethodOverride === 'SPEC_ID') return true;
        return Boolean(selectedAccountMeta.ownerships?.some((o) => o.owner?.costBasisMethod === 'SPEC_ID'));
    }, [selectedAccountMeta]);
    const isPureCashType = isCashLedgerActivityType(normalizedType);
    const isPureCashSubmit = isPureCashType && !canonicalSymbol;
    const showSpecIdSelector = normalizedType === 'SELL' && isSpecIdAccount && Boolean(canonicalSymbol) && Boolean(accountId);
    const displayedLots = useMemo(
        () => (showSpecIdSelector ? availableLots.filter((l) => l.accountId === accountId) : []),
        [showSpecIdSelector, availableLots, accountId]
    );

    useEffect(() => {
        if (!showSpecIdSelector) {
            return;
        }
        const controller = new AbortController();
        fetch(`/api/analysis/${encodeURIComponent(canonicalSymbol)}?currency=${encodeURIComponent(currency)}`, {
            signal: controller.signal,
            cache: 'no-store',
        })
            .then((res) => (res.ok ? res.json() : null))
            .then((payload) => {
                if (controller.signal.aborted || !payload || !Array.isArray(payload.openLots)) return;
                setAvailableLots(payload.openLots.filter((l: any) => l.accountId === accountId));
            })
            .catch(() => {
                if (!controller.signal.aborted) setAvailableLots([]);
            });
        return () => controller.abort();
    }, [showSpecIdSelector, canonicalSymbol, currency, accountId]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setFormError(null);

        if (!isPureCashSubmit && !canonicalSymbol) {
            setFormError(
                isPureCashType
                    ? 'Please enter execution details.'
                    : 'Please enter a valid symbol.'
            );
            if (!isSymbolLocked) symbolInputRef.current?.focus();
            return;
        }

        if (!isPureCashSubmit && shouldValidateHolding) {
            let snapshotToCheck = activeHoldings;
            if (!snapshotToCheck || holdingsLoading) {
                try {
                    const excludeParam = currentExcludeId
                        ? `&excludeActivityId=${encodeURIComponent(currentExcludeId)}`
                        : '';
                    const holdingsRes = await fetch(
                        `/api/holdings?symbol=${encodeURIComponent(canonicalSymbol)}${excludeParam}`,
                        { cache: 'no-store' }
                    );
                    if (!holdingsRes.ok) {
                        setFormError(
                            'Unable to verify current holdings for this symbol. Please try again.'
                        );
                        return;
                    }
                    const holdingsData = await holdingsRes.json();
                    snapshotToCheck = {
                        quantity: Number(holdingsData.quantity) || 0,
                        byAccount: Array.isArray(holdingsData.byAccount)
                            ? holdingsData.byAccount
                            : [],
                        unassignedQuantity: Number(holdingsData.unassignedQuantity) || 0,
                    };
                    setSymbolHoldings({
                        symbol: canonicalSymbol,
                        excludeActivityId: currentExcludeId,
                        snapshot: snapshotToCheck,
                    });
                } catch {
                    setFormError(
                        'Unable to verify current holdings for this symbol. Please try again.'
                    );
                    return;
                }
            }

            const candidateQty =
                normalizedType === 'SELL' &&
                quantity.trim() !== '' &&
                parsedQtyStrict !== null &&
                parsedQtyStrict > 0
                    ? parsedQtyStrict
                    : undefined;

            const validation = validateHoldingForActivity({
                symbol: canonicalSymbol,
                type,
                accountId: accountId || null,
                holdings: snapshotToCheck,
                quantity: candidateQty,
            });

            if (!validation.valid) {
                setFormError(
                    validation.message || 'This symbol is not held in the selected account.'
                );
                if (validation.code === 'NOT_HELD_IN_ACCOUNT') {
                    accountSelectRef.current?.focus();
                } else if (validation.code === 'EXCEEDS_HELD_QUANTITY') {
                    quantityInputRef.current?.focus();
                } else if (!isSymbolLocked) {
                    symbolInputRef.current?.focus();
                }
                return;
            }
        }

        if (!platformId) {
            setFormError('Please select an account (which automatically links the platform).');
            accountSelectRef.current?.focus();
            return;
        }

        const validatedDate = parseStrictActivityDate(date);
        if (!validatedDate) {
            setFormError('Please enter a valid transaction date.');
            document.getElementById('activity-date')?.focus();
            return;
        }

        const validatedQty = parseStrictNumber(quantity);
        if (validatedQty === null || validatedQty <= 0) {
            setFormError('Please enter a quantity greater than 0.');
            quantityInputRef.current?.focus();
            return;
        }

        const validatedPrice = parseStrictNumber(price);
        if (validatedPrice === null || validatedPrice < 0) {
            setFormError('Please enter a valid non-negative price.');
            priceInputRef.current?.focus();
            return;
        }

        const validatedFee = fee.trim() === '' ? 0 : parseStrictNumber(fee);
        if (validatedFee === null || validatedFee < 0) {
            setFormError('Please enter a valid non-negative fee.');
            return;
        }

        let parsedFxToUsd: number | undefined;
        if (fxRateToUsd.trim() !== '') {
            const fxNum = parseStrictNumber(fxRateToUsd);
            if (fxNum === null || fxNum <= 0) {
                setFormError('Trade FX Rate must be a positive number.');
                return;
            }
            parsedFxToUsd = fxNum;
        }

        let fxMeta: Record<string, unknown> | undefined;
        if (normalizedType === 'FX_CONVERSION' && (fxToAmount.trim() !== '' || fxToCurrency.trim() !== '')) {
            const amt = parseStrictNumber(fxToAmount);
            if (amt === null || amt <= 0 || !fxToCurrency.trim()) {
                setFormError('FX Conversion requires a destination currency and positive destination amount.');
                return;
            }
            fxMeta = { toCurrency: fxToCurrency.trim().toUpperCase(), toAmount: amt };
        }

        const lotSelection = showSpecIdSelector
            ? Object.entries(lotSelectionMap)
                  .map(([lotId, qtyStr]) => ({ lotId, quantity: Number(qtyStr) }))
                  .filter((entry) => entry.lotId && Number.isFinite(entry.quantity) && entry.quantity > 0)
            : undefined;
        if (lotSelection && lotSelection.length > 0) {
            const selectedTotal = lotSelection.reduce((sum, entry) => sum + entry.quantity, 0);
            if (selectedTotal > validatedQty + 1e-7) {
                setFormError('Selected lot quantities cannot exceed the sell quantity.');
                return;
            }
        }

        setSubmitting(true);
        try {
            const url = initialData ? `/api/activities/${initialData.id}` : '/api/activities';
            const method = initialData ? 'PUT' : 'POST';
            const isEdit = Boolean(initialData);

            const res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    symbol: isPureCashSubmit ? undefined : canonicalSymbol,
                    name: isPureCashSubmit ? undefined : symbolName,
                    type: normalizedType,
                    date,
                    quantity,
                    price,
                    fee,
                    platformId,
                    accountId,
                    investmentType: isPureCashSubmit ? undefined : investmentType,
                    currency,
                    ...(!isEdit || fxRateDirty
                        ? parsedFxToUsd !== undefined
                            ? { fxRateToUsd: parsedFxToUsd, fxRateSource: 'MANUAL' }
                            : isEdit
                              ? { fxRateToUsd: null, fxRateSource: null }
                              : {}
                        : {}),
                    ...(notes.trim() ? { notes: notes.trim() } : isEdit ? { notes: null } : {}),
                    ...(lotSelection && lotSelection.length > 0
                        ? { lotSelection }
                        : isEdit && showSpecIdSelector
                          ? { lotSelection: null }
                          : {}),
                    ...(fxMeta ? { meta: fxMeta } : isEdit && normalizedType === 'FX_CONVERSION' ? { meta: null } : {}),
                })
            });

            if (res.ok) {
                if (!initialData) {
                    autoSelectedForKeyRef.current = null;
                    lastAutofillKeyRef.current = null;
                    userEditedQtyRef.current = false;
                    setFxRateToUsd('');
                    setFxRateDirty(false);
                    setNotes('');
                    setFxToAmount('');
                    setLotSelectionMap({});
                    if (preset?.lockSymbol) {
                        setQuantity('');
                        setFee('');
                        setHoldingsRefreshTick((t) => t + 1);
                    } else {
                        setSymbol('');
                        setSymbolName('');
                        setSymbolType('');
                        setQuantity('');
                        setPrice('');
                        setFee('');
                        setInvestmentType('EQUITY');
                        setCurrency('CAD');
                        setIsInvestmentTypeLocked(false);
                    }
                }
                if (onSuccess) onSuccess();
            } else {
                const errJson = await res.json().catch(() => ({}));
                setFormError(errJson.error || 'Failed to save activity. Please check your entries.');
            }
        } catch (error) {
            console.error('Submit failed', error);
            setFormError('Unable to reach server. Please try again.');
        } finally {
            setSubmitting(false);
        }
    };

    const isSplit = normalizedType === 'STOCK_SPLIT' || normalizedType === 'SPLIT';
    const isRoc = normalizedType === 'RETURN_OF_CAPITAL';
    const isPhantom = normalizedType === 'PHANTOM_DIST';
    const quantityLabel = isSplit ? 'Split Ratio' : isPureCashSubmit ? 'Amount / Units' : 'Quantity';
    const priceLabel =
        normalizedType === 'DIVIDEND'
            ? 'Dividend / Unit'
            : isRoc
                ? 'ROC / Unit'
                : isPhantom
                    ? 'Phantom Dist / Unit'
                    : isSplit
                        ? 'Price / Unit (0 for split)'
                        : isPureCashSubmit
                            ? 'Multiplier / Unit Value'
                            : 'Price / Unit';

    const parsedQty = parseFloat(quantity || '0') || 0;
    const parsedPrice = parseFloat(price || '0') || 0;
    const parsedFee = parseFloat(fee || '0') || 0;
    const netAmount = computeActivityNetAmount({
        type: normalizedType,
        quantity: parsedQty,
        price: parsedPrice,
        fee: parsedFee
    });

    const liveHoldingError =
        holdingValidation && !holdingValidation.valid ? holdingValidation.message || null : null;
    const displayedBannerError = formError || liveHoldingError;
    const isSymbolPortfolioInvalid =
        holdingValidation?.code === 'NOT_HELD_IN_PORTFOLIO';
    const isAccountHoldingInvalid =
        holdingValidation?.code === 'NOT_HELD_IN_ACCOUNT';
    const isQuantityExceeded =
        holdingValidation?.code === 'EXCEEDS_HELD_QUANTITY';
    const showMultiAccountHint =
        shouldValidateHolding &&
        Boolean(activeHoldings) &&
        autofill.heldSelectableAccounts.length > 1 &&
        !accountId &&
        !isAccountHoldingInvalid;
    const showInactiveOrUnassignedNotice =
        shouldValidateHolding &&
        Boolean(activeHoldings) &&
        activeHoldings!.quantity > ACTIVE_QUANTITY_EPSILON &&
        autofill.heldSelectableAccounts.length === 0 &&
        !accountId &&
        !isAccountHoldingInvalid;

    const submitLabel = initialData
        ? 'Update Activity'
        : isExitPosition
            ? 'Record Sell Activity'
            : 'Add Activity';

    const formContent = (
        <>
            {displayedBannerError && (
                <div className={styles.errorBanner} role="alert">
                    {displayedBannerError}
                </div>
            )}

            <div className={styles.sectionBlock}>
                <h3 className={styles.sectionTitle}>Security &amp; Classification</h3>
                <div className={styles.gridTwo}>
                    <div className={`${styles.field} ${styles.fieldFull}`}>
                        <label htmlFor="activity-symbol" className={styles.fieldLabel}>
                            <span>Symbol</span>
                            {searching && <span className={styles.labelHint}>Searching...</span>}
                        </label>
                        <div className={styles.autocomplete} ref={autocompleteRef}>
                            <input
                                ref={symbolInputRef}
                                type="text"
                                id="activity-symbol"
                                value={symbol}
                                onChange={(e) => {
                                    setSymbol(e.target.value);
                                    setFormError(null);
                                    autoSelectedForKeyRef.current = null;
                                    lastAutofillKeyRef.current = null;
                                    userEditedQtyRef.current = false;
                                }}
                                className={`${styles.input} ${isSymbolLocked ? styles.readOnly : ''} ${
                                    isSymbolPortfolioInvalid ? styles.inputInvalid : ''
                                }`}
                                placeholder="Search symbol, MF, or ULIP (e.g. AAPL, VFV.TO, UTI Nifty 50)"
                                autoComplete="off"
                                autoCorrect="off"
                                autoCapitalize="none"
                                spellCheck={false}
                                role="combobox"
                                aria-autocomplete="list"
                                aria-expanded={showResults && results.length > 0}
                                aria-controls={resultsListboxId}
                                aria-invalid={isSymbolPortfolioInvalid ? 'true' : 'false'}
                                aria-describedby={isSymbolPortfolioInvalid ? symbolErrorId : undefined}
                                required={!isPureCashType}
                                disabled={isSymbolLocked}
                            />
                            {showResults && results.length > 0 && (
                                <ul
                                    id={resultsListboxId}
                                    className={styles.results}
                                    role="listbox"
                                    aria-label="Symbol suggestions"
                                >
                                    {results.map((result) => (
                                        <li key={result.symbol} role="none">
                                            <button
                                                type="button"
                                                role="option"
                                                aria-selected={symbol.toUpperCase() === result.symbol.toUpperCase()}
                                                onClick={() => handleSelectSymbol(result)}
                                                className={styles.resultItem}
                                            >
                                                <span className={styles.resultSymbol}>{result.symbol}</span>
                                                <span className={styles.resultName}>{result.name}</span>
                                                <span className={styles.resultExchange}>{result.exchange}</span>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                        {isSymbolPortfolioInvalid && holdingValidation?.message && (
                            <p id={symbolErrorId} className={styles.fieldError}>
                                {holdingValidation.message}
                            </p>
                        )}
                    </div>

                    <div className={`${styles.field} ${styles.fieldFull}`}>
                        <label htmlFor="activity-symbol-type" className={styles.fieldLabel}>
                            <span>Security Name / Class</span>
                        </label>
                        <input
                            type="text"
                            id="activity-symbol-type"
                            value={symbolName ? `${symbolName}${symbolType ? ` (${symbolType})` : ''}` : symbolType}
                            readOnly
                            className={`${styles.input} ${styles.readOnly}`}
                            placeholder="Auto-filled on selection"
                        />
                    </div>

                    <div className={styles.field}>
                        <label htmlFor="activity-investment-type" className={styles.fieldLabel}>
                            <span>Investment Type</span>
                            {isInvestmentTypeLocked && <span className={styles.labelHint}>Locked to symbol</span>}
                        </label>
                        <select
                            id="activity-investment-type"
                            value={investmentType}
                            onChange={(e) => setInvestmentType(e.target.value)}
                            className={`${styles.select} ${isInvestmentTypeLocked ? styles.readOnly : ''}`}
                            disabled={isInvestmentTypeLocked}
                        >
                            {investmentTypes.map((invType) => (
                                <option key={invType.id} value={invType.name}>
                                    {invType.name}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className={styles.field}>
                        <label htmlFor="activity-currency" className={styles.fieldLabel}>
                            <span>Currency</span>
                        </label>
                        {isPureCashSubmit ? (
                            <select
                                id="activity-currency"
                                value={currency}
                                onChange={(e) => setCurrency(e.target.value)}
                                className={styles.select}
                            >
                                {Array.from(
                                    new Set([
                                        'CAD',
                                        'USD',
                                        'INR',
                                        'EUR',
                                        'GBP',
                                        ...accounts
                                            .map((a) => String(a.currency || '').trim().toUpperCase())
                                            .filter(Boolean),
                                    ])
                                ).map((code) => (
                                    <option key={code} value={code}>
                                        {code}
                                    </option>
                                ))}
                            </select>
                        ) : (
                            <input
                                type="text"
                                id="activity-currency"
                                value={currency}
                                readOnly
                                className={`${styles.input} ${styles.readOnly}`}
                            />
                        )}
                    </div>
                </div>
            </div>

            <div className={styles.sectionBlock}>
                <h3 className={styles.sectionTitle}>Transaction &amp; Account</h3>
                <div className={styles.gridTwo}>
                    <div className={styles.field}>
                        <label htmlFor="activity-type" className={styles.fieldLabel}>
                            <span>Activity Type</span>
                            {isExitPosition && <span className={styles.labelHint}>Locked to SELL</span>}
                        </label>
                        <select
                            id="activity-type"
                            value={type}
                            onChange={(e) => {
                                const nextType = e.target.value;
                                const nextNorm = normalizeActivityType(nextType);
                                if (nextNorm === 'SELL' || nextNorm === 'DIVIDEND') {
                                    userEditedQtyRef.current = false;
                                }
                                setType(nextType);
                                setFormError(null);
                            }}
                            className={`${styles.select} ${isExitPosition ? styles.readOnly : ''}`}
                            disabled={isExitPosition}
                        >
                            {Array.from(
                                new Set([
                                    ...activityTypes.map((t) => t.name),
                                    'RETURN_OF_CAPITAL',
                                    'PHANTOM_DIST',
                                    'DEPOSIT',
                                    'WITHDRAWAL',
                                    'INTEREST',
                                    'ACCOUNT_FEE',
                                    'TAX_WITHHELD',
                                    'FX_CONVERSION',
                                ])
                            ).map((typeName) => (
                                <option key={typeName} value={typeName}>
                                    {typeName}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className={styles.field}>
                        <DateInput
                            label="Date"
                            id="activity-date"
                            value={date}
                            onChange={(val) => {
                                setDate(val);
                                setFormError(null);
                            }}
                            required
                        />
                    </div>

                    <div className={styles.field}>
                        <label htmlFor="activity-account" className={styles.fieldLabel}>
                            <span>Account</span>
                        </label>
                        <select
                            ref={accountSelectRef}
                            id="activity-account"
                            value={accountId}
                            onChange={(e) => {
                                const newAccountId = e.target.value;
                                userEditedQtyRef.current = false;
                                setAccountId(newAccountId);
                                setFormError(null);
                                const account = accounts.find((a) => a.id === newAccountId);
                                if (account) {
                                    setPlatformId(account.platformId);
                                } else {
                                    setPlatformId('');
                                }
                            }}
                            className={`${styles.select} ${
                                isAccountHoldingInvalid ? styles.inputInvalid : ''
                            }`}
                            aria-invalid={isAccountHoldingInvalid ? 'true' : 'false'}
                            aria-describedby={
                                isAccountHoldingInvalid
                                    ? accountErrorId
                                    : showMultiAccountHint || showInactiveOrUnassignedNotice
                                        ? accountHintId
                                        : undefined
                            }
                            required
                        >
                            <option value="">Select Account</option>
                            {selectableAccounts.map((a) => {
                                const user = users.find((u) => u.username === a.name);
                                const displayName = user?.name || a.name;
                                const platform = platforms.find((p) => p.id === a.platformId);
                                const platformName = platform?.name || '';
                                const baseLabel = platformName
                                    ? `${displayName} - ${a.type} - ${platformName}`
                                    : `${displayName} - ${a.type}`;
                                const heldQty = shouldValidateHolding
                                    ? heldQtyByAccountMap.get(a.id) ?? 0
                                    : 0;
                                const label =
                                    heldQty > ACTIVE_QUANTITY_EPSILON
                                        ? `${baseLabel} (${formatQuantity(heldQty)} sh held)`
                                        : baseLabel;
                                return (
                                    <option key={a.id} value={a.id}>
                                        {label}
                                    </option>
                                );
                            })}
                        </select>
                        {accounts.length === 0 && (
                            <p className={styles.hint}>No accounts found. Add one in Settings.</p>
                        )}
                        {isAccountHoldingInvalid && holdingValidation?.message && (
                            <p id={accountErrorId} className={styles.fieldError}>
                                {holdingValidation.message}
                            </p>
                        )}
                        {showMultiAccountHint && (
                            <p id={accountHintId} className={styles.accountHint}>
                                Held in {autofill.heldSelectableAccounts.length} accounts — select an account to populate quantity.
                            </p>
                        )}
                        {showInactiveOrUnassignedNotice && (
                            <p id={accountHintId} className={styles.accountHint}>
                                Held shares are in an inactive or unassigned account and cannot be selected here.
                            </p>
                        )}
                    </div>

                    <div className={styles.field}>
                        <label htmlFor="activity-platform" className={styles.fieldLabel}>
                            <span>Platform</span>
                            <span className={styles.labelHint}>Auto-linked</span>
                        </label>
                        <select
                            id="activity-platform"
                            value={platformId}
                            disabled
                            className={`${styles.select} ${styles.readOnly}`}
                        >
                            <option value="">Platform</option>
                            {platforms.map((p) => (
                                <option key={p.id} value={p.id}>
                                    {p.name}
                                </option>
                            ))}
                        </select>
                    </div>
                </div>
            </div>

            <div className={styles.sectionBlock}>
                <h3 className={styles.sectionTitle}>Execution Details</h3>
                <div className={styles.gridThree}>
                    <div className={styles.field}>
                        <label htmlFor="activity-quantity" className={styles.fieldLabel}>
                            <span>{quantityLabel}</span>
                            {shouldValidateHolding &&
                                accountId &&
                                autofill.heldInAccount > ACTIVE_QUANTITY_EPSILON && (
                                    <span className={styles.heldHint}>
                                        Held: {formatQuantity(autofill.heldInAccount)} sh
                                    </span>
                                )}
                        </label>
                        <input
                            ref={quantityInputRef}
                            type="number"
                            id="activity-quantity"
                            value={quantity}
                            onChange={(e) => {
                                userEditedQtyRef.current = true;
                                setQuantity(e.target.value);
                                setFormError(null);
                            }}
                            className={`${styles.input} ${isQuantityExceeded ? styles.inputInvalid : ''}`}
                            step="any"
                            min="0"
                            placeholder={isSplit ? 'e.g. 4' : '0'}
                            aria-invalid={isQuantityExceeded ? 'true' : 'false'}
                            aria-describedby={isQuantityExceeded ? quantityErrorId : undefined}
                            required
                            onKeyDown={handleNumericKeyDown}
                        />
                        {isQuantityExceeded && holdingValidation?.message && (
                            <p id={quantityErrorId} className={styles.fieldError}>
                                {holdingValidation.message}
                            </p>
                        )}
                    </div>

                    <div className={styles.field}>
                        <label htmlFor="activity-price" className={styles.fieldLabel}>
                            <span>{priceLabel}</span>
                        </label>
                        <input
                            ref={priceInputRef}
                            type="number"
                            id="activity-price"
                            value={price}
                            onChange={(e) => {
                                setPrice(e.target.value);
                                setFormError(null);
                            }}
                            className={styles.input}
                            step="any"
                            min="0"
                            placeholder="0.00"
                            required
                            onKeyDown={handleNumericKeyDown}
                        />
                    </div>

                    <div className={styles.field}>
                        <label htmlFor="activity-fee" className={styles.fieldLabel}>
                            <span>Fee / Brokerage</span>
                        </label>
                        <input
                            type="number"
                            id="activity-fee"
                            value={fee}
                            onChange={(e) => {
                                setFee(e.target.value);
                                setFormError(null);
                            }}
                            className={styles.input}
                            step="any"
                            min="0"
                            placeholder="0.00"
                            onKeyDown={handleNumericKeyDown}
                        />
                    </div>
                </div>

                <div className={styles.gridTwo}>
                    <div className={styles.field}>
                        <label htmlFor="activity-fx-rate" className={styles.fieldLabel}>
                            <span>Trade FX Rate to USD (optional)</span>
                            <span className={styles.labelHint}>Auto if blank</span>
                        </label>
                        <input
                            type="number"
                            id="activity-fx-rate"
                            value={fxRateToUsd}
                            onChange={(e) => {
                                setFxRateToUsd(e.target.value);
                                setFxRateDirty(true);
                                setFormError(null);
                            }}
                            className={styles.input}
                            step="any"
                            min="0"
                            placeholder={currency === 'USD' ? '1.0000' : 'Override trade-date FX'}
                            onKeyDown={handleNumericKeyDown}
                        />
                    </div>

                    <div className={styles.field}>
                        <label htmlFor="activity-notes" className={styles.fieldLabel}>
                            <span>Notes (optional)</span>
                        </label>
                        <input
                            type="text"
                            id="activity-notes"
                            value={notes}
                            onChange={(e) => setNotes(e.target.value)}
                            className={styles.input}
                            maxLength={1000}
                            placeholder="Optional tax or execution note"
                        />
                    </div>
                </div>

                {normalizedType === 'FX_CONVERSION' && (
                    <div className={styles.gridTwo}>
                        <div className={styles.field}>
                            <label htmlFor="activity-fx-to-currency" className={styles.fieldLabel}>
                                <span>Destination Currency</span>
                            </label>
                            <input
                                type="text"
                                id="activity-fx-to-currency"
                                value={fxToCurrency}
                                onChange={(e) => setFxToCurrency(e.target.value.toUpperCase())}
                                className={styles.input}
                                maxLength={16}
                                placeholder="e.g. USD"
                            />
                        </div>
                        <div className={styles.field}>
                            <label htmlFor="activity-fx-to-amount" className={styles.fieldLabel}>
                                <span>Destination Amount Received</span>
                            </label>
                            <input
                                type="number"
                                id="activity-fx-to-amount"
                                value={fxToAmount}
                                onChange={(e) => setFxToAmount(e.target.value)}
                                className={styles.input}
                                step="any"
                                min="0"
                                placeholder="0.00"
                                onKeyDown={handleNumericKeyDown}
                            />
                        </div>
                    </div>
                )}

                {showSpecIdSelector && (
                    <div className={styles.lotSelectorCard}>
                        <span className={styles.fieldLabel}>
                            <span>Select Tax Lots (SPEC_ID)</span>
                            <span className={styles.labelHint}>Optional — defaults to FIFO if left blank</span>
                        </span>
                        {displayedLots.length === 0 ? (
                            <span className={styles.accountHint}>No open lots found for this account yet.</span>
                        ) : (
                            displayedLots.map((lot) => (
                                <div key={lot.lotId} className={styles.lotSelectorRow}>
                                    <div className={styles.lotSelectorMeta}>
                                        <strong>
                                            {lot.acquiredDate} &middot; {formatQuantity(lot.remainingQuantity)} sh @ {lot.unitCostNative.toFixed(2)} {currency}
                                            {lot.ownerName ? ` · ${lot.ownerName}` : ''}
                                        </strong>
                                        <span className={styles.accountHint}>
                                            {lot.holdingTerm === 'LONG_TERM' ? 'Long-Term' : 'Short-Term'}
                                        </span>
                                    </div>
                                    <input
                                        type="number"
                                        aria-label={`Quantity from lot ${lot.acquiredDate} ${lot.ownerName || ''} ${formatQuantity(lot.remainingQuantity)} shares at ${lot.unitCostNative.toFixed(2)}`}
                                        className={styles.lotSelectorQtyInput}
                                        step="any"
                                        min="0"
                                        max={lot.remainingQuantity}
                                        placeholder="0"
                                        value={lotSelectionMap[lot.lotId] || ''}
                                        onChange={(e) =>
                                            setLotSelectionMap((prev) => ({
                                                ...prev,
                                                [lot.lotId]: e.target.value,
                                            }))
                                        }
                                        onKeyDown={handleNumericKeyDown}
                                    />
                                </div>
                            ))
                        )}
                    </div>
                )}

                <div className={styles.totalCard}>
                    <div className={styles.totalMeta}>
                        <span className={styles.totalLabel}>
                            {isSplit ? 'Split Multiplier' : 'Estimated Net Amount'}
                        </span>
                        <span className={styles.totalSub}>
                            {isSplit
                                ? 'Multiplies shares held across the account on split date'
                                : normalizedType === 'DRIP'
                                    ? 'Reinvested dividend cost basis (gross + fee; excluded from out-of-pocket inflows)'
                                    : ['SELL', 'REMOVE', 'WITHDRAWAL', 'TRANSFER_OUT', 'DIVIDEND', 'INTEREST'].includes(normalizedType)
                                        ? 'Gross amount minus brokerage fee'
                                        : 'Gross amount plus brokerage fee'}
                        </span>
                    </div>
                    <div className={styles.totalValue}>
                        {isSplit
                            ? `${quantity || '0'}:1 Split`
                            : `${currency} ${netAmount.toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2
                            })}`}
                    </div>
                </div>
            </div>

            {washWarning &&
                washWarning.checkedSymbol === symbol.trim().toUpperCase() &&
                (type.trim().toUpperCase() === 'BUY' || type.trim().toUpperCase() === 'DRIP') && (
                    <div
                        role="alert"
                        style={{
                            marginTop: '0.75rem',
                            padding: '0.7rem 0.9rem',
                            borderRadius: '10px',
                            border: washWarning.isRegisteredPermanentDenial
                                ? '1px solid rgba(239, 68, 68, 0.45)'
                                : '1px solid rgba(245, 158, 11, 0.45)',
                            background: washWarning.isRegisteredPermanentDenial
                                ? 'rgba(239, 68, 68, 0.1)'
                                : 'rgba(245, 158, 11, 0.1)',
                            color: 'var(--text-primary)',
                            fontSize: '0.8rem',
                            lineHeight: 1.45,
                        }}
                    >
                        <strong>
                            {washWarning.isRegisteredPermanentDenial
                                ? '30-Day Permanent Loss Denial Warning: '
                                : '30-Day Superficial / Wash-Sale Warning: '}
                        </strong>
                        {washWarning.reason}
                        {washWarning.suggestedProxies.length > 0 && (
                            <div style={{ marginTop: '0.3rem', fontSize: '0.76rem' }}>
                                Consider non-identical proxy ETF(s):{' '}
                                <strong>{washWarning.suggestedProxies.map((p) => p.proxySymbol).join(', ')}</strong>
                            </div>
                        )}
                    </div>
                )}
        </>
    );

    if (inModal) {
        return (
            <form className={styles.modalForm} onSubmit={handleSubmit} noValidate>
                <div className={styles.modalBody}>{formContent}</div>
                <div className={styles.modalFooter}>
                    {onCancel && (
                        <button
                            type="button"
                            onClick={onCancel}
                            className={styles.cancelButton}
                            disabled={submitting}
                        >
                            Cancel
                        </button>
                    )}
                    <button type="submit" className={styles.button} disabled={submitting}>
                        {submitting ? (
                            <>
                                <FaSpinner className={styles.spinner} aria-hidden="true" />
                                Saving...
                            </>
                        ) : (
                            submitLabel
                        )}
                    </button>
                </div>
            </form>
        );
    }

    return (
        <form className={styles.form} onSubmit={handleSubmit} noValidate>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                {formContent}
            </div>
            <div className={styles.actions}>
                {onCancel && (
                    <button
                        type="button"
                        onClick={onCancel}
                        className={styles.cancelButton}
                        disabled={submitting}
                    >
                        Cancel
                    </button>
                )}
                <button type="submit" className={styles.button} disabled={submitting}>
                    {submitting ? (
                        <>
                            <FaSpinner className={styles.spinner} aria-hidden="true" />
                            Saving...
                        </>
                    ) : (
                        submitLabel
                    )}
                </button>
            </div>
        </form>
    );
}
