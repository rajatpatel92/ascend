'use client';

import {
    useEffect,
    useMemo,
    useRef,
    useState,
    type FormEvent,
    type KeyboardEvent,
} from 'react';
import { useSession } from 'next-auth/react';
import { MdAdd, MdClose, MdDeleteOutline, MdEdit } from 'react-icons/md';
import { useCurrency } from '@/context/CurrencyContext';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import styles from '../page.module.css';

type FixedIncomeType = 'GIC' | 'FD' | 'TBILL' | 'BOND' | 'PPF' | 'EPF' | 'SGB';
type CompoundingMode = 'ANNUAL' | 'SEMI_ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'SIMPLE' | 'AT_MATURITY';
type RegionFilter = 'ALL' | 'CA' | 'US' | 'IN';
type HorizonMonths = 12 | 24 | 60;

interface FixedIncomeValuation {
    region: 'CA' | 'US' | 'IN';
    dayCountBasis: 'ACT/365' | 'ACT/ACT' | '30/360';
    isDiscount: boolean;
    isMatured: boolean;
    daysElapsed: number;
    daysToMaturity: number;
    totalDays: number;
    accruedInterestNative: number;
    cleanValueNative: number;
    maturityValueNative: number;
    ytmPct: number;
    annualInterestNative: number;
    resolvedTaxTag: string | null;
}

interface FixedIncomeInstrumentItem {
    id: string;
    ownerId: string;
    accountId: string | null;
    name: string;
    instrumentType: FixedIncomeType;
    issuer: string;
    currency: string;
    principal: number;
    faceValue: number | null;
    couponRate: number;
    compounding: CompoundingMode;
    issueDate: string;
    maturityDate: string;
    taxTag: string | null;
    isActive: boolean;
    notes: string | null;
    accountType: string | null;
    createdAt: string;
    updatedAt: string;
    owner: { id: string; name: string; taxJurisdiction: string };
    account: { id: string; name: string; type: string; currency: string } | null;
    valuation: FixedIncomeValuation;
    principalDisplay: number;
    accruedDisplay: number;
    cleanValueDisplay: number;
    maturityValueDisplay: number;
    annualInterestDisplay: number;
}

interface LadderBucketItem {
    instrumentId: string;
    name: string;
    issuer: string;
    instrumentType: string;
    currency: string;
    eventType: 'MATURITY' | 'COUPON';
    date: string;
    principalDisplay: number;
    interestDisplay: number;
}

interface LadderBucket {
    bucketKey: string;
    label: string;
    startDate: string;
    endDate: string;
    principalMaturing: number;
    couponInterest: number;
    totalCashFlow: number;
    eventCount: number;
    items: LadderBucketItem[];
}

interface FixedIncomeResponse {
    currency: string;
    region: RegionFilter;
    horizonMonths: HorizonMonths;
    instruments: FixedIncomeInstrumentItem[];
    summary: {
        activeCount: number;
        totalPrincipalDisplay: number;
        totalAccruedDisplay: number;
        totalValueDisplay: number;
        weightedAvgYtmPct: number;
        annualInterestDisplay: number;
        monthlyRunRateDisplay: number;
        maturingNext90DaysDisplay: number;
        maturingNext90DaysCount: number;
        nextMaturing: {
            id: string;
            name: string;
            issuer: string;
            maturityDate: string;
            daysToMaturity: number;
            valueDisplay: number;
            currency: string;
        } | null;
    };
    ladder: {
        horizonMonths: HorizonMonths;
        buckets: LadderBucket[];
        totals: {
            principalMaturing: number;
            couponInterest: number;
            totalCashFlow: number;
        };
    };
    fxRatesToTarget: Record<string, number>;
    fxWarnings: string[];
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
}

interface FixedIncomeFormState {
    ownerId: string;
    accountId: string;
    name: string;
    instrumentType: FixedIncomeType;
    issuer: string;
    currency: string;
    principal: string;
    faceValue: string;
    couponRate: string;
    compounding: CompoundingMode;
    issueDate: string;
    maturityDate: string;
    taxTag: string;
    isActive: boolean;
    notes: string;
}

const DIALOG_CLOSEDBY_ATTR = { closedby: 'any' } as Record<string, string>;

const INSTRUMENT_TYPES: ReadonlyArray<{ id: FixedIncomeType; label: string }> = [
    { id: 'GIC', label: 'CA GIC' },
    { id: 'TBILL', label: 'T-Bill (Discount)' },
    { id: 'BOND', label: 'Coupon Bond' },
    { id: 'FD', label: 'India FD' },
    { id: 'PPF', label: 'India PPF' },
    { id: 'EPF', label: 'India EPF' },
    { id: 'SGB', label: 'RBI SGB' },
];

const COMPOUNDING_MODES: ReadonlyArray<{ id: CompoundingMode; label: string }> = [
    { id: 'ANNUAL', label: 'Annual' },
    { id: 'SEMI_ANNUAL', label: 'Semi-Annual' },
    { id: 'QUARTERLY', label: 'Quarterly' },
    { id: 'MONTHLY', label: 'Monthly' },
    { id: 'SIMPLE', label: 'Simple' },
    { id: 'AT_MATURITY', label: 'At Maturity' },
];

