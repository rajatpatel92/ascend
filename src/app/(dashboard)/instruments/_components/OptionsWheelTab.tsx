'use client';

import {
    useCallback,
    useEffect,
    useRef,
    useState,
    type FormEvent,
} from 'react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { MdAdd, MdClose, MdDeleteOutline, MdEdit } from 'react-icons/md';
import { useCurrency } from '@/context/CurrencyContext';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import styles from '../page.module.css';

type OptionType = 'CALL' | 'PUT';
type OptionSide = 'SHORT' | 'LONG';
type OptionStatus = 'OPEN' | 'CLOSED' | 'EXPIRED' | 'ROLLED' | 'ASSIGNED';
type LifecycleAction = 'CLOSE' | 'EXPIRE' | 'ROLL' | 'ASSIGN';
type Moneyness = 'OTM Safe' | 'Near ATM' | 'ITM Assignment Risk' | 'ITM Profitable' | 'No Spot';

interface OptionEvaluation {
    shares: number;
    spotPrice: number;
    dte: number;
    daysHeld: number;
    moneyness: Moneyness;
    distancePct: number | null;
    isItm: boolean;
    openTotalPremiumNative: number;
    closeTotalPremiumNative: number;
    netCreditNative: number;
    realizedPnlNative: number;
    collateralNative: number;
    annualizedYieldPct: number;
    breakevenPrice: number;
}

interface OptionContractItem {
    id: string;
    ownerId: string;
    accountId: string | null;
    underlyingSymbol: string;
    optionType: OptionType;
    side: OptionSide;
    strikePrice: number;
    expiryDate: string;
    contracts: number;
    multiplier: number;
    openPremium: number;
    openFees: number;
    closePremium: number | null;
    closeFees: number | null;
    status: OptionStatus;
    openedAt: string;
    closedAt: string | null;
    linkedActivityId: string | null;
    rolledToId: string | null;
    currency: string;
    notes: string | null;
    createdAt: string;
    updatedAt: string;
    owner: { id: string; name: string; taxJurisdiction: string };
    account: { id: string; name: string; type: string; currency: string } | null;
    evaluation: OptionEvaluation;
    netCreditDisplay: number;
    realizedPnlDisplay: number;
    collateralDisplay: number;
}

interface OptionsResponse {
    currency: string;
    status: 'ALL' | 'OPEN' | 'CLOSED';
    contracts: OptionContractItem[];
    openContracts: OptionContractItem[];
    closedContracts: OptionContractItem[];
    summary: {
        openCount: number;
        openShortPutCount: number;
        openShortCallCount: number;
        openLongCount: number;
        ytdRealizedPremiumDisplay: number;
        openCollateralDisplay: number;
        weightedAnnualizedYieldPct: number;
        winRatePct: number;
        expiredWorthlessCount: number;
        closedShortCount: number;
        assignedCount: number;
        rolledCount: number;
    };
    priceBySymbol: Record<string, number>;
    fxRatesToTarget: Record<string, number>;
    fxWarnings: string[];
}

interface AssignPlan {
    contractId: string;
    symbol: string;
    optionType: OptionType;
    side: OptionSide;
    activityType: 'BUY' | 'SELL';
    date: string;
    quantity: number;
    strikePrice: number;
    openPremium: number;
    openFees: number;
    effectivePricePerShare: number;
    totalEffectiveValue: number;
    currency: string;
    importHash: string;
    notes: string;
}

