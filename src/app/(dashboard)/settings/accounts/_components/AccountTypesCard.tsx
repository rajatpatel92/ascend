'use client';

import { useMemo, useState } from 'react';
import styles from '../../page.module.css';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import {
    MdAccountBalanceWallet,
    MdAdd,
    MdExpandLess,
    MdExpandMore,
} from 'react-icons/md';
import {
    getPresetWindowDates,
    resolveActiveWindows,
    toUtcDateKey,
    type ContributionLimitRecord,
    type LimitWindowPreset,
    type TaxStatus,
} from '@/lib/contribution-limits';

export interface AccountTypeItem {
    id: string;
    name: string;
    currency: string;
    taxStatus?: TaxStatus;
    contributionLimits?: Array<ContributionLimitRecord & { id: string }>;
}

const TAX_STATUS_OPTIONS: ReadonlyArray<{ value: TaxStatus; label: string }> = [
    { value: 'TAX_FREE', label: 'Tax-Free' },
    { value: 'TAX_DEFERRED', label: 'Tax-Deferred' },
    { value: 'TAXABLE', label: 'Taxable' },
];

const WINDOW_PRESETS: ReadonlyArray<{ id: LimitWindowPreset; label: string }> = [
    { id: 'CALENDAR', label: 'Cal Year (Jan 1 – Dec 31)' },
    { id: 'RRSP', label: 'RRSP (+Mar 31)' },
    { id: 'US_IRA', label: 'US IRA (+Apr 15)' },
    { id: 'INDIA_FY', label: 'India FY (Apr 1 – Mar 31)' },
];

function getTaxStatusPillClass(status: TaxStatus | undefined): string {
    if (status === 'TAX_FREE') return styles.statusPositive;
    if (status === 'TAX_DEFERRED') return styles.statusInfo;
    return styles.statusWarning;
}

function getTaxStatusLabel(status: TaxStatus | undefined): string {
    if (status === 'TAX_FREE') return 'Tax-Free';
    if (status === 'TAX_DEFERRED') return 'Tax-Deferred';
    return 'Taxable';
}

function getDefaultWindowForType(name: string, year: number): { windowStart: string; windowEnd: string } {
    const upper = name.trim().toUpperCase();
    if (upper === 'RRSP') return getPresetWindowDates(year, 'RRSP');
    if (upper === 'ROTH IRA' || upper === 'TRADITIONAL IRA') return getPresetWindowDates(year, 'US_IRA');
    if (upper === 'PPF' || upper === 'EPF' || upper === 'NPS') return getPresetWindowDates(year, 'INDIA_FY');
    return getPresetWindowDates(year, 'CALENDAR');
}

interface AccountTypesCardProps {
    accountTypes: AccountTypeItem[];
    canEdit: boolean;
    onChanged: () => Promise<void>;
    onSuccess: (message: string) => void;
    onError: (message: string | null) => void;
}