const REGION_FILTERS: ReadonlyArray<{ id: RegionFilter; label: string }> = [
    { id: 'ALL', label: 'All' },
    { id: 'CA', label: 'CA GIC/Bond' },
    { id: 'US', label: 'US T-Bill' },
    { id: 'IN', label: 'IN FD/PPF/SGB' },
];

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

function addMonthsIso(dateStr: string, months: number): string {
    const d = new Date(`${dateStr}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) {
        const fallback = new Date();
        fallback.setUTCMonth(fallback.getUTCMonth() + months);
        return fallback.toISOString().slice(0, 10);
    }
    d.setUTCMonth(d.getUTCMonth() + months);
    return d.toISOString().slice(0, 10);
}

function getDefaultFormState(ownerId: string, defaultCurrency: string): FixedIncomeFormState {
    const today = new Date().toISOString().slice(0, 10);
    return {
        ownerId,
        accountId: '',
        name: '',
        instrumentType: 'GIC',
        issuer: '',
        currency: defaultCurrency || 'CAD',
        principal: '20000',
        faceValue: '',
        couponRate: '4.5',
        compounding: 'ANNUAL',
        issueDate: today,
        maturityDate: addMonthsIso(today, 18),
        taxTag: '',
        isActive: true,
        notes: '',
    };
}

function computeLocalFormPreview(form: FixedIncomeFormState): {
    annualInterest: number;
    effectiveRatePct: number;
    note: string;
} {
    const principal = Math.max(0, Number(form.principal) || 0);
    const faceValue = Math.max(0, Number(form.faceValue) || 0);
    const couponRate = Math.max(0, Number(form.couponRate) || 0);
    const startMs = Date.parse(`${form.issueDate}T00:00:00Z`);
    const endMs = Date.parse(`${form.maturityDate}T00:00:00Z`);
    const days = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs ? (endMs - startMs) / 86_400_000 : 365;
    const years = Math.max(1 / 365, days / 365);

    if (form.instrumentType === 'TBILL' && faceValue > principal && principal > 0) {
        const gain = faceValue - principal;
        const compoundEayPct = (Math.pow(faceValue / principal, 1 / years) - 1) * 100;
        return {
            annualInterest: gain / years,
            effectiveRatePct: compoundEayPct,
            note: 'Discount-to-face compound EAY',
        };
    }

    const r = couponRate / 100;
    let eff = r;
    if (form.compounding === 'SEMI_ANNUAL') eff = Math.pow(1 + r / 2, 2) - 1;
    else if (form.compounding === 'QUARTERLY') eff = Math.pow(1 + r / 4, 4) - 1;
    else if (form.compounding === 'MONTHLY') eff = Math.pow(1 + r / 12, 12) - 1;

    return {
        annualInterest: principal * eff,
        effectiveRatePct: eff * 100,
        note: `${form.compounding.replace('_', ' ')} effective rate`,
    };
}

export default function FixedIncomeTab() {
    const { data: session } = useSession();
    const { currency, format } = useCurrency();
    const role = String((session?.user as { role?: string } | undefined)?.role || 'VIEWER').toUpperCase();
    const canWrite = role === 'ADMIN' || role === 'EDITOR';

    const [owners, setOwners] = useState<OwnerOption[]>([]);
    const [accounts, setAccounts] = useState<AccountOption[]>([]);
    const [selectedOwnerId, setSelectedOwnerId] = useState('');
    const [region, setRegion] = useState<RegionFilter>('ALL');
    const [horizonMonths, setHorizonMonths] = useState<HorizonMonths>(12);

    const [data, setData] = useState<FixedIncomeResponse | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [errorBanner, setErrorBanner] = useState<string | null>(null);
    const [statusBanner, setStatusBanner] = useState<{ tone: 'info' | 'success' | 'error'; text: string } | null>(null);
    const [selectedBucketIdx, setSelectedBucketIdx] = useState(0);
    const [refreshTick, setRefreshTick] = useState(0);
    const hasLoadedRef = useRef(false);

    // Add / Edit modal
    const formDialogRef = useRef<HTMLDialogElement>(null);
    const [editingItem, setEditingItem] = useState<FixedIncomeInstrumentItem | null>(null);
    const [formState, setFormState] = useState<FixedIncomeFormState>(() => getDefaultFormState('', 'CAD'));
    const [formError, setFormError] = useState<string | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);

    // Delete modal
    const deleteDialogRef = useRef<HTMLDialogElement>(null);
    const [deletingItem, setDeletingItem] = useState<FixedIncomeInstrumentItem | null>(null);
    const [isDeleting, setIsDeleting] = useState(false);

    useEffect(() => {
        const cleanups = [
            attachDialogLightDismiss(formDialogRef.current),
            attachDialogLightDismiss(deleteDialogRef.current),
        ];
        return () => {
            cleanups.forEach((fn) => fn?.());
        };
    }, []);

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
                    if (Array.isArray(list)) setOwners(list);
                }
                if (accountsRes.ok) {
                    const list = (await accountsRes.json()) as AccountOption[];
                    if (Array.isArray(list)) setAccounts(list);
                }
            } catch {
                // Fail soft — dropdowns keep available options
            }
        };
        void run();
        return () => controller.abort();
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            if (!hasLoadedRef.current) setIsLoading(true);
            setErrorBanner(null);
            try {
                const params = new URLSearchParams({
                    currency,
                    region,
                    horizonMonths: String(horizonMonths),
                });
                if (selectedOwnerId) params.set('ownerId', selectedOwnerId);

                const res = await fetch(`/api/instruments/fixed-income?${params.toString()}`, {
                    signal: controller.signal,
                    cache: 'no-store',
                });
                if (controller.signal.aborted) return;
                const body = await res.json().catch(() => ({}));
                if (!res.ok) {
                    throw new Error(
                        res.status === 403
                            ? 'Select an accessible household owner above to view fixed-income instruments.'
                            : body.error || `Failed to load fixed-income instruments (HTTP ${res.status})`
                    );
                }
                hasLoadedRef.current = true;
                setData(body as FixedIncomeResponse);
            } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                setErrorBanner(err instanceof Error ? err.message : 'Unable to load fixed-income ladder.');
            } finally {
                if (!controller.signal.aborted) setIsLoading(false);
            }
        };
        void run();
        return () => controller.abort();
    }, [currency, selectedOwnerId, region, horizonMonths, refreshTick]);

    const buckets = useMemo(() => data?.ladder.buckets || [], [data]);
    const clampedBucketIdx = buckets.length > 0 ? Math.min(selectedBucketIdx, buckets.length - 1) : 0;
    const activeBucket = buckets[clampedBucketIdx] || null;

    const maxLadderVal = useMemo(() => {
        const vals = buckets.map((b) => b.principalMaturing + b.couponInterest);
        return Math.max(1000, ...vals) * 1.15;
    }, [buckets]);

    const livePreview = useMemo(() => computeLocalFormPreview(formState), [formState]);

    const openAddModal = () => {
        setEditingItem(null);
        setFormError(null);
        const defaultOwner = selectedOwnerId || owners[0]?.id || '';
        setFormState(getDefaultFormState(defaultOwner, currency || 'CAD'));
        formDialogRef.current?.showModal();
    };

    const openEditModal = (item: FixedIncomeInstrumentItem) => {
        setEditingItem(item);
        setFormError(null);
        setFormState({
            ownerId: item.ownerId,
            accountId: item.accountId || '',
            name: item.name,
            instrumentType: item.instrumentType,
            issuer: item.issuer,
            currency: item.currency,
            principal: String(item.principal),
            faceValue: item.faceValue !== null ? String(item.faceValue) : '',
            couponRate: String(item.couponRate),
            compounding: item.compounding,
            issueDate: item.issueDate,
            maturityDate: item.maturityDate,
            taxTag: item.taxTag || '',
            isActive: item.isActive,
            notes: item.notes || '',
        });
        formDialogRef.current?.showModal();
    };

    const handleTypeChange = (nextType: FixedIncomeType) => {
        setFormState((s) => {
            const nextCompounding: CompoundingMode =
                nextType === 'TBILL'
                    ? 'AT_MATURITY'
                    : nextType === 'BOND' || nextType === 'SGB'
                      ? 'SEMI_ANNUAL'
                      : nextType === 'FD'
                        ? 'QUARTERLY'
                        : 'ANNUAL';
            const nextCurrency =
                !editingItem && (nextType === 'FD' || nextType === 'PPF' || nextType === 'EPF' || nextType === 'SGB')
                    ? 'INR'
                    : !editingItem && nextType === 'TBILL'
                      ? 'USD'
                      : !editingItem && nextType === 'GIC'
                        ? 'CAD'
                        : s.currency;
            const nextCoupon =
                !editingItem && nextType === 'TBILL'
                    ? '0'
                    : !editingItem && nextType === 'SGB'
                      ? '2.5'
                      : s.couponRate;
            return {
                ...s,
                instrumentType: nextType,
                compounding: nextCompounding,
                currency: nextCurrency,
                couponRate: nextCoupon,
            };
        });
    };

    const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setIsSubmitting(true);
        setFormError(null);
        try {
            const payload: Record<string, unknown> = {
                ownerId: formState.ownerId,
                accountId: formState.accountId || null,
                name: formState.name.trim(),
                instrumentType: formState.instrumentType,
                issuer: formState.issuer.trim(),
                currency: formState.currency.trim().toUpperCase(),
                principal: Number(formState.principal),
                faceValue:
                    formState.faceValue.trim() !== '' && Number(formState.faceValue) > 0
                        ? Number(formState.faceValue)
                        : null,
                couponRate: Number(formState.couponRate) || 0,
                compounding: formState.compounding,
                issueDate: formState.issueDate,
                maturityDate: formState.maturityDate,
                taxTag: formState.taxTag.trim() || null,
                isActive: formState.isActive,
                notes: formState.notes.trim() || null,
            };

            const url = editingItem
                ? `/api/instruments/fixed-income/${encodeURIComponent(editingItem.id)}`
                : '/api/instruments/fixed-income';
            const method = editingItem ? 'PATCH' : 'POST';

            const res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(body.error || `Failed to save instrument (HTTP ${res.status})`);
            }
            formDialogRef.current?.close();
            setStatusBanner({
                tone: 'success',
                text: editingItem
                    ? `Updated "${payload.name}".`
                    : `Added ${payload.instrumentType} "${payload.name}" to your maturity ladder.`,
            });
            setRefreshTick((t) => t + 1);
        } catch (err) {
            setFormError(err instanceof Error ? err.message : 'Unable to save fixed-income instrument.');
        } finally {
            setIsSubmitting(false);
        }
    };

    const openDeleteModal = (item: FixedIncomeInstrumentItem) => {
        setDeletingItem(item);
        deleteDialogRef.current?.showModal();
    };

    const handleConfirmDelete = async () => {
        if (!deletingItem) return;
        setIsDeleting(true);
        try {
            const res = await fetch(`/api/instruments/fixed-income/${encodeURIComponent(deletingItem.id)}`, {
                method: 'DELETE',
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(body.error || `Failed to delete instrument (HTTP ${res.status})`);
            }
            deleteDialogRef.current?.close();
            setStatusBanner({ tone: 'success', text: `Deleted "${deletingItem.name}".` });
            setDeletingItem(null);
            setRefreshTick((t) => t + 1);
        } catch (err) {
            setStatusBanner({
                tone: 'error',
                text: err instanceof Error ? err.message : 'Unable to delete instrument.',
            });
            deleteDialogRef.current?.close();
        } finally {
            setIsDeleting(false);
        }
    };

    const handleBarKeyDown = (event: KeyboardEvent<SVGGElement>, idx: number) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setSelectedBucketIdx(idx);
        }
    };

    const svgW = 820;
    const svgH = 260;
    const padL = 68;
    const padR = 20;
    const padT = 20;
    const padB = 38;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;
    const yScale = (v: number) => padT + plotH - (v / maxLadderVal) * plotH;
    const slotW = buckets.length > 0 ? plotW / buckets.length : plotW;
    const barW = Math.min(76, slotW * 0.56);

    const summary = data?.summary;
    const maturingSoon = (summary?.maturingNext90DaysCount ?? 0) > 0;

    return (
        <div className={styles.stack}>
            {/* Toolbar */}
            <section className={styles.toolbar} aria-label="Fixed-income controls">
                <div className={styles.toolbarControls}>
                    <label className={styles.fieldGroup} htmlFor="fi-owner-select">
                        <span>Household Owner</span>
                        <select
                            id="fi-owner-select"
                            className={styles.select}
                            value={selectedOwnerId}
                            onChange={(e) => setSelectedOwnerId(e.target.value)}
                        >
                            <option value="">All Accessible Owners</option>
                            {owners.map((o) => (
                                <option key={o.id} value={o.id}>
                                    {o.name} ({o.taxJurisdiction})
                                </option>
                            ))}
                        </select>
                    </label>
                </div>

                <button
                    type="button"
                    className={styles.primaryBtn}
                    disabled={!canWrite}
                    title={canWrite ? 'Add a fixed-income instrument' : 'Requires Admin or Editor role'}
                    onClick={openAddModal}
                >
                    <MdAdd size={17} aria-hidden="true" />
                    Add Fixed-Income
                </button>
            </section>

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

            {data?.fxWarnings && data.fxWarnings.length > 0 && (
                <div role="status" className={`${styles.banner} ${styles.bannerWarning}`}>
                    <span>
                        Missing FX rate(s) for <strong>{data.fxWarnings.join(', ')}</strong> — affected cross-currency totals fell back to 1:1. Run a Market Sync in Settings to refresh rates.
                    </span>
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

            {/* 4 KPI Cards */}
            <section className={styles.kpiGrid} aria-label="Fixed-income summary">
                <article className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Principal + Accrued Interest</span>
                    <div className={styles.kpiValue}>
                        {format(summary?.totalValueDisplay ?? 0, { maximumFractionDigits: 0 })}
                    </div>
                    <div className={styles.kpiSub}>
                        {summary?.activeCount ?? 0} active instrument{(summary?.activeCount ?? 0) === 1 ? '' : 's'} · Accrued{' '}
                        {format(summary?.totalAccruedDisplay ?? 0, { maximumFractionDigits: 0 })}
                    </div>
                </article>

                <article className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Weighted Avg YTM</span>
                    <div className={`${styles.kpiValue} ${styles.kpiValueSuccess}`}>
                        {(summary?.weightedAvgYtmPct ?? 0).toFixed(2)}%
                    </div>
                    <div className={styles.kpiSub}>Blended across active currencies</div>
                </article>

                <article className={styles.kpiCard}>
                    <div className={styles.kpiTopRow}>
                        <span className={styles.kpiLabel}>Est. Annual Coupon / Interest</span>
                        <button
                            type="button"
                            className={styles.helpBtn}
                            aria-label="Explain Annual Coupon and YTM"
                            onClick={() =>
                                setStatusBanner({
                                    tone: 'info',
                                    text: 'Annual coupon/interest reflects the active cash-flow run-rate in your display currency, including discount-to-face annualized return on T-Bills and compounding deposits.',
                                })
                            }
                        >
                            ?
                        </button>
                    </div>
                    <div className={styles.kpiValue}>
                        {format(summary?.annualInterestDisplay ?? 0, { maximumFractionDigits: 0 })}/yr
                    </div>
                    <div className={styles.kpiSub}>
                        ~{format(summary?.monthlyRunRateDisplay ?? 0, { maximumFractionDigits: 0 })}/mo passive income run-rate
                    </div>
                </article>

                <article className={`${styles.kpiCard} ${maturingSoon ? styles.kpiCardWarning : ''}`}>
                    <div className={styles.kpiTopRow}>
                        <span className={styles.kpiLabel}>Maturing in Next 90 Days</span>
                        {maturingSoon && (
                            <span className={`${styles.pillBadge} ${styles.badgeWarning}`}>Rollover Soon</span>
                        )}
                    </div>
                    <div className={`${styles.kpiValue} ${maturingSoon ? styles.textWarning : ''}`}>
                        {format(summary?.maturingNext90DaysDisplay ?? 0, { maximumFractionDigits: 0 })}
                    </div>
                    <div className={styles.kpiSub}>
                        {summary?.nextMaturing
                            ? `${summary.nextMaturing.name} · ${summary.nextMaturing.maturityDate} (${summary.nextMaturing.daysToMaturity}d)`
                            : 'No upcoming maturities scheduled'}
                    </div>
                </article>
            </section>

            {/* Maturity & Coupon Ladder SVG Chart */}
            <section className={styles.card}>
                <div className={styles.cardHeader}>
                    <div>
                        <h2 className={styles.cardTitle}>Maturity &amp; Coupon Cash-Flow Ladder</h2>
                        <p className={styles.cardSub}>
                            Select any bar to inspect maturing principal and periodic interest inflows for that bucket.
                        </p>
                    </div>
                    <div className={styles.toolbarControls}>
                        <div className={styles.legendRow}>
                            <span className={styles.legendItem}>
                                <span className={`${styles.legendSwatch} ${styles.swatchNet}`} aria-hidden="true" />
                                Principal Maturing
                            </span>
                            <span className={styles.legendItem}>
                                <span className={`${styles.legendSwatch} ${styles.swatchSuccess}`} aria-hidden="true" />
                                Coupon / Interest
                            </span>
                        </div>
                        <div className={styles.pillGroup} role="group" aria-label="Ladder horizon">
                            {([12, 24, 60] as const).map((h) => (
                                <button
                                    key={h}
                                    type="button"
                                    aria-pressed={horizonMonths === h}
                                    className={`${styles.pillBtn} ${horizonMonths === h ? styles.pillBtnActive : ''}`}
                                    onClick={() => {
                                        setHorizonMonths(h);
                                        setSelectedBucketIdx(0);
                                    }}
                                >
                                    {h}M
                                </button>
                            ))}
                        </div>
                    </div>
                </div>

                {isLoading && !data ? (
                    <div className={styles.emptyState}>Loading maturity ladder…</div>
                ) : buckets.length === 0 ? (
                    <div className={styles.emptyState}>No ladder cash flows yet. Add a fixed-income instrument to populate the chart.</div>
                ) : (
                    <>
                        <div className={styles.chartWrap}>
                            <svg
                                viewBox={`0 0 ${svgW} ${svgH}`}
                                className={styles.chartSvg}
                                role="img"
                                aria-label="Fixed-income maturity and coupon ladder chart"
                            >
                                {[0, 1, 2, 3, 4].map((tick) => {
                                    const val = (maxLadderVal / 4) * tick;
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

                                {buckets.map((b, idx) => {
                                    const cx = padL + slotW * idx + slotW / 2;
                                    const x = cx - barW / 2;
                                    const isSelected = idx === clampedBucketIdx;
                                    const hPrin = (b.principalMaturing / maxLadderVal) * plotH;
                                    const hCoup = (b.couponInterest / maxLadderVal) * plotH;
                                    const yPrin = padT + plotH - hPrin;
                                    const yCoup = yPrin - hCoup;

                                    return (
                                        <g
                                            key={b.bucketKey}
                                            className={styles.barGroup}
                                            tabIndex={0}
                                            role="button"
                                            aria-pressed={isSelected}
                                            aria-label={`${b.label}: maturity ${format(b.principalMaturing, { maximumFractionDigits: 0 })}, coupon ${format(b.couponInterest, { maximumFractionDigits: 0 })}`}
                                            onClick={() => setSelectedBucketIdx(idx)}
                                            onKeyDown={(e) => handleBarKeyDown(e, idx)}
                                        >
                                            {isSelected && (
                                                <rect
                                                    x={x - 6}
                                                    y={padT}
                                                    width={barW + 12}
                                                    height={plotH + 2}
                                                    rx="6"
                                                    fill="var(--primary)"
                                                    fillOpacity="0.08"
                                                    stroke="var(--primary)"
                                                    strokeWidth="1.5"
                                                />
                                            )}
                                            <rect x={x} y={padT} width={barW} height={plotH} fill="transparent" />
                                            {hPrin > 0.5 && (
                                                <rect x={x} y={yPrin} width={barW} height={hPrin} rx="3" fill="var(--primary)" />
                                            )}
                                            {hCoup > 0.5 && (
                                                <rect
                                                    x={x}
                                                    y={yCoup}
                                                    width={barW}
                                                    height={Math.max(2, hCoup)}
                                                    rx="3"
                                                    fill="var(--success)"
                                                />
                                            )}
                                            <text
                                                x={cx}
                                                y={svgH - 14}
                                                textAnchor="middle"
                                                fill={isSelected ? 'var(--text-primary)' : 'var(--text-secondary)'}
                                                fontSize="11.5"
                                                fontWeight={isSelected ? '700' : '500'}
                                            >
                                                {b.label}
                                            </text>
                                        </g>
                                    );
                                })}
                            </svg>
                        </div>

                        {activeBucket && (
                            <div className={styles.quarterDetail}>
                                <div>
                                    <strong>{activeBucket.label}</strong>
                                    <span className={styles.grantMeta} style={{ marginLeft: '0.5rem' }}>
                                        {activeBucket.items.length > 0
                                            ? activeBucket.items
                                                  .slice(0, 4)
                                                  .map((it) => `${it.name} (${it.eventType === 'MATURITY' ? 'Maturity' : 'Coupon'})`)
                                                  .join(', ') +
                                              (activeBucket.items.length > 4 ? ` +${activeBucket.items.length - 4} more` : '')
                                            : 'No scheduled cash flows in this bucket'}
                                    </span>
                                </div>
                                <div className={styles.quarterMetrics}>
                                    <span>
                                        Principal:{' '}
                                        <strong className={styles.textPrimary}>
                                            {format(activeBucket.principalMaturing, { maximumFractionDigits: 0 })}
                                        </strong>
                                    </span>
                                    <span>
                                        Coupon / Interest:{' '}
                                        <strong className={styles.textSuccess}>
                                            {format(activeBucket.couponInterest, { maximumFractionDigits: 0 })}
                                        </strong>
                                    </span>
                                    <span>
                                        Total Cashflow:{' '}
                                        <strong>{format(activeBucket.totalCashFlow, { maximumFractionDigits: 0 })}</strong>
                                    </span>
                                </div>
                            </div>
                        )}
                    </>
                )}
            </section>

            {/* Cross-Border Holdings Table */}
            <section className={styles.tableCard}>
                <div className={styles.tableHeader}>
                    <div>
                        <h2 className={styles.cardTitle}>Cross-Border Fixed-Income Holdings</h2>
                        <p className={styles.cardSub}>
                            Includes automatic tax-wrapper hints and exact day-count accrued interest.
                        </p>
                    </div>
                    <div className={styles.pillGroup} role="group" aria-label="Filter instruments by region">
                        {REGION_FILTERS.map((opt) => (
                            <button
                                key={opt.id}
                                type="button"
                                aria-pressed={region === opt.id}
                                className={`${styles.pillBtn} ${region === opt.id ? styles.pillBtnActive : ''}`}
                                onClick={() => setRegion(opt.id)}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                </div>

                <div tabIndex={0} role="region" aria-label="Fixed-income instruments table" className={styles.tableScroll}>
                    <table className={styles.table}>
                        <thead>
                            <tr>
                                <th scope="col">Instrument &amp; Account</th>
                                <th scope="col">Type &amp; Tax Tag</th>
                                <th scope="col" className={styles.numRight}>Principal (Native)</th>
                                <th scope="col" className={styles.numRight}>Accrued Int.</th>
                                <th scope="col" className={styles.numRight}>YTM / Rate</th>
                                <th scope="col" className={styles.numRight}>Maturity</th>
                                <th scope="col" className={styles.numRight}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {isLoading && !data ? (
                                <tr>
                                    <td colSpan={7} className={styles.emptyState}>
                                        Loading fixed-income holdings…
                                    </td>
                                </tr>
                            ) : !data || data.instruments.length === 0 ? (
                                <tr>
                                    <td colSpan={7} className={styles.emptyState}>
                                        No fixed-income instruments match the selected owner or region filter.
                                    </td>
                                </tr>
                            ) : (
                                data.instruments.map((item) => {
                                    const soon = !item.valuation.isMatured && item.valuation.daysToMaturity <= 90;
                                    const taxTag = item.taxTag || item.valuation.resolvedTaxTag;
                                    return (
                                        <tr key={item.id}>
                                            <td>
                                                <div className={styles.grantTitle}>{item.name}</div>
                                                <div className={styles.grantMeta}>
                                                    {item.issuer} · {item.account ? `${item.account.name} (${item.account.type})` : item.owner.name}
                                                </div>
                                            </td>
                                            <td>
                                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}>
                                                    <span className={styles.pillBadge}>{item.instrumentType}</span>
                                                    {taxTag && (
                                                        <span className={`${styles.pillBadge} ${styles.badgeSuccess}`}>
                                                            {taxTag}
                                                        </span>
                                                    )}
                                                    {!item.isActive && (
                                                        <span className={`${styles.pillBadge} ${styles.badgeWarning}`}>
                                                            Inactive
                                                        </span>
                                                    )}
                                                </div>
                                            </td>
                                            <td className={styles.numRight}>
                                                <div>
                                                    <strong>{formatNativeCurrency(item.principal, item.currency, 0)}</strong>
                                                </div>
                                                {item.currency !== data.currency && (
                                                    <div className={styles.grantMeta}>
                                                        {format(item.principalDisplay, { maximumFractionDigits: 0 })}
                                                    </div>
                                                )}
                                            </td>
                                            <td className={styles.numRight}>
                                                <div className={styles.textSuccess}>
                                                    <strong>
                                                        +{formatNativeCurrency(item.valuation.accruedInterestNative, item.currency, 0)}
                                                    </strong>
                                                </div>
                                                <div className={styles.grantMeta}>{item.valuation.dayCountBasis}</div>
                                            </td>
                                            <td className={styles.numRight}>
                                                <div>
                                                    <strong>{item.valuation.ytmPct.toFixed(2)}%</strong>
                                                </div>
                                                <div className={styles.grantMeta}>
                                                    {item.valuation.isDiscount
                                                        ? 'Discount T-Bill'
                                                        : `${item.couponRate.toFixed(2)}% coupon`}
                                                </div>
                                            </td>
                                            <td className={styles.numRight}>
                                                <div>
                                                    <strong>{item.maturityDate}</strong>
                                                </div>
                                                <div
                                                    className={`${styles.grantMeta} ${soon ? styles.textWarning : ''}`}
                                                >
                                                    {item.valuation.isMatured
                                                        ? 'Matured'
                                                        : `${item.valuation.daysToMaturity}d left`}
                                                </div>
                                            </td>
                                            <td className={styles.numRight}>
                                                <div className={styles.actionCell}>
                                                    <button
                                                        type="button"
                                                        className={styles.iconBtn}
                                                        disabled={!canWrite}
                                                        aria-label={`Edit ${item.name}`}
                                                        title={canWrite ? 'Edit instrument' : 'Requires Admin or Editor role'}
                                                        onClick={() => openEditModal(item)}
                                                    >
                                                        <MdEdit size={16} aria-hidden="true" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
                                                        disabled={!canWrite}
                                                        aria-label={`Delete ${item.name}`}
                                                        title={canWrite ? 'Delete instrument' : 'Requires Admin or Editor role'}
                                                        onClick={() => openDeleteModal(item)}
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

            <details className={styles.detailsBox}>
                <summary className={styles.summaryTrigger}>
                    ? How are accrued interest, discount T-Bills, and cross-border tax tags calculated?
                </summary>
                <p className={styles.detailsBody}>
                    Ascend computes exact day-count accrual using <code className={styles.inlineCode}>ACT/365</code> for Canadian/Indian deposits and <code className={styles.inlineCode}>ACT/ACT</code> or <code className={styles.inlineCode}>30/360</code> for US bonds. Zero-coupon Treasury Bills track implied Yield-to-Maturity (YTM) from <code className={styles.inlineCode}>faceValue - principal</code>. Tax badges such as <strong>TFSA Tax-Free</strong>, <strong>NRE Exempt</strong>, <strong>PPF EEE</strong>, and <strong>SGB Maturity Exempt</strong> automatically highlight sheltered interest across Canada, the US, and India.
                </p>
            </details>

            {/* Add / Edit Native Modal Dialog */}
            <dialog
                ref={formDialogRef}
                aria-labelledby="fi-dialog-title"
                className={styles.dialog}
                {...DIALOG_CLOSEDBY_ATTR}
                onClose={() => {
                    if (formDialogRef.current) formDialogRef.current.returnValue = '';
                }}
            >
                <form className={styles.dialogInner} onSubmit={handleSubmit}>
                    <div className={styles.dialogHeader}>
                        <div>
                            <h1 id="fi-dialog-title" className={styles.dialogTitle}>
                                {editingItem ? `Edit ${editingItem.name}` : 'Add Fixed-Income Instrument'}
                            </h1>
                            <p className={styles.dialogSubtitle}>
                                Live effective rate and annual interest preview before saving.
                            </p>
                        </div>
                        <button
                            type="button"
                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                            onClick={() => formDialogRef.current?.close()}
                            aria-label="Close fixed-income dialog"
                        >
                            <MdClose size={16} aria-hidden="true" />
                        </button>
                    </div>

                    {formError && (
                        <div role="alert" className={`${styles.banner} ${styles.bannerError}`}>
                            {formError}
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
                            <span>Account (Optional)</span>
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

                        <label className={`${styles.fieldGroup} ${styles.formSpan2}`}>
                            <span>Instrument Name</span>
                            <input
                                type="text"
                                className={styles.input}
                                required
                                autoFocus
                                placeholder="e.g. EQ Bank 18-Mo GIC"
                                value={formState.name}
                                onChange={(e) => setFormState((s) => ({ ...s, name: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Instrument Type</span>
                            <select
                                className={styles.select}
                                value={formState.instrumentType}
                                onChange={(e) => handleTypeChange(e.target.value as FixedIncomeType)}
                            >
                                {INSTRUMENT_TYPES.map((t) => (
                                    <option key={t.id} value={t.id}>
                                        {t.label}
                                    </option>
                                ))}
                            </select>
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Issuer</span>
                            <input
                                type="text"
                                className={styles.input}
                                required
                                placeholder="e.g. EQ Bank, US Treasury, HDFC"
                                value={formState.issuer}
                                onChange={(e) => setFormState((s) => ({ ...s, issuer: e.target.value }))}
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
                            <span>Principal</span>
                            <input
                                type="number"
                                className={styles.input}
                                required
                                min={0.01}
                                step="any"
                                value={formState.principal}
                                onChange={(e) => setFormState((s) => ({ ...s, principal: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>
                                Face Value {formState.instrumentType === 'TBILL' ? '(Recommended)' : '(Optional)'}
                            </span>
                            <input
                                type="number"
                                className={styles.input}
                                min={0.01}
                                step="any"
                                placeholder="e.g. 25000 for discount T-Bill"
                                value={formState.faceValue}
                                onChange={(e) => setFormState((s) => ({ ...s, faceValue: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Coupon / Interest Rate (%)</span>
                            <input
                                type="number"
                                className={styles.input}
                                min={0}
                                max={100}
                                step="0.01"
                                value={formState.couponRate}
                                onChange={(e) => setFormState((s) => ({ ...s, couponRate: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Compounding</span>
                            <select
                                className={styles.select}
                                value={formState.compounding}
                                onChange={(e) => setFormState((s) => ({ ...s, compounding: e.target.value as CompoundingMode }))}
                            >
                                {COMPOUNDING_MODES.map((m) => (
                                    <option key={m.id} value={m.id}>
                                        {m.label}
                                    </option>
                                ))}
                            </select>
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Tax Tag (Optional Override)</span>
                            <input
                                type="text"
                                className={styles.input}
                                placeholder="e.g. TFSA Tax-Free, NRE Exempt"
                                value={formState.taxTag}
                                onChange={(e) => setFormState((s) => ({ ...s, taxTag: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Issue Date</span>
                            <input
                                type="date"
                                className={styles.input}
                                required
                                value={formState.issueDate}
                                onChange={(e) => setFormState((s) => ({ ...s, issueDate: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Maturity Date</span>
                            <input
                                type="date"
                                className={styles.input}
                                required
                                value={formState.maturityDate}
                                onChange={(e) => setFormState((s) => ({ ...s, maturityDate: e.target.value }))}
                            />
                        </label>

                        <label className={`${styles.fieldGroup} ${styles.formSpan2}`}>
                            <span>Notes (Optional)</span>
                            <input
                                type="text"
                                className={styles.input}
                                placeholder="Auto-rollover instructions, early redemption penalty, etc."
                                value={formState.notes}
                                onChange={(e) => setFormState((s) => ({ ...s, notes: e.target.value }))}
                            />
                        </label>

                        {editingItem && (
                            <label className={`${styles.toggleChip} ${styles.formSpan2}`}>
                                <input
                                    type="checkbox"
                                    checked={formState.isActive}
                                    onChange={(e) => setFormState((s) => ({ ...s, isActive: e.target.checked }))}
                                />
                                <span>Active Instrument (include in ladder &amp; YTM totals)</span>
                            </label>
                        )}
                    </div>

                    <div className={styles.ledgerPreviewRow}>
                        <div>
                            <div className={styles.grantTitle}>Est. Annual Interest</div>
                            <div className={styles.grantMeta}>{livePreview.note}</div>
                        </div>
                        <strong className={styles.textSuccess}>
                            {formatNativeCurrency(livePreview.annualInterest, formState.currency, 0)}/yr (
                            {livePreview.effectiveRatePct.toFixed(2)}% eff.)
                        </strong>
                    </div>

                    <div className={styles.dialogFooter}>
                        <button
                            type="button"
                            className={styles.secondaryBtn}
                            onClick={() => formDialogRef.current?.close()}
                        >
                            Cancel
                        </button>
                        <button type="submit" className={styles.primaryBtn} disabled={isSubmitting}>
                            {isSubmitting ? 'Saving…' : editingItem ? 'Save Changes' : 'Add to Ladder'}
                        </button>
                    </div>
                </form>
            </dialog>

            {/* Delete Confirmation Native Dialog */}
            <dialog
                ref={deleteDialogRef}
                aria-labelledby="fi-delete-title"
                className={styles.dialog}
                {...DIALOG_CLOSEDBY_ATTR}
                onClose={() => {
                    if (deleteDialogRef.current) deleteDialogRef.current.returnValue = '';
                }}
            >
                <div className={styles.dialogInner}>
                    <div className={styles.dialogHeader}>
                        <div>
                            <h1 id="fi-delete-title" className={styles.dialogTitle}>
                                Delete Fixed-Income Instrument?
                            </h1>
                            <p className={styles.dialogSubtitle}>
                                {deletingItem ? `${deletingItem.name} (${deletingItem.issuer}) will be removed from your ladder.` : ''}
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
                            {isDeleting ? 'Deleting…' : 'Delete Instrument'}
                        </button>
                    </div>
                </div>
            </dialog>
        </div>
    );
}