interface AssignDryRunResponse {
    dryRun: boolean;
    action: 'ASSIGN';
    alreadyPosted: boolean;
    assignmentPlan: AssignPlan;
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

interface ContractFormState {
    ownerId: string;
    accountId: string;
    underlyingSymbol: string;
    optionType: OptionType;
    side: OptionSide;
    strikePrice: string;
    expiryDate: string;
    contracts: string;
    multiplier: string;
    openPremium: string;
    openFees: string;
    openedAt: string;
    currency: string;
    notes: string;
}

const DIALOG_CLOSEDBY_ATTR = { closedby: 'any' } as Record<string, string>;

function formatNativeCurrency(amount: number, currencyCode: string, maximumFractionDigits = 2): string {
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

function addDaysIso(baseDate: string, days: number): string {
    const d = new Date(`${baseDate}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) {
        const fallback = new Date();
        fallback.setUTCDate(fallback.getUTCDate() + days);
        return fallback.toISOString().slice(0, 10);
    }
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

function getDefaultFormState(ownerId: string, defaultCurrency: string): ContractFormState {
    const today = new Date().toISOString().slice(0, 10);
    return {
        ownerId,
        accountId: '',
        underlyingSymbol: '',
        optionType: 'PUT',
        side: 'SHORT',
        strikePrice: '100',
        expiryDate: addDaysIso(today, 30),
        contracts: '1',
        multiplier: '100',
        openPremium: '2.00',
        openFees: '1.00',
        openedAt: today,
        currency: defaultCurrency || 'USD',
        notes: '',
    };
}

export default function OptionsWheelTab() {
    const { data: session } = useSession();
    const { currency, format } = useCurrency();
    const role = String((session?.user as { role?: string } | undefined)?.role || 'VIEWER').toUpperCase();
    const canWrite = role === 'ADMIN' || role === 'EDITOR';

    const [owners, setOwners] = useState<OwnerOption[]>([]);
    const [accounts, setAccounts] = useState<AccountOption[]>([]);
    const [selectedOwnerId, setSelectedOwnerId] = useState('');

    const [data, setData] = useState<OptionsResponse | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [errorBanner, setErrorBanner] = useState<string | null>(null);
    const [statusBanner, setStatusBanner] = useState<{ tone: 'info' | 'success' | 'error'; text: string } | null>(null);
    const [refreshTick, setRefreshTick] = useState(0);
    const hasLoadedRef = useRef(false);

    // Add / Edit modal
    const formDialogRef = useRef<HTMLDialogElement>(null);
    const [editingItem, setEditingItem] = useState<OptionContractItem | null>(null);
    const [formState, setFormState] = useState<ContractFormState>(() => getDefaultFormState('', 'USD'));
    const [formError, setFormError] = useState<string | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);

    // Delete modal
    const deleteDialogRef = useRef<HTMLDialogElement>(null);
    const [deletingItem, setDeletingItem] = useState<OptionContractItem | null>(null);
    const [isDeleting, setIsDeleting] = useState(false);

    // Lifecycle modal (CLOSE / EXPIRE / ROLL / ASSIGN)
    const lifecycleDialogRef = useRef<HTMLDialogElement>(null);
    const [lifecycleTarget, setLifecycleTarget] = useState<OptionContractItem | null>(null);
    const [lifecycleAction, setLifecycleAction] = useState<LifecycleAction>('ASSIGN');
    const [closePremium, setClosePremium] = useState('0.00');
    const [closeFees, setCloseFees] = useState('0.00');
    const [closedAt, setClosedAt] = useState(() => new Date().toISOString().slice(0, 10));
    const [assignAccountId, setAssignAccountId] = useState('');
    const [rollStrike, setRollStrike] = useState('');
    const [rollExpiry, setRollExpiry] = useState('');
    const [rollPremium, setRollPremium] = useState('');
    const [rollFees, setRollFees] = useState('1.00');
    const [rollContracts, setRollContracts] = useState('1');
    const [assignPreview, setAssignPreview] = useState<AssignDryRunResponse | null>(null);
    const [isLoadingPreview, setIsLoadingPreview] = useState(false);
    const [lifecycleError, setLifecycleError] = useState<string | null>(null);
    const [isCommittingLifecycle, setIsCommittingLifecycle] = useState(false);

    useEffect(() => {
        const cleanups = [
            attachDialogLightDismiss(formDialogRef.current),
            attachDialogLightDismiss(deleteDialogRef.current),
            attachDialogLightDismiss(lifecycleDialogRef.current),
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
                // Fail soft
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
                const params = new URLSearchParams({ currency, status: 'ALL' });
                if (selectedOwnerId) params.set('ownerId', selectedOwnerId);

                const res = await fetch(`/api/instruments/options?${params.toString()}`, {
                    signal: controller.signal,
                    cache: 'no-store',
                });
                if (controller.signal.aborted) return;
                const body = await res.json().catch(() => ({}));
                if (!res.ok) {
                    throw new Error(
                        res.status === 403
                            ? 'Select an accessible household owner above to view option contracts.'
                            : body.error || `Failed to load option contracts (HTTP ${res.status})`
                    );
                }
                hasLoadedRef.current = true;
                setData(body as OptionsResponse);
            } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                setErrorBanner(err instanceof Error ? err.message : 'Unable to load options wheel data.');
            } finally {
                if (!controller.signal.aborted) setIsLoading(false);
            }
        };
        void run();
        return () => controller.abort();
    }, [currency, selectedOwnerId, refreshTick]);

    const openAddModal = () => {
        setEditingItem(null);
        setFormError(null);
        const defaultOwner = selectedOwnerId || owners[0]?.id || '';
        setFormState(getDefaultFormState(defaultOwner, currency || 'USD'));
        formDialogRef.current?.showModal();
    };

    const openEditModal = (item: OptionContractItem) => {
        setEditingItem(item);
        setFormError(null);
        setFormState({
            ownerId: item.ownerId,
            accountId: item.accountId || '',
            underlyingSymbol: item.underlyingSymbol,
            optionType: item.optionType,
            side: item.side,
            strikePrice: String(item.strikePrice),
            expiryDate: item.expiryDate,
            contracts: String(item.contracts),
            multiplier: String(item.multiplier),
            openPremium: String(item.openPremium),
            openFees: String(item.openFees),
            openedAt: item.openedAt,
            currency: item.currency,
            notes: item.notes || '',
        });
        formDialogRef.current?.showModal();
    };

    const handleSubmitContract = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setIsSubmitting(true);
        setFormError(null);
        try {
            const payload: Record<string, unknown> = {
                ownerId: formState.ownerId,
                accountId: formState.accountId || null,
                underlyingSymbol: formState.underlyingSymbol.trim().toUpperCase(),
                optionType: formState.optionType,
                side: formState.side,
                strikePrice: Number(formState.strikePrice),
                expiryDate: formState.expiryDate,
                contracts: Number(formState.contracts),
                multiplier: Number(formState.multiplier) || 100,
                openPremium: Number(formState.openPremium),
                openFees: Number(formState.openFees) || 0,
                openedAt: formState.openedAt,
                currency: formState.currency.trim().toUpperCase(),
                notes: formState.notes.trim() || null,
            };

            const url = editingItem
                ? `/api/instruments/options/${encodeURIComponent(editingItem.id)}`
                : '/api/instruments/options';
            const method = editingItem ? 'PATCH' : 'POST';

            const res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(body.error || `Failed to save contract (HTTP ${res.status})`);
            }
            formDialogRef.current?.close();
            setStatusBanner({
                tone: 'success',
                text: editingItem
                    ? `Updated ${payload.underlyingSymbol} ${payload.optionType} contract.`
                    : `Logged ${payload.side} ${payload.contracts}x ${payload.underlyingSymbol} ${payload.optionType}.`,
            });
            setRefreshTick((t) => t + 1);
        } catch (err) {
            setFormError(err instanceof Error ? err.message : 'Unable to save option contract.');
        } finally {
            setIsSubmitting(false);
        }
    };

    const openDeleteModal = (item: OptionContractItem) => {
        setDeletingItem(item);
        deleteDialogRef.current?.showModal();
    };

    const handleConfirmDelete = async () => {
        if (!deletingItem) return;
        setIsDeleting(true);
        try {
            const res = await fetch(`/api/instruments/options/${encodeURIComponent(deletingItem.id)}`, {
                method: 'DELETE',
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(body.error || `Failed to delete contract (HTTP ${res.status})`);
            }
            deleteDialogRef.current?.close();
            setStatusBanner({
                tone: 'success',
                text: `Deleted ${deletingItem.side} ${deletingItem.contracts}x ${deletingItem.underlyingSymbol} ${deletingItem.optionType}.`,
            });
            setDeletingItem(null);
            setRefreshTick((t) => t + 1);
        } catch (err) {
            setStatusBanner({
                tone: 'error',
                text: err instanceof Error ? err.message : 'Unable to delete contract.',
            });
            deleteDialogRef.current?.close();
        } finally {
            setIsDeleting(false);
        }
    };

    const fetchAssignPreview = useCallback(
        async (target: OptionContractItem, acctId: string, closeDate: string, signal?: AbortSignal) => {
            setIsLoadingPreview(true);
            setLifecycleError(null);
            try {
                const res = await fetch(
                    `/api/instruments/options/${encodeURIComponent(target.id)}/lifecycle`,
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        signal,
                        body: JSON.stringify({
                            action: 'ASSIGN',
                            dryRun: true,
                            closedAt: closeDate,
                            accountId: acctId || null,
                        }),
                    }
                );
                if (signal?.aborted) return;
                const body = await res.json().catch(() => ({}));
                if (!res.ok) {
                    throw new Error(body.error || `Assignment preview failed (HTTP ${res.status})`);
                }
                setAssignPreview(body as AssignDryRunResponse);
            } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                setLifecycleError(err instanceof Error ? err.message : 'Unable to preview assignment.');
            } finally {
                if (!signal?.aborted) setIsLoadingPreview(false);
            }
        },
        []
    );

    const openLifecycleModal = (item: OptionContractItem, action: LifecycleAction) => {
        const today = new Date().toISOString().slice(0, 10);
        setLifecycleTarget(item);
        setLifecycleAction(action);
        setClosePremium(action === 'EXPIRE' ? '0' : '0.50');
        setCloseFees(action === 'EXPIRE' ? '0' : '1.00');
        setClosedAt(today);
        setAssignAccountId(item.accountId || '');
        setRollStrike(String(item.strikePrice));
        setRollExpiry(addDaysIso(item.expiryDate, 30));
        setRollPremium(String(item.openPremium));
        setRollFees(String(item.openFees));
        setRollContracts(String(item.contracts));
        setAssignPreview(null);
        setLifecycleError(null);
        lifecycleDialogRef.current?.showModal();
    };

    useEffect(() => {
        if (!lifecycleTarget || lifecycleAction !== 'ASSIGN') return;
        const controller = new AbortController();
        const run = async () => {
            await fetchAssignPreview(lifecycleTarget, assignAccountId, closedAt, controller.signal);
        };
        void run();
        return () => controller.abort();
    }, [lifecycleTarget, lifecycleAction, assignAccountId, closedAt, fetchAssignPreview]);

    const handleConfirmLifecycle = async () => {
        if (!lifecycleTarget) return;
        setIsCommittingLifecycle(true);
        setLifecycleError(null);
        try {
            const bodyPayload: Record<string, unknown> = {
                action: lifecycleAction,
                dryRun: false,
                closedAt,
            };
            if (lifecycleAction === 'CLOSE' || lifecycleAction === 'ROLL') {
                bodyPayload.closePremium = Number(closePremium) || 0;
                bodyPayload.closeFees = Number(closeFees) || 0;
            }
            if (lifecycleAction === 'ASSIGN') {
                bodyPayload.accountId = assignAccountId || null;
            }
            if (lifecycleAction === 'ROLL') {
                bodyPayload.rollTo = {
                    strikePrice: Number(rollStrike),
                    expiryDate: rollExpiry,
                    openPremium: Number(rollPremium),
                    openFees: Number(rollFees) || 0,
                    contracts: Number(rollContracts) || lifecycleTarget.contracts,
                };
            }

            const res = await fetch(
                `/api/instruments/options/${encodeURIComponent(lifecycleTarget.id)}/lifecycle`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(bodyPayload),
                }
            );
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(body.error || `Lifecycle action failed (HTTP ${res.status})`);
            }

            lifecycleDialogRef.current?.close();
            if (lifecycleAction === 'ASSIGN') {
                const plan = body.assignmentPlan as AssignPlan | undefined;
                setStatusBanner({
                    tone: 'success',
                    text: body.alreadyPosted
                        ? `${lifecycleTarget.underlyingSymbol} assignment was already posted (idempotent importHash).`
                        : `Committed ${lifecycleTarget.underlyingSymbol} assignment: ${plan?.activityType ?? ''} ${plan?.quantity ?? ''} sh @ ${plan ? formatNativeCurrency(plan.effectivePricePerShare, plan.currency, 2) : ''}.`,
                });
            } else if (lifecycleAction === 'ROLL') {
                const net = Number(body.rollSummary?.netCreditNative ?? 0);
                setStatusBanner({
                    tone: 'success',
                    text: `Rolled ${lifecycleTarget.underlyingSymbol} ${lifecycleTarget.optionType} (${net >= 0 ? '+' : ''}${formatNativeCurrency(net, lifecycleTarget.currency, 2)} net).`,
                });
            } else {
                setStatusBanner({
                    tone: 'success',
                    text: `Marked ${lifecycleTarget.underlyingSymbol} ${lifecycleTarget.optionType} as ${lifecycleAction === 'EXPIRE' ? 'EXPIRED' : 'CLOSED'}.`,
                });
            }
            setLifecycleTarget(null);
            setRefreshTick((t) => t + 1);
        } catch (err) {
            setLifecycleError(err instanceof Error ? err.message : 'Unable to commit lifecycle action.');
        } finally {
            setIsCommittingLifecycle(false);
        }
    };

    const getMoneynessBadgeClass = (moneyness: Moneyness) => {
        if (moneyness === 'ITM Assignment Risk') return styles.badgeDanger;
        if (moneyness === 'Near ATM') return styles.badgeWarning;
        if (moneyness === 'OTM Safe' || moneyness === 'ITM Profitable') return styles.badgeSuccess;
        return '';
    };

    const rollPreviewNet = (() => {
        if (!lifecycleTarget || lifecycleAction !== 'ROLL') return 0;
        const mult = lifecycleTarget.multiplier || 100;
        const oldSign = lifecycleTarget.side === 'SHORT' ? -1 : 1;
        const oldCloseCash = oldSign * (Number(closePremium) || 0) * mult * lifecycleTarget.contracts - (Number(closeFees) || 0);
        const newSign = lifecycleTarget.side === 'SHORT' ? 1 : -1;
        const newCnt = Number(rollContracts) || lifecycleTarget.contracts;
        const newOpenCash = newSign * (Number(rollPremium) || 0) * mult * newCnt - (Number(rollFees) || 0);
        return oldCloseCash + newOpenCash;
    })();

    const summary = data?.summary;
    const openContracts = data?.openContracts || [];
    const closedContracts = data?.closedContracts || [];

    return (
        <div className={styles.stack}>
            {/* Toolbar */}
            <section className={styles.toolbar} aria-label="Options wheel controls">
                <div className={styles.toolbarControls}>
                    <label className={styles.fieldGroup} htmlFor="opt-owner-select">
                        <span>Household Owner</span>
                        <select
                            id="opt-owner-select"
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
                    title={canWrite ? 'Log a new option contract' : 'Requires Admin or Editor role'}
                    onClick={openAddModal}
                >
                    <MdAdd size={17} aria-hidden="true" />
                    Log Option Contract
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
                        Missing FX rate(s) for <strong>{data.fxWarnings.join(', ')}</strong> — affected cross-currency totals fell back to 1:1.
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
            <section className={styles.kpiGrid} aria-label="Options wheel summary">
                <article className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>YTD Realized Premium Income</span>
                    <div className={`${styles.kpiValue} ${styles.kpiValueSuccess}`}>
                        {format(summary?.ytdRealizedPremiumDisplay ?? 0, { maximumFractionDigits: 0 })}
                    </div>
                    <div className={styles.kpiSub}>Expired worthless &amp; closed spreads</div>
                </article>

                <article className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Open Collateral / Covered</span>
                    <div className={styles.kpiValue}>
                        {format(summary?.openCollateralDisplay ?? 0, { maximumFractionDigits: 0 })}
                    </div>
                    <div className={styles.kpiSub}>
                        {summary?.openShortPutCount ?? 0} CSP · {summary?.openShortCallCount ?? 0} Covered Call
                        {(summary?.openLongCount ?? 0) > 0 ? ` · ${summary?.openLongCount} Long` : ''}
                    </div>
                </article>

                <article className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Annualized Wheel Yield</span>
                    <div className={`${styles.kpiValue} ${styles.kpiValuePrimary}`}>
                        {(summary?.weightedAnnualizedYieldPct ?? 0).toFixed(1)}%
                    </div>
                    <div className={styles.kpiSub}>Net credit / collateral · time-weighted</div>
                </article>

                <article className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Win Rate (Expired OTM)</span>
                    <div className={styles.kpiValue}>{(summary?.winRatePct ?? 0).toFixed(0)}%</div>
                    <div className={styles.kpiSub}>
                        {summary?.expiredWorthlessCount ?? 0} of {summary?.closedShortCount ?? 0} closed short legs kept full credit
                    </div>
                </article>
            </section>

            {/* Open Option Contracts Table */}
            <section className={styles.tableCard}>
                <div className={styles.tableHeader}>
                    <div>
                        <h2 className={styles.cardTitle}>Open Option Contracts (Covered Calls &amp; Cash-Secured Puts)</h2>
                        <p className={styles.cardSub}>
                            Click <strong>Simulate Assignment</strong> to preview exact CRA IT-479R / IRS Pub. 550 cost-basis folding before committing.
                        </p>
                    </div>
                    <span className={`${styles.pillBadge} ${openContracts.length > 0 ? styles.badgeWarning : ''}`}>
                        {openContracts.length} Open
                    </span>
                </div>

                <div tabIndex={0} role="region" aria-label="Open option contracts table" className={styles.tableScroll}>
                    <table className={styles.table}>
                        <thead>
                            <tr>
                                <th scope="col">Contract &amp; Leg</th>
                                <th scope="col" className={styles.numRight}>Strike vs Spot</th>
                                <th scope="col">Expiry / DTE</th>
                                <th scope="col" className={styles.numRight}>Credit / Cost</th>
                                <th scope="col">Moneyness</th>
                                <th scope="col" className={styles.numRight}>Lifecycle Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {isLoading && !data ? (
                                <tr>
                                    <td colSpan={6} className={styles.emptyState}>
                                        Loading open option contracts…
                                    </td>
                                </tr>
                            ) : openContracts.length === 0 ? (
                                <tr>
                                    <td colSpan={6} className={styles.emptyState}>
                                        No open option contracts. Log a Covered Call or Cash-Secured Put to track your wheel.
                                    </td>
                                </tr>
                            ) : (
                                openContracts.map((o) => {
                                    const creditVal = o.evaluation.netCreditNative;
                                    const roleLabel =
                                        o.side === 'SHORT' && o.optionType === 'PUT'
                                            ? `CSP · ${formatNativeCurrency(o.evaluation.collateralNative, o.currency, 0)} cash secured`
                                            : o.side === 'SHORT' && o.optionType === 'CALL'
                                              ? `Covered by ${o.evaluation.shares} sh ${o.underlyingSymbol}`
                                              : `${o.evaluation.shares} sh notional · Breakeven ${formatNativeCurrency(o.evaluation.breakevenPrice, o.currency, 2)}`;

                                    return (
                                        <tr key={o.id}>
                                            <td>
                                                <div className={styles.grantTitle}>
                                                    {o.side} {o.contracts}x {o.underlyingSymbol}{' '}
                                                    {formatNativeCurrency(o.strikePrice, o.currency, o.strikePrice % 1 === 0 ? 0 : 2)}{' '}
                                                    {o.optionType}
                                                </div>
                                                <div className={styles.grantMeta}>
                                                    {o.owner.name} · {roleLabel}
                                                </div>
                                            </td>
                                            <td className={styles.numRight}>
                                                <div>
                                                    <strong>{formatNativeCurrency(o.strikePrice, o.currency, 2)}</strong>
                                                </div>
                                                <div className={styles.grantMeta}>
                                                    Spot{' '}
                                                    {o.evaluation.spotPrice > 0
                                                        ? formatNativeCurrency(o.evaluation.spotPrice, o.currency, 2)
                                                        : 'N/A'}
                                                </div>
                                            </td>
                                            <td>
                                                <div>
                                                    <strong>{o.expiryDate}</strong>
                                                </div>
                                                <div className={styles.grantMeta}>{o.evaluation.dte} DTE</div>
                                            </td>
                                            <td className={styles.numRight}>
                                                <div className={creditVal >= 0 ? styles.textSuccess : styles.textDanger}>
                                                    <strong>
                                                        {creditVal >= 0 ? '+' : ''}
                                                        {formatNativeCurrency(creditVal, o.currency, 0)}
                                                    </strong>
                                                </div>
                                                <div className={styles.grantMeta}>
                                                    {o.evaluation.annualizedYieldPct.toFixed(1)}% ann.
                                                </div>
                                            </td>
                                            <td>
                                                <span className={`${styles.pillBadge} ${getMoneynessBadgeClass(o.evaluation.moneyness)}`}>
                                                    {o.evaluation.moneyness}
                                                </span>
                                            </td>
                                            <td className={styles.numRight}>
                                                <div className={styles.actionCell}>
                                                    <button
                                                        type="button"
                                                        className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                                        disabled={!canWrite}
                                                        title={canWrite ? 'Close contract' : 'Requires Admin or Editor role'}
                                                        onClick={() => openLifecycleModal(o, 'CLOSE')}
                                                    >
                                                        Close
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                                        disabled={!canWrite}
                                                        title={canWrite ? 'Mark expired worthless' : 'Requires Admin or Editor role'}
                                                        onClick={() => openLifecycleModal(o, 'EXPIRE')}
                                                    >
                                                        Expire
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                                        disabled={!canWrite}
                                                        title={canWrite ? 'Roll contract forward' : 'Requires Admin or Editor role'}
                                                        onClick={() => openLifecycleModal(o, 'ROLL')}
                                                    >
                                                        Roll
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={`${styles.primaryBtn} ${styles.compactBtn}`}
                                                        disabled={!canWrite}
                                                        title={canWrite ? 'Preview CRA/IRS cost-basis folding' : 'Requires Admin or Editor role'}
                                                        onClick={() => openLifecycleModal(o, 'ASSIGN')}
                                                    >
                                                        Simulate Assignment
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={styles.iconBtn}
                                                        disabled={!canWrite}
                                                        aria-label={`Edit ${o.underlyingSymbol} ${o.optionType}`}
                                                        onClick={() => openEditModal(o)}
                                                    >
                                                        <MdEdit size={15} aria-hidden="true" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
                                                        disabled={!canWrite}
                                                        aria-label={`Delete ${o.underlyingSymbol} ${o.optionType}`}
                                                        onClick={() => openDeleteModal(o)}
                                                    >
                                                        <MdDeleteOutline size={15} aria-hidden="true" />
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

            {/* Closed, Rolled & Assigned Wheel Ledger */}
            <section className={styles.tableCard}>
                <div className={styles.tableHeader}>
                    <div>
                        <h2 className={styles.cardTitle}>Closed, Rolled &amp; Assigned Wheel Ledger</h2>
                        <p className={styles.cardSub}>
                            Assigned legs link directly to the underlying security&apos;s adjusted tax-lot history.
                        </p>
                    </div>
                </div>

                <div tabIndex={0} role="region" aria-label="Closed options wheel ledger" className={styles.tableScroll}>
                    <table className={styles.table}>
                        <thead>
                            <tr>
                                <th scope="col">Contract</th>
                                <th scope="col">Outcome</th>
                                <th scope="col" className={styles.numRight}>Realized P&amp;L / Basis Folded</th>
                                <th scope="col">Tax-Lot Adjustment</th>
                                <th scope="col" className={styles.numRight}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {closedContracts.length === 0 ? (
                                <tr>
                                    <td colSpan={5} className={styles.emptyState}>
                                        No closed, rolled, or assigned option legs recorded yet.
                                    </td>
                                </tr>
                            ) : (
                                closedContracts.map((c) => {
                                    const isAssigned = c.status === 'ASSIGNED';
                                    return (
                                        <tr key={c.id}>
                                            <td>
                                                <div className={styles.grantTitle}>
                                                    {c.side} {c.contracts}x {c.underlyingSymbol}{' '}
                                                    {formatNativeCurrency(c.strikePrice, c.currency, c.strikePrice % 1 === 0 ? 0 : 2)}{' '}
                                                    {c.optionType}
                                                </div>
                                                <div className={styles.grantMeta}>
                                                    Exp {c.expiryDate}
                                                    {c.closedAt ? ` · Closed ${c.closedAt}` : ''}
                                                </div>
                                            </td>
                                            <td>
                                                <span
                                                    className={`${styles.pillBadge} ${
                                                        isAssigned
                                                            ? styles.badgePrimary
                                                            : c.status === 'EXPIRED'
                                                              ? styles.badgeSuccess
                                                              : ''
                                                    }`}
                                                >
                                                    {c.status}
                                                </span>
                                            </td>
                                            <td className={styles.numRight}>
                                                {isAssigned ? (
                                                    <strong className={styles.textPrimary}>
                                                        {formatNativeCurrency(c.openPremium, c.currency, 2)}/sh folded
                                                    </strong>
                                                ) : (
                                                    <strong className={c.evaluation.realizedPnlNative >= 0 ? styles.textSuccess : styles.textDanger}>
                                                        {c.evaluation.realizedPnlNative >= 0 ? '+' : ''}
                                                        {formatNativeCurrency(c.evaluation.realizedPnlNative, c.currency, 0)}
                                                    </strong>
                                                )}
                                            </td>
                                            <td>
                                                <span className={styles.grantMeta}>
                                                    {isAssigned ? (
                                                        <>
                                                            Adjusted tax lot posted on{' '}
                                                            <Link
                                                                href={`/analysis/${encodeURIComponent(c.underlyingSymbol)}`}
                                                                className={styles.symbolLink}
                                                            >
                                                                /analysis/{c.underlyingSymbol}
                                                            </Link>
                                                        </>
                                                    ) : c.status === 'ROLLED' ? (
                                                        'Closed leg linked to successor contract roll.'
                                                    ) : c.status === 'EXPIRED' ? (
                                                        'Realized option premium income (no stock lot created).'
                                                    ) : (
                                                        'Closed before expiry.'
                                                    )}
                                                </span>
                                            </td>
                                            <td className={styles.numRight}>
                                                <button
                                                    type="button"
                                                    className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
                                                    disabled={!canWrite}
                                                    aria-label={`Delete ${c.underlyingSymbol} ${c.status} record`}
                                                    onClick={() => openDeleteModal(c)}
                                                >
                                                    <MdDeleteOutline size={15} aria-hidden="true" />
                                                </button>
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
                    ? How does option assignment fold premium into my tax-lot cost basis (CRA &amp; IRS)?
                </summary>
                <p className={styles.detailsBody}>
                    Under both <strong>CRA IT-479R</strong> and <strong>IRS Pub. 550</strong>, when a short option is assigned, the premium you received is <em>not</em> taxed as a separate short-term gain. For a <strong>Short Put assignment</strong>, the premium lowers your share purchase cost basis (<code className={styles.inlineCode}>Strike - Premium + Fees/sh</code>). For a <strong>Short Call assignment</strong>, the premium raises your effective sale proceeds (<code className={styles.inlineCode}>Strike + Premium - Fees/sh</code>). Ascend posts a single adjusted <code className={styles.inlineCode}>BUY</code> or <code className={styles.inlineCode}>SELL</code> activity with deterministic <code className={styles.inlineCode}>importHash</code> idempotency so capital gains are never double-counted.
                </p>
            </details>

            {/* Add / Edit Option Contract Native Dialog */}
            <dialog
                ref={formDialogRef}
                aria-labelledby="opt-form-title"
                className={styles.dialog}
                {...DIALOG_CLOSEDBY_ATTR}
                onClose={() => {
                    if (formDialogRef.current) formDialogRef.current.returnValue = '';
                }}
            >
                <form className={styles.dialogInner} onSubmit={handleSubmitContract}>
                    <div className={styles.dialogHeader}>
                        <div>
                            <h1 id="opt-form-title" className={styles.dialogTitle}>
                                {editingItem ? `Edit ${editingItem.underlyingSymbol} Contract` : 'Log Option Contract'}
                            </h1>
                            <p className={styles.dialogSubtitle}>
                                Track Covered Calls, Cash-Secured Puts, or long legs for wheel yield &amp; basis folding.
                            </p>
                        </div>
                        <button
                            type="button"
                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                            onClick={() => formDialogRef.current?.close()}
                            aria-label="Close option dialog"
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

                        <label className={styles.fieldGroup}>
                            <span>Underlying Symbol</span>
                            <input
                                type="text"
                                className={styles.input}
                                required
                                autoFocus
                                placeholder="e.g. NVDA"
                                value={formState.underlyingSymbol}
                                onChange={(e) =>
                                    setFormState((s) => ({ ...s, underlyingSymbol: e.target.value.toUpperCase() }))
                                }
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
                            <span>Side</span>
                            <select
                                className={styles.select}
                                value={formState.side}
                                onChange={(e) => setFormState((s) => ({ ...s, side: e.target.value as OptionSide }))}
                            >
                                <option value="SHORT">SHORT (Sell to Open)</option>
                                <option value="LONG">LONG (Buy to Open)</option>
                            </select>
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Option Type</span>
                            <select
                                className={styles.select}
                                value={formState.optionType}
                                onChange={(e) =>
                                    setFormState((s) => ({ ...s, optionType: e.target.value as OptionType }))
                                }
                            >
                                <option value="PUT">PUT</option>
                                <option value="CALL">CALL</option>
                            </select>
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Strike Price</span>
                            <input
                                type="number"
                                className={styles.input}
                                required
                                min={0.01}
                                step="any"
                                value={formState.strikePrice}
                                onChange={(e) => setFormState((s) => ({ ...s, strikePrice: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Expiry Date</span>
                            <input
                                type="date"
                                className={styles.input}
                                required
                                value={formState.expiryDate}
                                onChange={(e) => setFormState((s) => ({ ...s, expiryDate: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Contracts</span>
                            <input
                                type="number"
                                className={styles.input}
                                required
                                min={1}
                                step={1}
                                value={formState.contracts}
                                onChange={(e) => setFormState((s) => ({ ...s, contracts: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Multiplier</span>
                            <input
                                type="number"
                                className={styles.input}
                                min={1}
                                step={1}
                                value={formState.multiplier}
                                onChange={(e) => setFormState((s) => ({ ...s, multiplier: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Open Premium (per share)</span>
                            <input
                                type="number"
                                className={styles.input}
                                required
                                min={0}
                                step="0.01"
                                value={formState.openPremium}
                                onChange={(e) => setFormState((s) => ({ ...s, openPremium: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Open Fees (Total)</span>
                            <input
                                type="number"
                                className={styles.input}
                                min={0}
                                step="0.01"
                                value={formState.openFees}
                                onChange={(e) => setFormState((s) => ({ ...s, openFees: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Opened Date</span>
                            <input
                                type="date"
                                className={styles.input}
                                required
                                value={formState.openedAt}
                                onChange={(e) => setFormState((s) => ({ ...s, openedAt: e.target.value }))}
                            />
                        </label>

                        <label className={styles.fieldGroup}>
                            <span>Notes (Optional)</span>
                            <input
                                type="text"
                                className={styles.input}
                                placeholder="Target delta, roll trigger, etc."
                                value={formState.notes}
                                onChange={(e) => setFormState((s) => ({ ...s, notes: e.target.value }))}
                            />
                        </label>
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
                            {isSubmitting ? 'Saving…' : editingItem ? 'Save Changes' : 'Save Contract'}
                        </button>
                    </div>
                </form>
            </dialog>

            {/* Unified Lifecycle Dialog (CLOSE / EXPIRE / ROLL / ASSIGN) */}
            <dialog
                ref={lifecycleDialogRef}
                aria-labelledby="opt-lifecycle-title"
                className={styles.dialog}
                {...DIALOG_CLOSEDBY_ATTR}
                onClose={() => {
                    if (lifecycleDialogRef.current) lifecycleDialogRef.current.returnValue = '';
                }}
            >
                <div className={styles.dialogInner}>
                    <div className={styles.dialogHeader}>
                        <div>
                            <h1 id="opt-lifecycle-title" className={styles.dialogTitle}>
                                {lifecycleAction === 'ASSIGN'
                                    ? 'CRA / IRS Assignment Basis-Folding Simulator'
                                    : lifecycleAction === 'ROLL'
                                      ? 'Roll Option Contract'
                                      : lifecycleAction === 'EXPIRE'
                                        ? 'Expire Option Worthless'
                                        : 'Close Option Contract'}
                            </h1>
                            <p className={styles.dialogSubtitle}>
                                {lifecycleTarget
                                    ? `${lifecycleTarget.side} ${lifecycleTarget.contracts}x ${lifecycleTarget.underlyingSymbol} ${formatNativeCurrency(lifecycleTarget.strikePrice, lifecycleTarget.currency, 2)} ${lifecycleTarget.optionType} · Open ${formatNativeCurrency(lifecycleTarget.openPremium, lifecycleTarget.currency, 2)}/sh`
                                    : ''}
                            </p>
                        </div>
                        <button
                            type="button"
                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                            onClick={() => lifecycleDialogRef.current?.close()}
                            aria-label="Close lifecycle dialog"
                        >
                            <MdClose size={16} aria-hidden="true" />
                        </button>
                    </div>

                    {lifecycleError && (
                        <div role="alert" className={`${styles.banner} ${styles.bannerError}`}>
                            {lifecycleError}
                        </div>
                    )}

                    {lifecycleTarget && (
                        <div className={styles.formGrid}>
                            <label className={styles.fieldGroup}>
                                <span>Action Date</span>
                                <input
                                    type="date"
                                    className={styles.input}
                                    value={closedAt}
                                    onChange={(e) => setClosedAt(e.target.value)}
                                />
                            </label>

                            {lifecycleAction === 'ASSIGN' && (
                                <label className={styles.fieldGroup}>
                                    <span>Destination Account</span>
                                    <select
                                        className={styles.select}
                                        autoFocus
                                        value={assignAccountId}
                                        onChange={(e) => setAssignAccountId(e.target.value)}
                                    >
                                        <option value="">Contract Default / Unlinked</option>
                                        {accounts.map((a) => (
                                            <option key={a.id} value={a.id}>
                                                {a.name} ({a.type})
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            )}

                            {(lifecycleAction === 'CLOSE' || lifecycleAction === 'ROLL') && (
                                <>
                                    <label className={styles.fieldGroup}>
                                        <span>Close Premium (per share)</span>
                                        <input
                                            type="number"
                                            className={styles.input}
                                            min={0}
                                            step="0.01"
                                            autoFocus
                                            value={closePremium}
                                            onChange={(e) => setClosePremium(e.target.value)}
                                        />
                                    </label>
                                    <label className={styles.fieldGroup}>
                                        <span>Close Fees (Total)</span>
                                        <input
                                            type="number"
                                            className={styles.input}
                                            min={0}
                                            step="0.01"
                                            value={closeFees}
                                            onChange={(e) => setCloseFees(e.target.value)}
                                        />
                                    </label>
                                </>
                            )}

                            {lifecycleAction === 'ROLL' && (
                                <>
                                    <label className={styles.fieldGroup}>
                                        <span>New Strike Price</span>
                                        <input
                                            type="number"
                                            className={styles.input}
                                            min={0.01}
                                            step="any"
                                            value={rollStrike}
                                            onChange={(e) => setRollStrike(e.target.value)}
                                        />
                                    </label>
                                    <label className={styles.fieldGroup}>
                                        <span>New Expiry Date</span>
                                        <input
                                            type="date"
                                            className={styles.input}
                                            value={rollExpiry}
                                            onChange={(e) => setRollExpiry(e.target.value)}
                                        />
                                    </label>
                                    <label className={styles.fieldGroup}>
                                        <span>New Open Premium (per share)</span>
                                        <input
                                            type="number"
                                            className={styles.input}
                                            min={0}
                                            step="0.01"
                                            value={rollPremium}
                                            onChange={(e) => setRollPremium(e.target.value)}
                                        />
                                    </label>
                                    <label className={styles.fieldGroup}>
                                        <span>New Open Fees</span>
                                        <input
                                            type="number"
                                            className={styles.input}
                                            min={0}
                                            step="0.01"
                                            value={rollFees}
                                            onChange={(e) => setRollFees(e.target.value)}
                                        />
                                    </label>
                                    <label className={styles.fieldGroup}>
                                        <span>New Contracts</span>
                                        <input
                                            type="number"
                                            className={styles.input}
                                            min={1}
                                            step={1}
                                            value={rollContracts}
                                            onChange={(e) => setRollContracts(e.target.value)}
                                        />
                                    </label>
                                </>
                            )}
                        </div>
                    )}

                    {/* Preview Body */}
                    {lifecycleAction === 'ASSIGN' ? (
                        isLoadingPreview ? (
                            <div className={styles.emptyState}>Computing CRA/IRS basis-folding preview…</div>
                        ) : assignPreview ? (
                            <div className={styles.stack} style={{ gap: '0.65rem' }}>
                                {assignPreview.alreadyPosted && (
                                    <div className={`${styles.banner} ${styles.bannerWarning}`}>
                                        Assignment already posted — re-confirming is a safe no-op.
                                    </div>
                                )}
                                <div className={styles.grantTitle}>
                                    Auto-Generated Activity ({assignPreview.assignmentPlan.activityType}{' '}
                                    {assignPreview.assignmentPlan.quantity} sh {assignPreview.assignmentPlan.symbol})
                                </div>
                                <div className={styles.assignGrid}>
                                    <div className={styles.assignTile}>
                                        <div className={styles.grantMeta}>Raw Strike</div>
                                        <div className={styles.previewStatVal}>
                                            {formatNativeCurrency(
                                                assignPreview.assignmentPlan.strikePrice,
                                                assignPreview.assignmentPlan.currency,
                                                2
                                            )}
                                        </div>
                                    </div>
                                    <div className={styles.assignTile}>
                                        <div className={styles.grantMeta}>Premium Folded</div>
                                        <div className={`${styles.previewStatVal} ${styles.textSuccess}`}>
                                            {formatNativeCurrency(
                                                assignPreview.assignmentPlan.openPremium,
                                                assignPreview.assignmentPlan.currency,
                                                2
                                            )}
                                        </div>
                                    </div>
                                    <div className={`${styles.assignTile} ${styles.assignTilePrimary}`}>
                                        <div className={styles.grantMeta}>
                                            {assignPreview.assignmentPlan.activityType === 'BUY'
                                                ? 'Eff. Tax-Lot Cost'
                                                : 'Eff. Sale Proceeds'}
                                        </div>
                                        <div className={`${styles.previewStatVal} ${styles.textPrimary}`}>
                                            {formatNativeCurrency(
                                                assignPreview.assignmentPlan.effectivePricePerShare,
                                                assignPreview.assignmentPlan.currency,
                                                2
                                            )}
                                            /sh
                                        </div>
                                    </div>
                                </div>
                                <div className={`${styles.banner} ${styles.bannerSuccess}`} style={{ display: 'block' }}>
                                    <strong>
                                        Total{' '}
                                        {assignPreview.assignmentPlan.activityType === 'BUY'
                                            ? 'ACB / FIFO Cost Basis'
                                            : 'Adjusted Proceeds'}
                                        :{' '}
                                        {formatNativeCurrency(
                                            assignPreview.assignmentPlan.totalEffectiveValue,
                                            assignPreview.assignmentPlan.currency,
                                            2
                                        )}
                                    </strong>
                                    <div className={styles.bannerBody}>
                                        Zero standalone option gain booked — compliant with CRA IT-479R &amp; IRS Pub. 550.
                                        Deterministic <code className={styles.inlineCode}>importHash</code>:{' '}
                                        <code className={styles.inlineCode}>{assignPreview.assignmentPlan.importHash}</code>
                                    </div>
                                </div>
                            </div>
                        ) : null
                    ) : lifecycleAction === 'ROLL' && lifecycleTarget ? (
                        <div className={styles.ledgerPreviewRow}>
                            <span>Estimated Net Roll Cash Flow</span>
                            <strong className={rollPreviewNet >= 0 ? styles.textSuccess : styles.textDanger}>
                                {rollPreviewNet >= 0 ? '+' : ''}
                                {formatNativeCurrency(rollPreviewNet, lifecycleTarget.currency, 2)}{' '}
                                ({rollPreviewNet >= 0 ? 'Net Credit' : 'Net Debit'})
                            </strong>
                        </div>
                    ) : lifecycleAction === 'EXPIRE' && lifecycleTarget ? (
                        <div className={`${styles.banner} ${styles.bannerSuccess}`}>
                            Full net credit of{' '}
                            <strong>{formatNativeCurrency(lifecycleTarget.evaluation.netCreditNative, lifecycleTarget.currency, 2)}</strong>{' '}
                            will be realized (no equity lot created).
                        </div>
                    ) : null}

                    <div className={styles.dialogFooter}>
                        <button
                            type="button"
                            className={styles.secondaryBtn}
                            onClick={() => lifecycleDialogRef.current?.close()}
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            className={styles.primaryBtn}
                            disabled={
                                isCommittingLifecycle ||
                                (lifecycleAction === 'ASSIGN' && (isLoadingPreview || !assignPreview || assignPreview.alreadyPosted))
                            }
                            onClick={handleConfirmLifecycle}
                        >
                            {isCommittingLifecycle
                                ? 'Committing…'
                                : lifecycleAction === 'ASSIGN'
                                  ? assignPreview?.alreadyPosted
                                      ? 'Already Assigned'
                                      : 'Commit Assignment'
                                  : lifecycleAction === 'ROLL'
                                    ? 'Confirm Roll'
                                    : lifecycleAction === 'EXPIRE'
                                      ? 'Mark Expired'
                                      : 'Close Contract'}
                        </button>
                    </div>
                </div>
            </dialog>

            {/* Delete Confirmation Native Dialog */}
            <dialog
                ref={deleteDialogRef}
                aria-labelledby="opt-delete-title"
                className={styles.dialog}
                {...DIALOG_CLOSEDBY_ATTR}
                onClose={() => {
                    if (deleteDialogRef.current) deleteDialogRef.current.returnValue = '';
                }}
            >
                <div className={styles.dialogInner}>
                    <div className={styles.dialogHeader}>
                        <div>
                            <h1 id="opt-delete-title" className={styles.dialogTitle}>
                                Delete Option Contract?
                            </h1>
                            <p className={styles.dialogSubtitle}>
                                {deletingItem
                                    ? `${deletingItem.side} ${deletingItem.contracts}x ${deletingItem.underlyingSymbol} ${deletingItem.optionType} will be deleted. Previously posted assignment activities remain in the ledger.`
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
                            {isDeleting ? 'Deleting…' : 'Delete Contract'}
                        </button>
                    </div>
                </div>
            </dialog>
        </div>
    );
}