export default function AccountTypesCard({
    accountTypes,
    canEdit,
    onChanged,
    onSuccess,
    onError,
}: AccountTypesCardProps) {
    const [newAccountTypeName, setNewAccountTypeName] = useState('');
    const [newAccountTypeCurrency, setNewAccountTypeCurrency] = useState('USD');
    const [newAccountTypeTaxStatus, setNewAccountTypeTaxStatus] = useState<TaxStatus>('TAXABLE');

    const [editingId, setEditingId] = useState<string | null>(null);
    const [editName, setEditName] = useState('');
    const [editCurrency, setEditCurrency] = useState('USD');
    const [editTaxStatus, setEditTaxStatus] = useState<TaxStatus>('TAXABLE');

    const currentYear = new Date().getUTCFullYear();
    const [expandedLimitTypeIds, setExpandedLimitTypeIds] = useState<Set<string>>(() => new Set());
    const [limitDrafts, setLimitDrafts] = useState<Record<string, {
        editingLimitId?: string | null;
        taxYear: string;
        limitAmount: string;
        windowStart: string;
        windowEnd: string;
    }>>({});
    const [savingLimitTypeId, setSavingLimitTypeId] = useState<string | null>(null);
    const [busyAccountTypeId, setBusyAccountTypeId] = useState<string | null>(null);
    const [isAddingAccountType, setIsAddingAccountType] = useState(false);

    const todayUtc = useMemo(() => new Date(), []);
    const accountTypeGroups = useMemo(
        () =>
            Object.entries(
                accountTypes.reduce<Record<string, AccountTypeItem[]>>((acc, item) => {
                    const curr = item.currency || 'USD';
                    if (!acc[curr]) acc[curr] = [];
                    acc[curr].push(item);
                    return acc;
                }, {})
            ),
        [accountTypes]
    );

    const cancelEditing = () => {
        setEditingId(null);
    };

    const handleAddAccountType = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!canEdit || !newAccountTypeName.trim() || isAddingAccountType) return;
        setIsAddingAccountType(true);
        onError(null);
        try {
            const res = await fetch('/api/settings/account-types', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: newAccountTypeName.trim(),
                    currency: newAccountTypeCurrency,
                    taxStatus: newAccountTypeTaxStatus,
                }),
            });
            if (res.ok) {
                setNewAccountTypeName('');
                setNewAccountTypeTaxStatus('TAXABLE');
                onSuccess('Account type added.');
                await onChanged();
            } else {
                const body = await res.json().catch(() => ({}));
                onError(body.error || 'Failed to add account type.');
            }
        } catch (error) {
            console.error('Failed to add account type', error);
            onError('Network error while adding account type.');
        } finally {
            setIsAddingAccountType(false);
        }
    };

    const handleUpdateAccountType = async () => {
        if (!canEdit || !editingId || !editName.trim() || busyAccountTypeId) return;
        setBusyAccountTypeId(editingId);
        onError(null);
        try {
            const res = await fetch(`/api/settings/account-types/${editingId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: editName.trim(),
                    currency: editCurrency,
                    taxStatus: editTaxStatus,
                }),
            });
            if (res.ok) {
                cancelEditing();
                onSuccess('Account type updated.');
                await onChanged();
            } else {
                const body = await res.json().catch(() => ({}));
                onError(body.error || 'Failed to update account type.');
            }
        } catch (error) {
            console.error('Failed to update account type', error);
            onError('Failed to update account type.');
        } finally {
            setBusyAccountTypeId(null);
        }
    };

    const handleDeleteAccountType = async (id: string) => {
        if (!canEdit || busyAccountTypeId || !confirm('Delete this account type?')) return;
        setBusyAccountTypeId(id);
        onError(null);
        try {
            const res = await fetch(`/api/settings/account-types/${id}`, { method: 'DELETE' });
            if (res.ok) {
                onSuccess('Account type deleted.');
                await onChanged();
            } else {
                const body = await res.json().catch(() => ({}));
                onError(body.error || 'Failed to delete account type.');
            }
        } catch (error) {
            console.error('Failed to delete account type', error);
            onError('Network error while deleting account type.');
        } finally {
            setBusyAccountTypeId(null);
        }
    };

    const buildDefaultLimitDraft = (type: AccountTypeItem) => {
        const win = getDefaultWindowForType(type.name, currentYear);
        return {
            editingLimitId: null as string | null,
            taxYear: String(currentYear),
            limitAmount: '',
            windowStart: win.windowStart,
            windowEnd: win.windowEnd,
        };
    };

    const getLimitDraft = (type: AccountTypeItem) => limitDrafts[type.id] || buildDefaultLimitDraft(type);

    const updateLimitDraft = (
        type: AccountTypeItem,
        patch: Partial<{ editingLimitId: string | null; taxYear: string; limitAmount: string; windowStart: string; windowEnd: string }>
    ) => {
        setLimitDrafts((prev) => {
            const base = prev[type.id] || buildDefaultLimitDraft(type);
            return { ...prev, [type.id]: { ...base, ...patch } };
        });
    };

    const toggleExpandLimits = (type: AccountTypeItem) => {
        setExpandedLimitTypeIds((prev) => {
            const next = new Set(prev);
            if (next.has(type.id)) next.delete(type.id);
            else next.add(type.id);
            return next;
        });
    };

    const handleSaveLimit = async (type: AccountTypeItem) => {
        if (!canEdit) return;
        const draft = getLimitDraft(type);
        const yearTrimmed = draft.taxYear.trim();
        const amtTrimmed = draft.limitAmount.trim();
        if (!/^\d{4}$/.test(yearTrimmed)) {
            onError('Tax year must be a 4-digit year between 2000 and 2100.');
            return;
        }
        const taxYearNum = Number(yearTrimmed);
        if (!Number.isInteger(taxYearNum) || taxYearNum < 2000 || taxYearNum > 2100) {
            onError('Tax year must be between 2000 and 2100.');
            return;
        }
        if (!amtTrimmed || !/^\d+(\.\d+)?$/.test(amtTrimmed)) {
            onError('Please enter a valid non-negative contribution limit amount.');
            return;
        }
        const limitNum = Number(amtTrimmed);
        if (!Number.isFinite(limitNum) || limitNum < 0) {
            onError('Please enter a valid non-negative contribution limit amount.');
            return;
        }
        if (!draft.windowStart || !draft.windowEnd || draft.windowStart > draft.windowEnd) {
            onError('Contribution window start date must be on or before end date.');
            return;
        }

        setSavingLimitTypeId(type.id);
        onError(null);
        try {
            const isEditing = Boolean(draft.editingLimitId);
            const url = isEditing
                ? `/api/settings/account-types/${type.id}/limits/${draft.editingLimitId}`
                : `/api/settings/account-types/${type.id}/limits`;
            const res = await fetch(url, {
                method: isEditing ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    taxYear: taxYearNum,
                    limitAmount: limitNum,
                    windowStart: draft.windowStart,
                    windowEnd: draft.windowEnd,
                }),
            });
            if (res.ok) {
                const win = getDefaultWindowForType(type.name, currentYear);
                updateLimitDraft(type, {
                    editingLimitId: null,
                    taxYear: String(currentYear),
                    limitAmount: '',
                    windowStart: win.windowStart,
                    windowEnd: win.windowEnd,
                });
                onSuccess(`Saved ${taxYearNum} contribution limit for ${type.name} (${type.currency}).`);
                await onChanged();
            } else {
                const body = await res.json().catch(() => ({}));
                onError(body.error || 'Failed to save contribution limit.');
            }
        } catch (error) {
            console.error('Failed to save contribution limit', error);
            onError('Network error while saving contribution limit.');
        } finally {
            setSavingLimitTypeId(null);
        }
    };

    const handleDeleteLimit = async (type: AccountTypeItem, limitId: string, taxYear: number) => {
        if (!canEdit || !confirm(`Delete the ${taxYear} contribution limit for ${type.name}?`)) return;
        onError(null);
        try {
            const res = await fetch(`/api/settings/account-types/${type.id}/limits/${limitId}`, {
                method: 'DELETE',
            });
            if (res.ok) {
                setLimitDrafts((prev) => {
                    const current = prev[type.id];
                    if (current?.editingLimitId === limitId) {
                        return { ...prev, [type.id]: buildDefaultLimitDraft(type) };
                    }
                    return prev;
                });
                onSuccess(`Deleted ${taxYear} limit for ${type.name}.`);
                await onChanged();
            } else {
                const body = await res.json().catch(() => ({}));
                onError(body.error || 'Failed to delete contribution limit.');
            }
        } catch (error) {
            console.error('Failed to delete contribution limit', error);
            onError('Network error while deleting contribution limit.');
        }
    };

    return (
        <section className={styles.card} aria-label="Account types, tax status, and yearly limits">
            <div className={styles.cardHeader}>
                <div className={styles.cardTitleGroup}>
                    <h2 className={styles.cardTitle}>
                        <MdAccountBalanceWallet size={20} aria-hidden="true" />
                        Account Types, Tax Status &amp; Yearly Limits
                    </h2>
                    <p className={styles.cardSubheading}>
                        Configure each wrapper&apos;s tax implication and annual contribution room (including RRSP/IRA grace-period windows) for Rebalancer routing.
                        {!canEdit && ' (View only — Administrator access required to modify.)'}
                    </p>
                </div>
                <span className={`${styles.statusPill} ${styles.statusNeutral}`}>
                    {accountTypes.length} Type{accountTypes.length === 1 ? '' : 's'}
                </span>
            </div>

            {canEdit && (
                <form onSubmit={handleAddAccountType} className={styles.form}>
                    <input
                        type="text"
                        value={newAccountTypeName}
                        onChange={(e) => setNewAccountTypeName(e.target.value)}
                        placeholder="New Type (e.g. HSA, ISA)"
                        aria-label="New account type name"
                        className={styles.input}
                        style={{ flex: '2 1 180px' }}
                    />
                    <select
                        value={newAccountTypeCurrency}
                        onChange={(e) => setNewAccountTypeCurrency(e.target.value)}
                        aria-label="New account type currency"
                        className={styles.select}
                        style={{ flex: '1 1 95px' }}
                    >
                        {SUPPORTED_CURRENCIES.map((c) => (
                            <option key={c.code} value={c.code}>{c.code}</option>
                        ))}
                    </select>
                    <select
                        value={newAccountTypeTaxStatus}
                        onChange={(e) => setNewAccountTypeTaxStatus(e.target.value as TaxStatus)}
                        aria-label="New account type tax status"
                        className={styles.select}
                        style={{ flex: '1 1 140px' }}
                    >
                        {TAX_STATUS_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                    </select>
                    <button type="submit" className={styles.button} disabled={isAddingAccountType}>
                        <MdAdd size={18} aria-hidden="true" />
                        {isAddingAccountType ? 'Adding...' : 'Add'}
                    </button>
                </form>
            )}

            {accountTypeGroups.length === 0 ? (
                <div className={styles.emptyState}>No account types configured.</div>
            ) : (
                <div className={styles.groupedStack}>
                    {accountTypeGroups.map(([curr, groupItems]) => (
                        <div key={curr} className={styles.groupSection}>
                            <div className={styles.groupHeader}>
                                <span>{curr}</span>
                                <span>{groupItems.length}</span>
                            </div>
                            <ul className={styles.accountTypesGrid}>
                                {groupItems.map((type) => {
                                    const limits = type.contributionLimits || [];
                                    const isExpanded = expandedLimitTypeIds.has(type.id);
                                    const isEditingThis = canEdit && editingId === type.id;
                                    const activeWindows = resolveActiveWindows(limits, todayUtc);
                                    const primaryWin = activeWindows[0];
                                    const draft = getLimitDraft(type);
                                    const draftYearNum = Number.parseInt(draft.taxYear, 10) || currentYear;
                                    const isSavingLimit = savingLimitTypeId === type.id;

                                    return (
                                        <li
                                            key={type.id}
                                            className={`${styles.accountTypeCard} ${isExpanded || isEditingThis ? styles.accountTypeCardExpanded : ''}`}
                                        >
                                            {isEditingThis ? (
                                                <div className={styles.editForm}>
                                                    <input
                                                        value={editName}
                                                        onChange={(e) => setEditName(e.target.value)}
                                                        aria-label="Edit account type name"
                                                        className={styles.input}
                                                        style={{ flex: '2 1 150px' }}
                                                    />
                                                    <select
                                                        value={editCurrency}
                                                        onChange={(e) => setEditCurrency(e.target.value)}
                                                        aria-label="Edit account type currency"
                                                        className={styles.select}
                                                        style={{ flex: '1 1 95px' }}
                                                    >
                                                        {SUPPORTED_CURRENCIES.map((c) => (
                                                            <option key={c.code} value={c.code}>{c.code}</option>
                                                        ))}
                                                    </select>
                                                    <select
                                                        value={editTaxStatus}
                                                        onChange={(e) => setEditTaxStatus(e.target.value as TaxStatus)}
                                                        aria-label="Edit account type tax status"
                                                        className={styles.select}
                                                        style={{ flex: '1 1 135px' }}
                                                    >
                                                        {TAX_STATUS_OPTIONS.map((opt) => (
                                                            <option key={opt.value} value={opt.value}>{opt.label}</option>
                                                        ))}
                                                    </select>
                                                    <div className={styles.editActions}>
                                                        <button type="button" onClick={handleUpdateAccountType} className={styles.saveButton} disabled={busyAccountTypeId === type.id}>
                                                            {busyAccountTypeId === type.id ? 'Saving...' : 'Save'}
                                                        </button>
                                                        <button type="button" onClick={cancelEditing} className={styles.cancelButton} disabled={busyAccountTypeId === type.id}>
                                                            Cancel
                                                        </button>
                                                    </div>
                                                </div>
                                            ) : (
                                                <>
                                                    <div className={styles.accountTypeTopRow}>
                                                        <span className={styles.accountTypeTitle} title={type.name}>
                                                            {type.name}
                                                            <span className={styles.accountTypeCurr}>({type.currency})</span>
                                                        </span>
                                                        <span className={`${styles.statusPill} ${getTaxStatusPillClass(type.taxStatus)}`}>
                                                            {getTaxStatusLabel(type.taxStatus)}
                                                        </span>
                                                    </div>

                                                    <div
                                                        className={`${styles.accountTypeLimitLine} ${
                                                            primaryWin
                                                                ? primaryWin.isStaleLimit
                                                                    ? styles.accountTypeLimitWarning
                                                                    : ''
                                                                : styles.accountTypeLimitMuted
                                                        }`}
                                                    >
                                                        {primaryWin
                                                            ? primaryWin.isStaleLimit
                                                                ? `Stale: ${type.currency} ${primaryWin.limitAmount.toLocaleString()} — Add ${currentYear}`
                                                                : `${type.currency} ${primaryWin.limitAmount.toLocaleString()} / ${primaryWin.taxYear}`
                                                            : 'Unlimited contributions'}
                                                    </div>

                                                    <div className={styles.accountTypeFooter}>
                                                        <span className={styles.accountTypeWindow}>
                                                            {primaryWin
                                                                ? `${toUtcDateKey(primaryWin.windowStart)} – ${toUtcDateKey(primaryWin.windowEnd)}`
                                                                : 'No annual cap'}
                                                        </span>
                                                        <div className={styles.accountTypeFooterActions}>
                                                            <button
                                                                type="button"
                                                                onClick={() => toggleExpandLimits(type)}
                                                                className={styles.manageLimitsBtn}
                                                                aria-expanded={isExpanded}
                                                            >
                                                                <span>
                                                                    {isExpanded
                                                                        ? 'Hide Limits'
                                                                        : `${canEdit ? 'Manage' : 'View'} Limits${limits.length > 0 ? ` (${limits.length})` : ''}`}
                                                                </span>
                                                                {isExpanded ? <MdExpandLess size={15} aria-hidden="true" /> : <MdExpandMore size={15} aria-hidden="true" />}
                                                            </button>
                                                            {canEdit && (
                                                                <>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => {
                                                                            setEditingId(type.id);
                                                                            setEditName(type.name);
                                                                            setEditCurrency(type.currency);
                                                                            setEditTaxStatus(type.taxStatus || 'TAXABLE');
                                                                        }}
                                                                        className={styles.cardTextBtn}
                                                                    >
                                                                        Edit
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleDeleteAccountType(type.id)}
                                                                        className={`${styles.cardTextBtn} ${styles.cardTextBtnDanger}`}
                                                                        disabled={busyAccountTypeId === type.id}
                                                                    >
                                                                        {busyAccountTypeId === type.id ? '...' : 'Delete'}
                                                                    </button>
                                                                </>
                                                            )}
                                                        </div>
                                                    </div>
                                                </>
                                            )}

                                            {isExpanded && (
                                                <div className={styles.limitsPanel} aria-label={`Contribution limits for ${type.name}`}>
                                                    <div className={styles.limitsHeader}>
                                                        <span className={styles.limitsTitle}>
                                                            Yearly Contribution Limits ({type.currency}) &bull; Per Owner
                                                        </span>
                                                        <span className={styles.fieldHint}>
                                                            Supports overlapping grace windows (e.g., RRSP Jan 1 – Mar 31 next year).
                                                        </span>
                                                    </div>

                                                    {limits.length > 0 ? (
                                                        <div className={styles.limitsTableWrap}>
                                                            <table className={styles.limitsTable}>
                                                                <thead>
                                                                    <tr>
                                                                        <th>Tax Year</th>
                                                                        <th>Annual Limit</th>
                                                                        <th>Contribution Window</th>
                                                                        {canEdit && <th style={{ textAlign: 'right' }}>Actions</th>}
                                                                    </tr>
                                                                </thead>
                                                                <tbody>
                                                                    {limits.map((lim) => (
                                                                        <tr key={lim.id}>
                                                                            <td><strong>{lim.taxYear}</strong></td>
                                                                            <td>{type.currency} {Number(lim.limitAmount).toLocaleString()}</td>
                                                                            <td>{toUtcDateKey(lim.windowStart)} &rarr; {toUtcDateKey(lim.windowEnd)}</td>
                                                                            {canEdit && (
                                                                                <td style={{ textAlign: 'right' }}>
                                                                                    <div className={styles.itemActions} style={{ justifyContent: 'flex-end' }}>
                                                                                        <button
                                                                                            type="button"
                                                                                            className={styles.editButton}
                                                                                            onClick={() =>
                                                                                                updateLimitDraft(type, {
                                                                                                    editingLimitId: lim.id,
                                                                                                    taxYear: String(lim.taxYear),
                                                                                                    limitAmount: String(lim.limitAmount),
                                                                                                    windowStart: toUtcDateKey(lim.windowStart),
                                                                                                    windowEnd: toUtcDateKey(lim.windowEnd),
                                                                                                })
                                                                                            }
                                                                                        >
                                                                                            Edit
                                                                                        </button>
                                                                                        <button
                                                                                            type="button"
                                                                                            className={styles.deleteButton}
                                                                                            onClick={() => void handleDeleteLimit(type, lim.id, lim.taxYear)}
                                                                                        >
                                                                                            Delete
                                                                                        </button>
                                                                                    </div>
                                                                                </td>
                                                                            )}
                                                                        </tr>
                                                                    ))}
                                                                </tbody>
                                                            </table>
                                                        </div>
                                                    ) : (
                                                        <div className={styles.fieldHint}>
                                                            No yearly limits configured yet. Leave empty for unlimited contributions.
                                                        </div>
                                                    )}

                                                    {canEdit && (
                                                        <>
                                                            <div className={styles.limitPresetRow}>
                                                                <span className={styles.limitPresetLabel}>Window Preset:</span>
                                                                {WINDOW_PRESETS.map((preset) => {
                                                                    const expected = getPresetWindowDates(draftYearNum, preset.id);
                                                                    const isActive =
                                                                        draft.windowStart === expected.windowStart &&
                                                                        draft.windowEnd === expected.windowEnd;
                                                                    return (
                                                                        <button
                                                                            key={preset.id}
                                                                            type="button"
                                                                            className={styles.chipBtn}
                                                                            aria-pressed={isActive}
                                                                            onClick={() => updateLimitDraft(type, expected)}
                                                                        >
                                                                            {preset.label}
                                                                        </button>
                                                                    );
                                                                })}
                                                            </div>

                                                            <div className={styles.limitFormGrid}>
                                                                <div className={styles.field}>
                                                                    <label className={styles.label} htmlFor={`limit-year-${type.id}`}>Tax Year</label>
                                                                    <input
                                                                        id={`limit-year-${type.id}`}
                                                                        type="number"
                                                                        min={2000}
                                                                        max={2100}
                                                                        value={draft.taxYear}
                                                                        onChange={(e) => {
                                                                            const nextYearStr = e.target.value;
                                                                            const nextYear = Number.parseInt(nextYearStr, 10);
                                                                            if (Number.isInteger(nextYear) && nextYear >= 2000 && nextYear <= 2100 && !draft.editingLimitId) {
                                                                                const match = WINDOW_PRESETS.find((p) => {
                                                                                    const exp = getPresetWindowDates(draftYearNum, p.id);
                                                                                    return draft.windowStart === exp.windowStart && draft.windowEnd === exp.windowEnd;
                                                                                });
                                                                                if (match) {
                                                                                    const nextWin = getPresetWindowDates(nextYear, match.id);
                                                                                    updateLimitDraft(type, { taxYear: nextYearStr, ...nextWin });
                                                                                    return;
                                                                                }
                                                                            }
                                                                            updateLimitDraft(type, { taxYear: nextYearStr });
                                                                        }}
                                                                        className={`${styles.input} ${styles.limitInput}`}
                                                                    />
                                                                </div>
                                                                <div className={styles.field}>
                                                                    <label className={styles.label} htmlFor={`limit-amt-${type.id}`}>Limit ({type.currency})</label>
                                                                    <input
                                                                        id={`limit-amt-${type.id}`}
                                                                        type="number"
                                                                        min={0}
                                                                        step="any"
                                                                        placeholder="e.g. 7000"
                                                                        value={draft.limitAmount}
                                                                        onChange={(e) => updateLimitDraft(type, { limitAmount: e.target.value })}
                                                                        className={`${styles.input} ${styles.limitInput}`}
                                                                    />
                                                                </div>
                                                                <div className={styles.field}>
                                                                    <label className={styles.label} htmlFor={`limit-start-${type.id}`}>Window Start</label>
                                                                    <input
                                                                        id={`limit-start-${type.id}`}
                                                                        type="date"
                                                                        value={draft.windowStart}
                                                                        onChange={(e) => updateLimitDraft(type, { windowStart: e.target.value })}
                                                                        className={`${styles.input} ${styles.limitInput}`}
                                                                    />
                                                                </div>
                                                                <div className={styles.field}>
                                                                    <label className={styles.label} htmlFor={`limit-end-${type.id}`}>Window End</label>
                                                                    <input
                                                                        id={`limit-end-${type.id}`}
                                                                        type="date"
                                                                        value={draft.windowEnd}
                                                                        onChange={(e) => updateLimitDraft(type, { windowEnd: e.target.value })}
                                                                        className={`${styles.input} ${styles.limitInput}`}
                                                                    />
                                                                </div>
                                                                <div className={styles.itemActions} style={{ alignSelf: 'end' }}>
                                                                    <button
                                                                        type="button"
                                                                        className={`${styles.button} ${styles.compactBtn}`}
                                                                        disabled={isSavingLimit}
                                                                        onClick={() => void handleSaveLimit(type)}
                                                                    >
                                                                        {isSavingLimit ? 'Saving...' : draft.editingLimitId ? 'Update Year' : 'Save Year'}
                                                                    </button>
                                                                    {draft.editingLimitId && (
                                                                        <button
                                                                            type="button"
                                                                            className={styles.cancelButton}
                                                                            onClick={() => {
                                                                                const win = getDefaultWindowForType(type.name, currentYear);
                                                                                updateLimitDraft(type, {
                                                                                    editingLimitId: null,
                                                                                    taxYear: String(currentYear),
                                                                                    limitAmount: '',
                                                                                    ...win,
                                                                                });
                                                                            }}
                                                                        >
                                                                            Cancel
                                                                        </button>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        </>
                                                    )}
                                                </div>
                                            )}
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    ))}
                </div>
            )}
        </section>
    );
}
