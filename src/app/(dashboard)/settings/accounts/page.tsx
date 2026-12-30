'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import styles from '../page.module.css';
import { useSession } from 'next-auth/react';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import { emitLiveSyncEvent } from '@/lib/live-sync';
import { CollapsibleBanner } from '@/components/MotionPrimitives';
import { useModalBehavior } from '@/hooks/useModalBehavior';
import {
    MdAccountBalance,
    MdAccountBalanceWallet,
    MdAdd,
    MdClose,
    MdHelpOutline,
    MdPeople,
    MdStorefront
} from 'react-icons/md';
import { buildTaxStatusMap, type TaxStatus } from '@/lib/contribution-limits';
import { classifyAccountTaxStatus, getTaxStatusLabel } from '@/lib/rebalance-extensions';
import { computeEffectiveCapGainsRatePct, resolveOwnerDefaultTaxRates } from '@/lib/tax-proxy-defaults';
import AccountTypesCard, { type AccountTypeItem } from './_components/AccountTypesCard';

interface UserRecord {
    id: string;
    username: string;
    name?: string | null;
}

interface OwnerRecord {
    id: string;
    name: string;
    slug: string;
    taxJurisdiction: string;
    costBasisMethod: string;
    marginalTaxRate?: number | null;
    capitalGainsInclusion?: number | null;
    color?: string | null;
    isDefault?: boolean;
    _count?: { accounts: number };
}

interface AccountOwnershipRecord {
    ownerId: string;
    ownershipPercent: number;
    owner?: {
        id: string;
        name: string;
        color?: string | null;
        taxJurisdiction?: string;
        costBasisMethod?: string;
    };
}

interface PlatformRecord {
    id: string;
    name: string;
    slug: string;
    currency: string;
}

interface AccountRecord {
    id: string;
    name: string;
    displayName?: string | null;
    type: string;
    currency: string;
    platformId?: string;
    platform: { id?: string; name: string };
    isActive?: boolean;
    cashTrackingMode?: 'HOLDINGS_ONLY' | 'CASH_TRACKED' | string;
    cashAnchorDate?: string | null;
    cashAnchorBalances?: Record<string, number> | null;
    costBasisMethodOverride?: string | null;
    ownerships?: AccountOwnershipRecord[];
}

interface OwnerSplitDraft {
    ownerId: string;
    ownershipPercent: string;
}

interface SessionUser {
    role?: string;
}

const JURISDICTION_OPTIONS = [
    { value: 'CA', label: 'CA (Canada)' },
    { value: 'US', label: 'US (United States)' },
    { value: 'IN', label: 'IN (India)' },
] as const;

const COST_BASIS_OPTIONS = [
    {
        value: 'CRA_ACB',
        label: 'CRA ACB (Pooled)',
        description: 'Canada Average Cost — averages what you paid across all your taxable accounts for the same owner (keeps TFSA/RRSP separate). Standard rule for Canadian taxes.',
    },
    {
        value: 'FIFO',
        label: 'FIFO',
        description: 'First-In, First-Out — sells your oldest shares first. Common default in the US.',
    },
    {
        value: 'HIFO',
        label: 'HIFO',
        description: 'Highest-In, First-Out — sells your most expensive shares first to minimize taxable capital gains right now.',
    },
    {
        value: 'LIFO',
        label: 'LIFO',
        description: 'Last-In, First-Out — sells your newest shares first.',
    },
    {
        value: 'SPEC_ID',
        label: 'Specific ID',
        description: 'Specific Lot — lets you manually pick exactly which past purchase lot you are selling.',
    },
    {
        value: 'INDIA_FIFO',
        label: 'India FIFO',
        description: 'India FIFO (per Demat) — sells your oldest shares first inside each individual Demat account or mutual fund folio.',
    },
] as const;

function getCostBasisInfo(method: string) {
    return COST_BASIS_OPTIONS.find((m) => m.value === method);
}

function defaultMethodForJurisdiction(jurisdiction: string): string {
    if (jurisdiction === 'US') return 'FIFO';
    if (jurisdiction === 'IN') return 'INDIA_FIFO';
    return 'CRA_ACB';
}

function getJurisdictionBadge(jurisdiction: string): string {
    if (jurisdiction === 'US') return 'US';
    if (jurisdiction === 'IN') return 'IN';
    return 'CA';
}

function sumSplitDrafts(drafts: OwnerSplitDraft[]): number {
    return drafts.reduce((sum, d) => {
        const val = Number(d.ownershipPercent);
        return sum + (Number.isFinite(val) ? val : 0);
    }, 0);
}

function buildSplitsPayload(
    drafts: OwnerSplitDraft[]
): { ok: true; payload: Array<{ ownerId: string; ownershipPercent: number }> | undefined } | { ok: false; error: string } {
    const active = drafts.filter((d) => d.ownerId.trim() !== '');
    if (active.length === 0) return { ok: true, payload: undefined };
    const seen = new Set<string>();
    const out: Array<{ ownerId: string; ownershipPercent: number }> = [];
    let sum = 0;
    for (const d of active) {
        const pct = Number(d.ownershipPercent);
        if (seen.has(d.ownerId)) {
            return { ok: false, error: 'Each beneficial owner can only appear once per account.' };
        }
        if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
            return { ok: false, error: 'Each owner split percentage must be between 0.01% and 100%.' };
        }
        seen.add(d.ownerId);
        sum += pct;
        out.push({ ownerId: d.ownerId, ownershipPercent: pct });
    }
    if (Math.abs(sum - 100) > 0.01) {
        return { ok: false, error: `Owner split percentages must sum to 100% (currently ${sum.toFixed(2)}%).` };
    }
    return { ok: true, payload: out };
}

export default function AccountsSettingsPage() {
    const [accounts, setAccounts] = useState<AccountRecord[]>([]);
    const [platforms, setPlatforms] = useState<PlatformRecord[]>([]);
    const [accountTypes, setAccountTypes] = useState<AccountTypeItem[]>([]);
    const [users, setUsers] = useState<UserRecord[]>([]);
    const [owners, setOwners] = useState<OwnerRecord[]>([]);

    // Settings sub-tab state
    const [activeAccountsTab, setActiveAccountsTab] = useState<'accounts' | 'owners'>('accounts');

    // Household Owner CRUD state
    const [newOwnerName, setNewOwnerName] = useState('');
    const [newOwnerJurisdiction, setNewOwnerJurisdiction] = useState('CA');
    const [newOwnerMethod, setNewOwnerMethod] = useState('CRA_ACB');
    const [newOwnerMarginalTax, setNewOwnerMarginalTax] = useState('53.53');
    const [newOwnerInclusion, setNewOwnerInclusion] = useState('50');
    const [editingOwnerId, setEditingOwnerId] = useState<string | null>(null);
    const [editOwnerData, setEditOwnerData] = useState({
        name: '',
        taxJurisdiction: 'CA',
        costBasisMethod: 'CRA_ACB',
        marginalTaxRate: '53.53',
        capitalGainsInclusion: '50',
        color: '#3b82f6',
    });

    // Add account state
    const [newAccountName, setNewAccountName] = useState('');
    const [newAccountDisplayName, setNewAccountDisplayName] = useState('');
    const [isCustomNewAccountName, setIsCustomNewAccountName] = useState(false);
    const [customNewAccountInput, setCustomNewAccountInput] = useState('');
    const [newAccountType, setNewAccountType] = useState('');
    const [newAccountCurrency, setNewAccountCurrency] = useState('USD');
    const [selectedPlatformId, setSelectedPlatformId] = useState('');
    const [newAccountCashMode, setNewAccountCashMode] = useState<'HOLDINGS_ONLY' | 'CASH_TRACKED'>('HOLDINGS_ONLY');
    const [newAccountMethodOverride, setNewAccountMethodOverride] = useState('');
    const [newAccountSplits, setNewAccountSplits] = useState<OwnerSplitDraft[]>([]);

    const [newPlatformName, setNewPlatformName] = useState('');
    const [newPlatformCurrency, setNewPlatformCurrency] = useState('USD');

    const [editingPlatformId, setEditingPlatformId] = useState<string | null>(null);
    const [editPlatformData, setEditPlatformData] = useState<{ name: string; currency: string }>({
        name: '',
        currency: 'USD'
    });

    const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
    const [editAccountData, setEditAccountData] = useState<{
        name: string;
        displayName: string;
        type: string;
        currency: string;
        platformId: string;
        isActive: boolean;
        cashTrackingMode: 'HOLDINGS_ONLY' | 'CASH_TRACKED';
        costBasisMethodOverride: string;
        splits: OwnerSplitDraft[];
    }>({
        name: '',
        displayName: '',
        type: '',
        currency: 'USD',
        platformId: '',
        isActive: true,
        cashTrackingMode: 'HOLDINGS_ONLY',
        costBasisMethodOverride: '',
        splits: [],
    });
    const [isCustomEditAccountName, setIsCustomEditAccountName] = useState(false);
    const [editAccountInitialSplitCount, setEditAccountInitialSplitCount] = useState(0);

    // Cash Balance Snapshot Modal state
    const [snapshotAccount, setSnapshotAccount] = useState<AccountRecord | null>(null);
    const [snapshotDate, setSnapshotDate] = useState('');
    const [snapshotEntries, setSnapshotEntries] = useState<Array<{ currency: string; amount: string }>>([]);
    const [snapshotError, setSnapshotError] = useState<string | null>(null);
    const [isSavingSnapshot, setIsSavingSnapshot] = useState(false);

    const [customOptions, setCustomOptions] = useState<string[]>([]);
    const [errorBanner, setErrorBanner] = useState<string | null>(null);
    const [successBanner, setSuccessBanner] = useState<string | null>(null);

    const { data: session } = useSession();
    const role = (session?.user as SessionUser | undefined)?.role || 'VIEWER';

    const closeSnapshotModal = useCallback(() => {
        if (!isSavingSnapshot) {
            setSnapshotAccount(null);
            setSnapshotError(null);
        }
    }, [isSavingSnapshot]);

    const { handleOverlayPointerDown, handleOverlayPointerUp } = useModalBehavior({
        isOpen: Boolean(snapshotAccount),
        onClose: closeSnapshotModal,
        disabled: isSavingSnapshot,
    });

    const loadAllData = useCallback(async (signal?: AbortSignal) => {
        try {
            const [accRes, platRes, typeRes, userRes, ownerRes] = await Promise.all([
                fetch('/api/accounts?includeInactive=true', { signal, cache: 'no-store' }),
                fetch('/api/platforms', { signal, cache: 'no-store' }),
                fetch('/api/settings/account-types', { signal, cache: 'no-store' }),
                fetch('/api/users', { signal, cache: 'no-store' }).catch(() => null),
                fetch('/api/owners', { signal, cache: 'no-store' }).catch(() => null),
            ]);

            if (signal?.aborted) return;

            if (accRes.ok) {
                const data = await accRes.json();
                if (Array.isArray(data)) setAccounts(data);
            }
            if (platRes.ok) {
                const data = await platRes.json();
                if (Array.isArray(data)) setPlatforms(data);
            }
            if (typeRes.ok) {
                const data = await typeRes.json();
                if (Array.isArray(data)) setAccountTypes(data);
            }
            if (userRes && userRes.ok) {
                const data = await userRes.json();
                if (Array.isArray(data)) setUsers(data);
            }
            if (ownerRes && ownerRes.ok) {
                const data = await ownerRes.json();
                if (Array.isArray(data)) setOwners(data);
            }
        } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') return;
            console.error('Failed to load accounts settings data', err);
        }
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            await loadAllData(controller.signal);
        };
        run();
        return () => controller.abort();
    }, [loadAllData]);

    const handleAddOwner = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!newOwnerName.trim()) {
            setErrorBanner('Owner name is required.');
            return;
        }
        setErrorBanner(null);
        setSuccessBanner(null);
        try {
            const res = await fetch('/api/owners', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: newOwnerName.trim(),
                    taxJurisdiction: newOwnerJurisdiction,
                    costBasisMethod: newOwnerMethod,
                    marginalTaxRate: newOwnerMarginalTax.trim() === '' ? null : Number(newOwnerMarginalTax),
                    capitalGainsInclusion: newOwnerInclusion.trim() === '' ? null : Number(newOwnerInclusion),
                }),
            });
            if (res.ok) {
                setSuccessBanner(`Owner "${newOwnerName.trim()}" added.`);
                setNewOwnerName('');
                await loadAllData();
                emitLiveSyncEvent('PORTFOLIO_UPDATED', { reason: 'owner-created' });
            } else {
                const err = await res.json().catch(() => ({}));
                setErrorBanner(err.error || 'Failed to add owner.');
            }
        } catch (error) {
            console.error('Failed to add owner', error);
            setErrorBanner('Network error while adding owner.');
        }
    };

    const handleUpdateOwner = async () => {
        if (!editingOwnerId) return;
        if (!editOwnerData.name.trim()) {
            setErrorBanner('Owner name is required.');
            return;
        }
        setErrorBanner(null);
        setSuccessBanner(null);
        try {
            const res = await fetch(`/api/owners/${editingOwnerId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: editOwnerData.name.trim(),
                    taxJurisdiction: editOwnerData.taxJurisdiction,
                    costBasisMethod: editOwnerData.costBasisMethod,
                    marginalTaxRate: editOwnerData.marginalTaxRate.trim() === '' ? null : Number(editOwnerData.marginalTaxRate),
                    capitalGainsInclusion: editOwnerData.capitalGainsInclusion.trim() === '' ? null : Number(editOwnerData.capitalGainsInclusion),
                    color: editOwnerData.color,
                }),
            });
            if (res.ok) {
                setEditingOwnerId(null);
                setSuccessBanner('Owner updated.');
                await loadAllData();
                emitLiveSyncEvent('PORTFOLIO_UPDATED', { reason: 'owner-updated' });
            } else {
                const err = await res.json().catch(() => ({}));
                setErrorBanner(err.error || 'Failed to update owner.');
            }
        } catch (error) {
            console.error('Failed to update owner', error);
            setErrorBanner('Network error while updating owner.');
        }
    };

    const handleDeleteOwner = async (id: string) => {
        if (!confirm('Delete this household owner? Owners linked to accounts cannot be deleted.')) return;
        setErrorBanner(null);
        setSuccessBanner(null);
        try {
            const res = await fetch(`/api/owners/${id}`, { method: 'DELETE' });
            if (res.ok) {
                setSuccessBanner('Owner deleted.');
                await loadAllData();
                emitLiveSyncEvent('PORTFOLIO_UPDATED', { reason: 'owner-deleted' });
            } else {
                const err = await res.json().catch(() => ({}));
                setErrorBanner(err.error || 'Failed to delete owner.');
            }
        } catch (error) {
            console.error('Failed to delete owner', error);
            setErrorBanner('Network error while deleting owner.');
        }
    };

    const handleAddPlatform = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!newPlatformName.trim()) return;
        setErrorBanner(null);
        setSuccessBanner(null);

        try {
            const res = await fetch('/api/platforms', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: newPlatformName.trim(), currency: newPlatformCurrency })
            });
            if (res.ok) {
                setNewPlatformName('');
                setSuccessBanner(`Platform "${newPlatformName.trim()}" added.`);
                await loadAllData();
                emitLiveSyncEvent('PORTFOLIO_UPDATED', { reason: 'platform-created' });
            } else {
                const err = await res.json().catch(() => ({}));
                setErrorBanner(err.error || 'Failed to add platform.');
            }
        } catch (error) {
            console.error('Failed to add platform', error);
            setErrorBanner('Network error while adding platform.');
        }
    };

    const handleUpdatePlatform = async () => {
        if (!editingPlatformId || !editPlatformData.name.trim()) return;
        setErrorBanner(null);
        try {
            const res = await fetch(`/api/platforms/${editingPlatformId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: editPlatformData.name.trim(),
                    currency: editPlatformData.currency
                })
            });
            if (res.ok) {
                setEditingPlatformId(null);
                setSuccessBanner('Platform updated.');
                await loadAllData();
                emitLiveSyncEvent('PORTFOLIO_UPDATED', { reason: 'platform-updated' });
            } else {
                const err = await res.json().catch(() => ({}));
                setErrorBanner(err.error || 'Failed to update platform.');
            }
        } catch (error) {
            console.error('Failed to update platform', error);
            setErrorBanner('Network error while updating platform.');
        }
    };

    const handleDeletePlatform = async (id: string) => {
        if (!confirm('Delete this platform? This cannot be undone.')) return;
        setErrorBanner(null);
        setSuccessBanner(null);
        try {
            const res = await fetch(`/api/platforms/${id}`, { method: 'DELETE' });
            if (res.ok) {
                setSuccessBanner('Platform deleted.');
                await loadAllData();
                emitLiveSyncEvent('PORTFOLIO_UPDATED', { reason: 'platform-deleted' });
            } else {
                const err = await res.json().catch(() => ({}));
                setErrorBanner(err.error || 'Failed to delete platform.');
            }
        } catch (error) {
            console.error('Failed to delete platform', error);
            setErrorBanner('Network error while deleting platform.');
        }
    };

    const handleAddAccount = async (e: React.FormEvent) => {
        e.preventDefault();
        const resolvedName = (isCustomNewAccountName ? customNewAccountInput : newAccountName).trim();
        if (!resolvedName || !selectedPlatformId || !newAccountType) {
            setErrorBanner('Please select an account name, account type, and platform.');
            return;
        }
        const splitResult = buildSplitsPayload(newAccountSplits);
        if (!splitResult.ok) {
            setErrorBanner(splitResult.error);
            return;
        }
        setErrorBanner(null);
        setSuccessBanner(null);

        try {
            const res = await fetch('/api/accounts', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: resolvedName,
                    displayName: newAccountDisplayName.trim() || null,
                    type: newAccountType,
                    platformId: selectedPlatformId,
                    currency: newAccountCurrency,
                    cashTrackingMode: newAccountCashMode,
                    costBasisMethodOverride: newAccountMethodOverride || null,
                    ...(splitResult.payload ? { owners: splitResult.payload } : {}),
                })
            });
            if (res.ok) {
                if (isCustomNewAccountName && !customOptions.includes(resolvedName)) {
                    setCustomOptions((prev) => [...prev, resolvedName]);
                }
                setNewAccountName('');
                setNewAccountDisplayName('');
                setCustomNewAccountInput('');
                setIsCustomNewAccountName(false);
                setSelectedPlatformId('');
                setNewAccountCashMode('HOLDINGS_ONLY');
                setNewAccountMethodOverride('');
                setNewAccountSplits([]);
                setSuccessBanner(`Account "${resolvedName}" created.`);
                await loadAllData();
                emitLiveSyncEvent('PORTFOLIO_UPDATED', { reason: 'account-created' });
            } else {
                const err = await res.json().catch(() => ({}));
                setErrorBanner(err.error || 'Failed to add account.');
            }
        } catch (error) {
            console.error('Failed to add account', error);
            setErrorBanner('Network error while adding account.');
        }
    };

    const startEditingAccount = (account: AccountRecord) => {
        const isUser = users.some((u) => u.username === account.name);
        if (!isUser && !customOptions.includes(account.name)) {
            setCustomOptions((prev) => [...prev, account.name]);
        }
        const initialSplits = (account.ownerships || []).map((o) => ({
            ownerId: o.ownerId,
            ownershipPercent: String(o.ownershipPercent),
        }));
        setEditingAccountId(account.id);
        setIsCustomEditAccountName(false);
        setEditAccountInitialSplitCount(initialSplits.length);
        setEditAccountData({
            name: account.name,
            displayName: account.displayName || '',
            type: account.type,
            currency: account.currency,
            platformId: account.platformId || account.platform?.id || '',
            isActive: account.isActive !== false,
            cashTrackingMode: account.cashTrackingMode === 'CASH_TRACKED' ? 'CASH_TRACKED' : 'HOLDINGS_ONLY',
            costBasisMethodOverride: account.costBasisMethodOverride || '',
            splits: initialSplits,
        });
    };

    const handleUpdateAccount = async () => {
        if (!editingAccountId) return;
        if (!editAccountData.name.trim()) {
            setErrorBanner('Account owner key / name is required.');
            return;
        }
        if (!editAccountData.type || !editAccountData.platformId) {
            setErrorBanner('Please select an account type and platform.');
            return;
        }
        const splitResult = buildSplitsPayload(editAccountData.splits);
        if (!splitResult.ok) {
            setErrorBanner(splitResult.error);
            return;
        }
        const clearingAllOwners = editAccountInitialSplitCount > 0 && !splitResult.payload;
        if (clearingAllOwners && role !== 'ADMIN') {
            setErrorBanner('Restricted editors cannot remove all beneficial owners from an account.');
            return;
        }
        setErrorBanner(null);
        setSuccessBanner(null);
        try {
            const res = await fetch(`/api/accounts/${editingAccountId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: editAccountData.name.trim(),
                    displayName: editAccountData.displayName.trim() || null,
                    type: editAccountData.type,
                    platformId: editAccountData.platformId,
                    currency: editAccountData.currency,
                    isActive: editAccountData.isActive,
                    cashTrackingMode: editAccountData.cashTrackingMode,
                    costBasisMethodOverride: editAccountData.costBasisMethodOverride || null,
                    ...(splitResult.payload
                        ? { owners: splitResult.payload }
                        : clearingAllOwners
                          ? { owners: [] }
                          : {}),
                })
            });
            if (res.ok) {
                setEditingAccountId(null);
                setIsCustomEditAccountName(false);
                setEditAccountInitialSplitCount(0);
                setSuccessBanner('Account updated.');
                await loadAllData();
                emitLiveSyncEvent('PORTFOLIO_UPDATED', { reason: 'account-updated' });
            } else {
                const err = await res.json().catch(() => ({}));
                setErrorBanner(err.error || 'Failed to update account.');
            }
        } catch (error) {
            console.error('Failed to update account', error);
            setErrorBanner('Network error while updating account.');
        }
    };

    const openSnapshotModal = (account: AccountRecord) => {
        const parsedExisting = account.cashAnchorDate ? new Date(account.cashAnchorDate) : null;
        const existingDate =
            parsedExisting && !Number.isNaN(parsedExisting.getTime())
                ? parsedExisting.toISOString().slice(0, 10)
                : new Date().toISOString().slice(0, 10);
        const existingBalances = account.cashAnchorBalances && typeof account.cashAnchorBalances === 'object'
            ? Object.entries(account.cashAnchorBalances).map(([currency, amount]) => ({
                  currency,
                  amount: String(amount),
              }))
            : [];
        setSnapshotError(null);
        setSnapshotAccount(account);
        setSnapshotDate(existingDate);
        setSnapshotEntries(
            existingBalances.length > 0
                ? existingBalances
                : [{ currency: account.currency || 'USD', amount: '0' }]
        );
    };

    const handleSaveSnapshot = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!snapshotAccount) return;
        const platformId = snapshotAccount.platformId || snapshotAccount.platform?.id || '';
        if (!platformId) {
            setSnapshotError('Account is missing a valid platform reference.');
            return;
        }
        const balances: Record<string, number> = {};
        for (const row of snapshotEntries) {
            const cur = row.currency.trim().toUpperCase();
            if (!/^[A-Z]{3}$/.test(cur)) {
                setSnapshotError(`Invalid currency code: ${row.currency || '(empty)'}.`);
                return;
            }
            if (Object.prototype.hasOwnProperty.call(balances, cur)) {
                setSnapshotError(`Duplicate currency entry for ${cur}. Each currency can only appear once.`);
                return;
            }
            if (row.amount.trim() === '') {
                setSnapshotError(`Please enter a numeric balance for ${cur}.`);
                return;
            }
            const amt = Number(row.amount);
            if (!Number.isFinite(amt)) {
                setSnapshotError(`Invalid cash snapshot amount for ${cur}.`);
                return;
            }
            balances[cur] = amt;
        }
        if (Object.keys(balances).length === 0) {
            setSnapshotError('Provide at least one currency cash balance.');
            return;
        }

        setIsSavingSnapshot(true);
        setSnapshotError(null);
        setErrorBanner(null);
        setSuccessBanner(null);
        try {
            const res = await fetch(`/api/accounts/${snapshotAccount.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: snapshotAccount.name,
                    displayName: snapshotAccount.displayName || null,
                    type: snapshotAccount.type,
                    platformId,
                    currency: snapshotAccount.currency,
                    isActive: snapshotAccount.isActive !== false,
                    cashTrackingMode: 'CASH_TRACKED',
                    cashAnchorDate: snapshotDate || null,
                    cashAnchorBalances: balances,
                }),
            });
            if (res.ok) {
                setSuccessBanner(`Cash snapshot saved and tracking enabled for "${snapshotAccount.displayName || snapshotAccount.name}".`);
                setSnapshotAccount(null);
                setSnapshotError(null);
                await loadAllData();
                emitLiveSyncEvent('PORTFOLIO_UPDATED', { reason: 'cash-anchor-updated' });
            } else {
                const err = await res.json().catch(() => ({}));
                setSnapshotError(err.error || 'Failed to save cash snapshot.');
            }
        } catch (error) {
            console.error('Failed to save cash snapshot', error);
            setSnapshotError('Network error while saving cash snapshot.');
        } finally {
            setIsSavingSnapshot(false);
        }
    };

    const handleDeleteAccount = async (id: string) => {
        if (!confirm('Delete this account? This cannot be undone.')) return;
        setErrorBanner(null);
        setSuccessBanner(null);
        try {
            const res = await fetch(`/api/accounts/${id}`, { method: 'DELETE' });
            if (res.ok) {
                setSuccessBanner('Account deleted.');
                await loadAllData();
                emitLiveSyncEvent('PORTFOLIO_UPDATED', { reason: 'account-deleted' });
            } else {
                const err = await res.json().catch(() => ({}));
                setErrorBanner(err.error || 'Failed to delete account.');
            }
        } catch (error) {
            console.error('Failed to delete account', error);
            setErrorBanner('Network error while deleting account.');
        }
    };

    const taxStatusMap = useMemo(() => buildTaxStatusMap(accountTypes), [accountTypes]);

    const groupByCurrency = <T extends { currency?: string }>(items: T[]): Array<[string, T[]]> => {
        const map: Record<string, T[]> = {};
        for (const item of items) {
            const curr = item.currency || 'USD';
            if (!map[curr]) map[curr] = [];
            map[curr].push(item);
        }
        return Object.entries(map);
    };

    if (role === 'VIEWER') {
        return (
            <section className={styles.card}>
                <div className={styles.emptyState}>
                    Only Admin or Editor accounts can manage platforms, household owners, and investment accounts.
                </div>
            </section>
        );
    }

    const platformGroups = groupByCurrency(platforms);
    const accountGroups = groupByCurrency(accounts);

    const getTaxPillClass = (status: TaxStatus) => {
        if (status === 'TAX_FREE') return styles.statusPositive;
        if (status === 'TAX_DEFERRED') return styles.statusInfo;
        return styles.statusWarning;
    };

    const renderSplitEditor = (
        drafts: OwnerSplitDraft[],
        onChange: (next: OwnerSplitDraft[]) => void,
        idPrefix: string
    ) => {
        if (owners.length === 0) return null;
        const totalPct = sumSplitDrafts(drafts);
        const isValid = drafts.length === 0 || Math.abs(totalPct - 100) <= 0.01;
        return (
            <div className={styles.jointSplitBox}>
                <div className={styles.jointSplitRow} style={{ justifyContent: 'space-between' }}>
                    <span className={styles.label}>Beneficial Owners &amp; Joint Split (%)</span>
                    <button
                        type="button"
                        className={styles.cancelButton}
                        style={{ minHeight: '30px', padding: '0.2rem 0.55rem', fontSize: '0.78rem' }}
                        onClick={() => {
                            const unused = owners.find((o) => !drafts.some((d) => d.ownerId === o.id));
                            if (!unused) return;
                            onChange([
                                ...drafts,
                                {
                                    ownerId: unused.id,
                                    ownershipPercent: drafts.length === 0 ? '100' : String(Number(Math.max(0, 100 - totalPct).toFixed(2))),
                                },
                            ]);
                        }}
                    >
                        + Add Owner Split
                    </button>
                </div>
                {drafts.length === 0 ? (
                    <span className={styles.inlineHint}>
                        Leave empty for legacy single-owner fallback, or assign owners totaling 100% (e.g., 50/50 Joint).
                    </span>
                ) : (
                    <>
                        {drafts.map((row, idx) => (
                            <div key={`${idPrefix}-${idx}`} className={styles.jointSplitRow}>
                                <select
                                    aria-label={`Owner ${idx + 1}`}
                                    className={styles.select}
                                    style={{ flex: '2 1 140px' }}
                                    value={row.ownerId}
                                    onChange={(e) => {
                                        const next = [...drafts];
                                        next[idx] = { ...row, ownerId: e.target.value };
                                        onChange(next);
                                    }}
                                >
                                    {owners.map((o) => (
                                        <option key={o.id} value={o.id}>
                                            {o.name} ({o.taxJurisdiction})
                                        </option>
                                    ))}
                                </select>
                                <input
                                    type="number"
                                    min={0.01}
                                    max={100}
                                    step={0.01}
                                    aria-label={`Ownership percent for owner ${idx + 1}`}
                                    className={styles.input}
                                    style={{ width: '92px' }}
                                    value={row.ownershipPercent}
                                    onChange={(e) => {
                                        const next = [...drafts];
                                        next[idx] = { ...row, ownershipPercent: e.target.value };
                                        onChange(next);
                                    }}
                                />
                                <span className={styles.inlineHint}>%</span>
                                <button
                                    type="button"
                                    className={styles.deleteButton}
                                    onClick={() => onChange(drafts.filter((_, i) => i !== idx))}
                                >
                                    Remove
                                </button>
                            </div>
                        ))}
                        <span className={isValid ? styles.inlineHint : styles.inlineHintError}>
                            Total allocation: {totalPct.toFixed(2)}% {isValid ? '✓' : '(must equal 100%)'}
                        </span>
                    </>
                )}
            </div>
        );
    };

    return (
        <div className={styles.stack}>
            <CollapsibleBanner isVisible={Boolean(errorBanner)}>
                <div role="alert" className={styles.errorBanner}>
                    <span>{errorBanner}</span>
                    <button
                        type="button"
                        className={styles.iconDismissBtn}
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
                        className={styles.iconDismissBtn}
                        onClick={() => setSuccessBanner(null)}
                        aria-label="Dismiss notification"
                    >
                        <MdClose size={18} aria-hidden="true" />
                    </button>
                </div>
            </CollapsibleBanner>

            <nav className={styles.subTabBar} role="tablist" aria-label="Accounts and owners settings tabs">
                <button
                    type="button"
                    role="tab"
                    aria-selected={activeAccountsTab === 'accounts'}
                    className={`${styles.subTabBtn} ${activeAccountsTab === 'accounts' ? styles.subTabBtnActive : ''}`}
                    onClick={() => setActiveAccountsTab('accounts')}
                >
                    Accounts &amp; Platforms
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={activeAccountsTab === 'owners'}
                    className={`${styles.subTabBtn} ${activeAccountsTab === 'owners' ? styles.subTabBtnActive : ''}`}
                    onClick={() => setActiveAccountsTab('owners')}
                >
                    Owners &amp; Account Types
                </button>
            </nav>

            {activeAccountsTab === 'owners' && (
                /* Household Owners Card */
                <section className={styles.card} aria-label="Household owners and tax jurisdictions">
                    <div className={styles.cardHeader}>
                        <div className={styles.cardTitleGroup}>
                            <h2 className={styles.cardTitle}>
                                <MdPeople size={20} aria-hidden="true" />
                                Household Owners
                            </h2>
                            <p className={styles.cardSubheading}>
                                Define beneficial owners, tax jurisdictions, default cost-basis methods, capital gains tax rates, and badge colors for Joint splits, TLH estimates, and RBAC scoping.
                            </p>
                        </div>
                        <span className={`${styles.statusPill} ${styles.statusNeutral}`}>
                            {owners.length} Owner{owners.length === 1 ? '' : 's'}
                        </span>
                    </div>

                    <form onSubmit={handleAddOwner} className={styles.ownerGridForm}>
                        <div className={styles.field}>
                            <label htmlFor="newOwnerName" className={styles.label}>Owner Name</label>
                            <input
                                id="newOwnerName"
                                type="text"
                                value={newOwnerName}
                                onChange={(e) => setNewOwnerName(e.target.value)}
                                placeholder="e.g. Alex"
                                className={styles.input}
                            />
                        </div>
                        <div className={styles.field}>
                            <label htmlFor="newOwnerJur" className={styles.label}>Jurisdiction</label>
                            <select
                                id="newOwnerJur"
                                value={newOwnerJurisdiction}
                                onChange={(e) => {
                                    const jur = e.target.value;
                                    const defaults = resolveOwnerDefaultTaxRates(jur);
                                    setNewOwnerJurisdiction(jur);
                                    setNewOwnerMethod(defaultMethodForJurisdiction(jur));
                                    setNewOwnerMarginalTax(String(defaults.marginalTaxRate));
                                    setNewOwnerInclusion(String(defaults.capitalGainsInclusion));
                                }}
                                className={styles.select}
                            >
                                {JURISDICTION_OPTIONS.map((j) => (
                                    <option key={j.value} value={j.value}>{j.label}</option>
                                ))}
                            </select>
                        </div>
                        <div className={styles.field}>
                            <label htmlFor="newOwnerMarginalTax" className={styles.label}>Marginal Tax Rate (%)</label>
                            <input
                                id="newOwnerMarginalTax"
                                type="number"
                                min={0}
                                max={100}
                                step="0.01"
                                value={newOwnerMarginalTax}
                                onChange={(e) => setNewOwnerMarginalTax(e.target.value)}
                                className={styles.input}
                            />
                        </div>
                        <div className={styles.field}>
                            <label htmlFor="newOwnerInclusion" className={styles.label}>Cap. Gains Inclusion (%)</label>
                            <input
                                id="newOwnerInclusion"
                                type="number"
                                min={0}
                                max={100}
                                step="0.01"
                                value={newOwnerInclusion}
                                onChange={(e) => setNewOwnerInclusion(e.target.value)}
                                className={styles.input}
                            />
                        </div>
                        <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
                            <p className={styles.costBasisHelp} style={{ margin: '0 0 0.35rem' }}>
                                <strong>Effective Cap. Gains Rate:{' '}
                                {computeEffectiveCapGainsRatePct({
                                    taxJurisdiction: newOwnerJurisdiction,
                                    marginalTaxRate: newOwnerMarginalTax.trim() === '' ? null : Number(newOwnerMarginalTax),
                                    capitalGainsInclusion: newOwnerInclusion.trim() === '' ? null : Number(newOwnerInclusion),
                                }).toFixed(2)}%</strong>{' '}
                                — used for Tax-Loss Harvesting savings estimates (e.g. CA 53.53% &times; 50% inclusion, US 23.8% &times; 100%, IN 12.5% &times; 100%).
                            </p>
                            <label htmlFor="newOwnerMethod" className={styles.label}>Cost Basis Method</label>
                            <select
                                id="newOwnerMethod"
                                value={newOwnerMethod}
                                onChange={(e) => setNewOwnerMethod(e.target.value)}
                                className={styles.select}
                            >
                                {COST_BASIS_OPTIONS.map((m) => (
                                    <option key={m.value} value={m.value}>{m.label}</option>
                                ))}
                            </select>
                            {(() => {
                                const info = getCostBasisInfo(newOwnerMethod);
                                return info ? (
                                    <p className={styles.costBasisHelp} style={{ margin: '0.25rem 0 0' }}>
                                        <strong>{info.label}:</strong> {info.description}
                                    </p>
                                ) : null;
                            })()}
                        </div>
                        <div className={styles.ownerFormActionRow}>
                            <button type="submit" className={styles.button} style={{ marginLeft: 'auto' }}>
                                <MdAdd size={18} aria-hidden="true" />
                                Add Owner
                            </button>
                        </div>
                    </form>

                    <details className={styles.costBasisGuide}>
                        <summary className={styles.costBasisGuideSummary}>
                            <MdHelpOutline size={15} aria-hidden="true" />
                            <span>What do CRA_ACB, FIFO, HIFO, and other cost-basis rules mean?</span>
                        </summary>
                        <ul className={styles.costBasisGuideList}>
                            {COST_BASIS_OPTIONS.map((m) => (
                                <li key={m.value}>
                                    <strong>{m.value} ({m.label}):</strong> {m.description}
                                </li>
                            ))}
                        </ul>
                    </details>

                    {owners.length === 0 ? (
                        <div className={styles.emptyState}>No household owners configured yet.</div>
                    ) : (
                        <ul className={styles.list}>
                            {owners.map((owner) => {
                                const effRate = computeEffectiveCapGainsRatePct({
                                    taxJurisdiction: owner.taxJurisdiction,
                                    marginalTaxRate: owner.marginalTaxRate,
                                    capitalGainsInclusion: owner.capitalGainsInclusion,
                                });
                                return (
                                    <li key={owner.id} className={styles.item}>
                                        {editingOwnerId === owner.id ? (
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', width: '100%' }}>
                                                <div className={styles.editForm}>
                                                    <input
                                                        value={editOwnerData.name}
                                                        onChange={(e) => setEditOwnerData({ ...editOwnerData, name: e.target.value })}
                                                        aria-label="Edit owner name"
                                                        className={styles.input}
                                                        style={{ flex: '2 1 140px' }}
                                                    />
                                                    <select
                                                        value={editOwnerData.taxJurisdiction}
                                                        onChange={(e) => setEditOwnerData({ ...editOwnerData, taxJurisdiction: e.target.value })}
                                                        aria-label="Edit owner jurisdiction"
                                                        className={styles.select}
                                                        style={{ flex: '1 1 110px' }}
                                                    >
                                                        {JURISDICTION_OPTIONS.map((j) => (
                                                            <option key={j.value} value={j.value}>{j.label}</option>
                                                        ))}
                                                    </select>
                                                    <select
                                                        value={editOwnerData.costBasisMethod}
                                                        onChange={(e) => setEditOwnerData({ ...editOwnerData, costBasisMethod: e.target.value })}
                                                        aria-label="Edit owner cost basis method"
                                                        className={styles.select}
                                                        style={{ flex: '1 1 140px' }}
                                                    >
                                                        {COST_BASIS_OPTIONS.map((m) => (
                                                            <option key={m.value} value={m.value}>{m.label}</option>
                                                        ))}
                                                    </select>
                                                    <input
                                                        type="number"
                                                        min={0}
                                                        max={100}
                                                        step="0.01"
                                                        value={editOwnerData.marginalTaxRate}
                                                        onChange={(e) => setEditOwnerData({ ...editOwnerData, marginalTaxRate: e.target.value })}
                                                        aria-label="Edit marginal tax rate percent"
                                                        title="Marginal Tax Rate (%)"
                                                        placeholder="Marginal %"
                                                        className={styles.input}
                                                        style={{ width: '98px' }}
                                                    />
                                                    <input
                                                        type="number"
                                                        min={0}
                                                        max={100}
                                                        step="0.01"
                                                        value={editOwnerData.capitalGainsInclusion}
                                                        onChange={(e) => setEditOwnerData({ ...editOwnerData, capitalGainsInclusion: e.target.value })}
                                                        aria-label="Edit capital gains inclusion percent"
                                                        title="Capital Gains Inclusion (%)"
                                                        placeholder="Incl. %"
                                                        className={styles.input}
                                                        style={{ width: '92px' }}
                                                    />
                                                    <input
                                                        type="color"
                                                        value={editOwnerData.color}
                                                        onChange={(e) => setEditOwnerData({ ...editOwnerData, color: e.target.value })}
                                                        aria-label="Edit owner badge color"
                                                        className={styles.colorInput}
                                                        style={{ width: '48px' }}
                                                    />
                                                    <div className={styles.editActions}>
                                                        <button type="button" onClick={handleUpdateOwner} className={styles.saveButton}>Save</button>
                                                        <button type="button" onClick={() => setEditingOwnerId(null)} className={styles.cancelButton}>Cancel</button>
                                                    </div>
                                                </div>
                                                <p className={styles.costBasisHelp} style={{ margin: 0 }}>
                                                    <strong>Effective Cap. Gains Rate:{' '}
                                                    {computeEffectiveCapGainsRatePct({
                                                        taxJurisdiction: editOwnerData.taxJurisdiction,
                                                        marginalTaxRate: editOwnerData.marginalTaxRate.trim() === '' ? null : Number(editOwnerData.marginalTaxRate),
                                                        capitalGainsInclusion: editOwnerData.capitalGainsInclusion.trim() === '' ? null : Number(editOwnerData.capitalGainsInclusion),
                                                    }).toFixed(2)}%</strong>{' '}
                                                    (Marginal % &times; Inclusion %)
                                                    {(() => {
                                                        const editInfo = getCostBasisInfo(editOwnerData.costBasisMethod);
                                                        return editInfo ? ` · ${editInfo.label}: ${editInfo.description}` : '';
                                                    })()}
                                                </p>
                                            </div>
                                        ) : (
                                            <>
                                                <div className={styles.accountInfo}>
                                                    <span className={styles.accountName} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                                                        <span
                                                            className={styles.ownerColorDot}
                                                            style={{ backgroundColor: owner.color || '#3b82f6' }}
                                                            aria-hidden="true"
                                                        />
                                                        <span>{owner.name}</span>
                                                        <span className={`${styles.statusPill} ${styles.statusInfo}`}>
                                                            {getJurisdictionBadge(owner.taxJurisdiction)}
                                                        </span>
                                                        <span
                                                            className={`${styles.statusPill} ${styles.statusNeutral}`}
                                                            title={getCostBasisInfo(owner.costBasisMethod)?.description}
                                                        >
                                                            {owner.costBasisMethod}
                                                        </span>
                                                        <span
                                                            className={`${styles.statusPill} ${styles.statusNeutral}`}
                                                            title="Effective capital gains tax rate used for Tax-Loss Harvesting savings estimates"
                                                        >
                                                            CG Tax: {effRate.toFixed(2)}%
                                                        </span>
                                                    </span>
                                                    <span className={styles.accountMeta}>
                                                        {owner._count?.accounts ?? 0} linked account{(owner._count?.accounts ?? 0) === 1 ? '' : 's'}
                                                    </span>
                                                </div>
                                                <div className={styles.itemActions}>
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            const defaults = resolveOwnerDefaultTaxRates(owner.taxJurisdiction);
                                                            setEditingOwnerId(owner.id);
                                                            setEditOwnerData({
                                                                name: owner.name,
                                                                taxJurisdiction: owner.taxJurisdiction,
                                                                costBasisMethod: owner.costBasisMethod,
                                                                marginalTaxRate: String(
                                                                    typeof owner.marginalTaxRate === 'number'
                                                                        ? owner.marginalTaxRate
                                                                        : defaults.marginalTaxRate
                                                                ),
                                                                capitalGainsInclusion: String(
                                                                    typeof owner.capitalGainsInclusion === 'number'
                                                                        ? owner.capitalGainsInclusion
                                                                        : defaults.capitalGainsInclusion
                                                                ),
                                                                color: owner.color || '#3b82f6',
                                                            });
                                                        }}
                                                        className={styles.editButton}
                                                    >
                                                        Edit
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleDeleteOwner(owner.id)}
                                                        className={styles.deleteButton}
                                                    >
                                                        Delete
                                                    </button>
                                                </div>
                                            </>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </section>
            )}

            {activeAccountsTab === 'accounts' && (
                /* Platforms Card */
                <section className={styles.card} aria-label="Brokerages and platforms">
                    <div className={styles.cardHeader}>
                        <div className={styles.cardTitleGroup}>
                            <h2 className={styles.cardTitle}>
                                <MdStorefront size={20} aria-hidden="true" />
                                Platforms &amp; Brokerages
                            </h2>
                            <p className={styles.cardSubheading}>
                                Institutions where your investment accounts are held.
                            </p>
                        </div>
                        <span className={`${styles.statusPill} ${styles.statusNeutral}`}>
                            {platforms.length} Platform{platforms.length === 1 ? '' : 's'}
                        </span>
                    </div>

                    <form onSubmit={handleAddPlatform} className={styles.form}>
                        <input
                            type="text"
                            value={newPlatformName}
                            onChange={(e) => setNewPlatformName(e.target.value)}
                            placeholder="New Platform (e.g. Wealthsimple)"
                            aria-label="New platform name"
                            className={styles.input}
                            style={{ flex: '2 1 180px' }}
                        />
                        <select
                            value={newPlatformCurrency}
                            onChange={(e) => setNewPlatformCurrency(e.target.value)}
                            aria-label="New platform currency"
                            className={styles.select}
                            style={{ flex: '1 1 95px' }}
                        >
                            {SUPPORTED_CURRENCIES.map((c) => (
                                <option key={c.code} value={c.code}>{c.code}</option>
                            ))}
                        </select>
                        <button type="submit" className={styles.button}>
                            <MdAdd size={18} aria-hidden="true" />
                            Add
                        </button>
                    </form>

                    {platformGroups.length === 0 ? (
                        <div className={styles.emptyState}>No platforms configured yet.</div>
                    ) : (
                        <div className={styles.groupedStack}>
                            {platformGroups.map(([curr, groupItems]) => (
                                <div key={curr} className={styles.groupSection}>
                                    <div className={styles.groupHeader}>
                                        <span>{curr}</span>
                                        <span>{groupItems.length}</span>
                                    </div>
                                    <ul className={styles.list}>
                                        {groupItems.map((platform) => (
                                            <li key={platform.id} className={styles.item}>
                                                {editingPlatformId === platform.id ? (
                                                    <div className={styles.editForm}>
                                                        <input
                                                            value={editPlatformData.name}
                                                            onChange={(e) => setEditPlatformData({ ...editPlatformData, name: e.target.value })}
                                                            aria-label="Edit platform name"
                                                            className={styles.input}
                                                            style={{ flex: '2 1 150px' }}
                                                        />
                                                        <select
                                                            value={editPlatformData.currency}
                                                            onChange={(e) => setEditPlatformData({ ...editPlatformData, currency: e.target.value })}
                                                            aria-label="Edit platform currency"
                                                            className={styles.select}
                                                            style={{ flex: '1 1 90px' }}
                                                        >
                                                            {SUPPORTED_CURRENCIES.map((c) => (
                                                                <option key={c.code} value={c.code}>{c.code}</option>
                                                            ))}
                                                        </select>
                                                        <div className={styles.editActions}>
                                                            <button type="button" onClick={handleUpdatePlatform} className={styles.saveButton}>Save</button>
                                                            <button type="button" onClick={() => setEditingPlatformId(null)} className={styles.cancelButton}>Cancel</button>
                                                        </div>
                                                    </div>
                                                ) : (
                                                    <>
                                                        <div className={styles.accountInfo}>
                                                            <span className={styles.accountName}>{platform.name}</span>
                                                            <span className={styles.accountMeta}>{platform.currency}</span>
                                                        </div>
                                                        <div className={styles.itemActions}>
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setEditingAccountId(null);
                                                                    setEditingPlatformId(platform.id);
                                                                    setEditPlatformData({ name: platform.name, currency: platform.currency });
                                                                }}
                                                                className={styles.editButton}
                                                            >
                                                                Edit
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => handleDeletePlatform(platform.id)}
                                                                className={styles.deleteButton}
                                                            >
                                                                Delete
                                                            </button>
                                                        </div>
                                                    </>
                                                )}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            )}

            {activeAccountsTab === 'accounts' && (
                /* Accounts Card */
                <section className={styles.card} aria-label="Investment accounts">
                <div className={styles.cardHeader}>
                    <div className={styles.cardTitleGroup}>
                        <h2 className={styles.cardTitle}>
                            <MdAccountBalance size={20} aria-hidden="true" />
                            Accounts
                        </h2>
                        <p className={styles.cardSubheading}>
                            Link account owners, Joint splits, opt-in cash ledgers, tax classifications, and platforms.
                        </p>
                    </div>

                    <span className={`${styles.statusPill} ${styles.statusNeutral}`}>
                        {accounts.length} Total
                    </span>
                </div>

                <form onSubmit={handleAddAccount} className={styles.formColumnWrap}>
                    <div className={styles.accountFormGrid}>
                        <div className={styles.field}>
                            <label htmlFor="newAccountOwner" className={styles.label}>Account Key / Legacy Owner</label>
                            {isCustomNewAccountName ? (
                                <div className={styles.form} style={{ gap: '0.35rem' }}>
                                    <input
                                        type="text"
                                        value={customNewAccountInput}
                                        onChange={(e) => setCustomNewAccountInput(e.target.value)}
                                        placeholder="Enter account name"
                                        className={styles.input}
                                        style={{ flex: 1 }}
                                    />
                                    <button
                                        type="button"
                                        className={styles.cancelButton}
                                        onClick={() => {
                                            setIsCustomNewAccountName(false);
                                            setCustomNewAccountInput('');
                                        }}
                                    >
                                        List
                                    </button>
                                </div>
                            ) : (
                                <select
                                    id="newAccountOwner"
                                    value={newAccountName}
                                    onChange={(e) => {
                                        if (e.target.value === 'CUSTOM_TRIGGER') {
                                            setIsCustomNewAccountName(true);
                                            setNewAccountName('');
                                        } else {
                                            setNewAccountName(e.target.value);
                                        }
                                    }}
                                    className={styles.select}
                                >
                                    <option value="">Select Owner</option>
                                    {users.map((user) => (
                                        <option key={user.id} value={user.username}>
                                            {user.name || user.username}
                                        </option>
                                    ))}
                                    {customOptions.length > 0 && <option disabled>──────────</option>}
                                    {customOptions.map((name) => (
                                        <option key={name} value={name}>{name}</option>
                                    ))}
                                    <option value="CUSTOM_TRIGGER">Custom Name...</option>
                                </select>
                            )}
                        </div>

                        <div className={styles.field}>
                            <label htmlFor="newAccountDisplayName" className={styles.label}>Display Name (Optional)</label>
                            <input
                                id="newAccountDisplayName"
                                type="text"
                                value={newAccountDisplayName}
                                onChange={(e) => setNewAccountDisplayName(e.target.value)}
                                placeholder="e.g. Joint Margin CAD"
                                className={styles.input}
                            />
                        </div>

                        <div className={styles.field}>
                            <label htmlFor="newAccountCurr" className={styles.label}>Currency</label>
                            <select
                                id="newAccountCurr"
                                value={newAccountCurrency}
                                onChange={(e) => {
                                    setNewAccountCurrency(e.target.value);
                                    setNewAccountType('');
                                    setSelectedPlatformId('');
                                }}
                                className={styles.select}
                            >
                                {SUPPORTED_CURRENCIES.map((c) => (
                                    <option key={c.code} value={c.code}>{c.code}</option>
                                ))}
                            </select>
                        </div>

                        <div className={styles.field}>
                            <label htmlFor="newAccountType" className={styles.label}>Account Type</label>
                            <select
                                id="newAccountType"
                                value={newAccountType}
                                onChange={(e) => setNewAccountType(e.target.value)}
                                className={styles.select}
                            >
                                <option value="">Account Type</option>
                                {accountTypes
                                    .filter((t) => t.currency === newAccountCurrency)
                                    .map((type) => (
                                        <option key={type.id} value={type.name}>{type.name}</option>
                                    ))}
                            </select>
                        </div>

                        <div className={styles.field}>
                            <label htmlFor="newAccountPlatform" className={styles.label}>Platform</label>
                            <select
                                id="newAccountPlatform"
                                value={selectedPlatformId}
                                onChange={(e) => setSelectedPlatformId(e.target.value)}
                                className={styles.select}
                            >
                                <option value="">Platform</option>
                                {platforms
                                    .filter((p) => p.currency === newAccountCurrency)
                                    .map((p) => (
                                        <option key={p.id} value={p.id}>{p.name}</option>
                                    ))}
                            </select>
                        </div>

                        <div className={styles.field}>
                            <label htmlFor="newAccountCashMode" className={styles.label}>Cash Ledger Mode</label>
                            <select
                                id="newAccountCashMode"
                                value={newAccountCashMode}
                                onChange={(e) => setNewAccountCashMode(e.target.value === 'CASH_TRACKED' ? 'CASH_TRACKED' : 'HOLDINGS_ONLY')}
                                className={styles.select}
                            >
                                <option value="HOLDINGS_ONLY">Holdings Only (Default)</option>
                                <option value="CASH_TRACKED">Track Cash Balance</option>
                            </select>
                        </div>

                        <div className={styles.field}>
                            <label htmlFor="newAccountMethodOverride" className={styles.label}>Cost Basis Override</label>
                            <select
                                id="newAccountMethodOverride"
                                value={newAccountMethodOverride}
                                onChange={(e) => setNewAccountMethodOverride(e.target.value)}
                                className={styles.select}
                            >
                                <option value="">Inherit Owner Default</option>
                                {COST_BASIS_OPTIONS.map((m) => (
                                    <option key={m.value} value={m.value}>{m.label}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    {renderSplitEditor(newAccountSplits, setNewAccountSplits, 'new-split')}

                    <div className={styles.accountFormFooter}>
                        <button type="submit" className={styles.button}>
                            <MdAdd size={18} aria-hidden="true" />
                            Add Account
                        </button>
                    </div>
                </form>

                {accountGroups.length === 0 ? (
                    <div className={styles.emptyState}>No accounts configured yet.</div>
                    ) : (
                        <div className={styles.groupedStack}>
                            {accountGroups.map(([curr, groupItems]) => (
                                <div key={curr} className={styles.groupSection}>
                                    <div className={styles.groupHeader}>
                                        <span>{curr}</span>
                                        <span>{groupItems.length}</span>
                                    </div>
                                    <ul className={styles.list}>
                                        {groupItems.map((account) => {
                                            const fallbackOwnerDisplay = users.find((u) => u.username === account.name)?.name || account.name;
                                            const titleDisplay = account.displayName || fallbackOwnerDisplay;
                                            const ownerSplits = account.ownerships || [];
                                            const isCashTracked = account.cashTrackingMode === 'CASH_TRACKED';
                                            return (
                                                <li
                                                    key={account.id}
                                                    className={`${styles.item} ${account.isActive === false ? styles.itemInactive : ''}`}
                                                >
                                                    {editingAccountId === account.id ? (
                                                        <div className={styles.editForm} style={{ flexDirection: 'column', alignItems: 'stretch', gap: '0.65rem' }}>
                                                            <div className={styles.editForm}>
                                                                {isCustomEditAccountName ? (
                                                                    <input
                                                                        value={editAccountData.name}
                                                                        onChange={(e) => setEditAccountData({ ...editAccountData, name: e.target.value })}
                                                                        aria-label="Custom account name"
                                                                        className={styles.input}
                                                                        style={{ flex: '2 1 150px' }}
                                                                    />
                                                                ) : (
                                                                    <select
                                                                        value={editAccountData.name}
                                                                        onChange={(e) => {
                                                                            if (e.target.value === 'CUSTOM_TRIGGER') {
                                                                                setIsCustomEditAccountName(true);
                                                                            } else {
                                                                                setEditAccountData({ ...editAccountData, name: e.target.value });
                                                                            }
                                                                        }}
                                                                        aria-label="Account owner"
                                                                        className={styles.select}
                                                                        style={{ flex: '2 1 150px' }}
                                                                    >
                                                                        <option value="">Select Owner</option>
                                                                        {users.map((user) => (
                                                                            <option key={user.id} value={user.username}>
                                                                                {user.name || user.username}
                                                                            </option>
                                                                        ))}
                                                                        {customOptions.length > 0 && <option disabled>──────────</option>}
                                                                        {customOptions.map((name) => (
                                                                            <option key={name} value={name}>{name}</option>
                                                                        ))}
                                                                        <option value="CUSTOM_TRIGGER">Custom Name...</option>
                                                                    </select>
                                                                )}

                                                                <input
                                                                    value={editAccountData.displayName}
                                                                    onChange={(e) => setEditAccountData({ ...editAccountData, displayName: e.target.value })}
                                                                    aria-label="Account display name"
                                                                    placeholder="Display Name (optional)"
                                                                    className={styles.input}
                                                                    style={{ flex: '2 1 140px' }}
                                                                />

                                                                <select
                                                                    value={editAccountData.currency}
                                                                    onChange={(e) => {
                                                                        const nextCurrency = e.target.value;
                                                                        const matchingType = accountTypes.some(
                                                                            (t) => t.currency === nextCurrency && t.name === editAccountData.type
                                                                        );
                                                                        const matchingPlatform = platforms.find(
                                                                            (p) => p.id === editAccountData.platformId && p.currency === nextCurrency
                                                                        );
                                                                        setEditAccountData({
                                                                            ...editAccountData,
                                                                            currency: nextCurrency,
                                                                            type: matchingType ? editAccountData.type : '',
                                                                            platformId: matchingPlatform ? editAccountData.platformId : ''
                                                                        });
                                                                    }}
                                                                    aria-label="Account currency"
                                                                    className={styles.select}
                                                                    style={{ flex: '1 1 85px' }}
                                                                >
                                                                    {SUPPORTED_CURRENCIES.map((c) => (
                                                                        <option key={c.code} value={c.code}>{c.code}</option>
                                                                    ))}
                                                                </select>

                                                                <select
                                                                    value={editAccountData.type}
                                                                    onChange={(e) => setEditAccountData({ ...editAccountData, type: e.target.value })}
                                                                    aria-label="Account type"
                                                                    className={styles.select}
                                                                    style={{ flex: '1 1 115px' }}
                                                                >
                                                                    <option value="">Account Type</option>
                                                                    {accountTypes
                                                                        .filter((t) => t.currency === editAccountData.currency)
                                                                        .map((type) => (
                                                                            <option key={type.id} value={type.name}>{type.name}</option>
                                                                        ))}
                                                                </select>

                                                                <select
                                                                    value={editAccountData.platformId}
                                                                    onChange={(e) => setEditAccountData({ ...editAccountData, platformId: e.target.value })}
                                                                    aria-label="Account platform"
                                                                    className={styles.select}
                                                                    style={{ flex: '1 1 125px' }}
                                                                >
                                                                    <option value="">Platform</option>
                                                                    {platforms
                                                                        .filter((p) => p.currency === editAccountData.currency)
                                                                        .map((p) => (
                                                                            <option key={p.id} value={p.id}>{p.name}</option>
                                                                        ))}
                                                                </select>

                                                                <select
                                                                    value={editAccountData.cashTrackingMode}
                                                                    onChange={(e) =>
                                                                        setEditAccountData({
                                                                            ...editAccountData,
                                                                            cashTrackingMode: e.target.value === 'CASH_TRACKED' ? 'CASH_TRACKED' : 'HOLDINGS_ONLY',
                                                                        })
                                                                    }
                                                                    aria-label="Cash ledger mode"
                                                                    className={styles.select}
                                                                    style={{ flex: '1 1 145px' }}
                                                                >
                                                                    <option value="HOLDINGS_ONLY">Holdings Only</option>
                                                                    <option value="CASH_TRACKED">Track Cash Balance</option>
                                                                </select>

                                                                <select
                                                                    value={editAccountData.costBasisMethodOverride}
                                                                    onChange={(e) => setEditAccountData({ ...editAccountData, costBasisMethodOverride: e.target.value })}
                                                                    aria-label="Cost basis method override"
                                                                    className={styles.select}
                                                                    style={{ flex: '1 1 145px' }}
                                                                >
                                                                    <option value="">Inherit Owner Default</option>
                                                                    {COST_BASIS_OPTIONS.map((m) => (
                                                                        <option key={m.value} value={m.value}>{m.label}</option>
                                                                    ))}
                                                                </select>

                                                                <label className={styles.checkboxWrap}>
                                                                    <input
                                                                        type="checkbox"
                                                                        checked={editAccountData.isActive}
                                                                        onChange={(e) => setEditAccountData({ ...editAccountData, isActive: e.target.checked })}
                                                                    />
                                                                    <span>Active</span>
                                                                </label>
                                                            </div>

                                                            {renderSplitEditor(
                                                                editAccountData.splits,
                                                                (next) => setEditAccountData({ ...editAccountData, splits: next }),
                                                                `edit-split-${account.id}`
                                                            )}

                                                            <div className={styles.editActions}>
                                                                <button type="button" onClick={handleUpdateAccount} className={styles.saveButton}>Save</button>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setEditingAccountId(null);
                                                                        setIsCustomEditAccountName(false);
                                                                    }}
                                                                    className={styles.cancelButton}
                                                                >
                                                                    Cancel
                                                                </button>
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <>
                                                            <div className={styles.accountInfo}>
                                                                <span className={styles.accountName} style={{ flexWrap: 'wrap' }}>
                                                                    <span>{titleDisplay}</span>
                                                                    {account.type && (
                                                                        <>
                                                                            <span className={`${styles.statusPill} ${styles.statusInfo}`}>
                                                                                {account.type}
                                                                            </span>
                                                                            {(() => {
                                                                                const taxStatus = classifyAccountTaxStatus(account.type, taxStatusMap, account.currency);
                                                                                return (
                                                                                    <span className={`${styles.statusPill} ${getTaxPillClass(taxStatus)}`}>
                                                                                        {getTaxStatusLabel(taxStatus)}
                                                                                    </span>
                                                                                );
                                                                            })()}
                                                                        </>
                                                                    )}
                                                                    {isCashTracked && (
                                                                        <span className={`${styles.statusPill} ${styles.statusPositive}`}>
                                                                            Cash Tracked
                                                                        </span>
                                                                    )}
                                                                    {account.costBasisMethodOverride && (
                                                                        <span
                                                                            className={`${styles.statusPill} ${styles.statusNeutral}`}
                                                                            title={getCostBasisInfo(account.costBasisMethodOverride)?.description}
                                                                        >
                                                                            {account.costBasisMethodOverride}
                                                                        </span>
                                                                    )}
                                                                    {account.isActive === false && (
                                                                        <span className={`${styles.statusPill} ${styles.statusNegative}`}>
                                                                            Inactive
                                                                        </span>
                                                                    )}
                                                                </span>
                                                                <span className={styles.accountMeta} style={{ flexWrap: 'wrap' }}>
                                                                    <span>{account.platform?.name || 'No Platform'}</span>
                                                                    <span>&bull;</span>
                                                                    <span>{account.currency}</span>
                                                                    {ownerSplits.length > 0 && (
                                                                        <>
                                                                            <span>&bull;</span>
                                                                            <span>
                                                                                {ownerSplits
                                                                                    .map((o) => `${o.owner?.name || o.ownerId} ${o.ownershipPercent}%`)
                                                                                    .join(' / ')}
                                                                            </span>
                                                                        </>
                                                                    )}
                                                                </span>
                                                            </div>
                                                            <div className={styles.itemActions}>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => openSnapshotModal(account)}
                                                                    className={styles.editButton}
                                                                    title="Set current cash balance snapshot and enable Cash Ledger tracking"
                                                                >
                                                                    <MdAccountBalanceWallet size={15} aria-hidden="true" style={{ marginRight: '0.25rem' }} />
                                                                    Cash Snapshot
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setEditingPlatformId(null);
                                                                        startEditingAccount(account);
                                                                    }}
                                                                    className={styles.editButton}
                                                                >
                                                                    Edit
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleDeleteAccount(account.id)}
                                                                    className={styles.deleteButton}
                                                                >
                                                                    Delete
                                                                </button>
                                                            </div>
                                                        </>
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
            )}

            {activeAccountsTab === 'owners' && (
                <AccountTypesCard
                    accountTypes={accountTypes}
                    canEdit={role === 'ADMIN'}
                    onChanged={async () => {
                        await loadAllData();
                        emitLiveSyncEvent('PORTFOLIO_UPDATED', { reason: 'account-types-updated' });
                    }}
                    onSuccess={(msg) => setSuccessBanner(msg)}
                    onError={(msg) => setErrorBanner(msg)}
                />
            )}

            {/* 1-Click Cash Balance Snapshot Modal */}
            {snapshotAccount && (
                <div
                    className={styles.modalOverlay}
                    onPointerDown={handleOverlayPointerDown}
                    onPointerUp={handleOverlayPointerUp}
                >
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="cash-snapshot-modal-title"
                        className={styles.modalDialog}
                    >
                        <div className={styles.modalHeader}>
                            <div>
                                <h3 id="cash-snapshot-modal-title" className={styles.modalTitle}>
                                    Set Current Cash Balance Snapshot
                                </h3>
                                <p className={styles.cardSubheading}>
                                    {snapshotAccount.displayName || snapshotAccount.name} &bull; {snapshotAccount.type}
                                </p>
                            </div>
                            <button
                                type="button"
                                className={styles.iconDismissBtn}
                                onClick={closeSnapshotModal}
                                aria-label="Close modal"
                            >
                                <MdClose size={20} aria-hidden="true" />
                            </button>
                        </div>

                        <p className={styles.inlineHint}>
                            Saving this snapshot switches the account to <strong>Track Cash Balance</strong> mode. Activities dated strictly <em>before</em> the snapshot date are ignored when computing live cash; trades, dividends, deposits, withdrawals, and FX conversions on or after this date adjust the balance.
                        </p>

                        {snapshotError && (
                            <div role="alert" className={styles.errorBanner}>
                                <span>{snapshotError}</span>
                                <button
                                    type="button"
                                    className={styles.iconDismissBtn}
                                    onClick={() => setSnapshotError(null)}
                                    aria-label="Dismiss snapshot error"
                                >
                                    <MdClose size={16} aria-hidden="true" />
                                </button>
                            </div>
                        )}

                        <form onSubmit={handleSaveSnapshot} className={styles.stack} style={{ gap: '0.85rem' }}>
                            <div className={styles.field}>
                                <label htmlFor="snapshot-anchor-date" className={styles.label}>
                                    Opening Balance Date (UTC)
                                </label>
                                <input
                                    id="snapshot-anchor-date"
                                    type="date"
                                    required
                                    value={snapshotDate}
                                    onChange={(e) => setSnapshotDate(e.target.value)}
                                    className={styles.input}
                                />
                            </div>

                            <div className={styles.jointSplitBox}>
                                <div className={styles.jointSplitRow} style={{ justifyContent: 'space-between' }}>
                                    <span className={styles.label}>Cash Balances by Currency</span>
                                    <button
                                        type="button"
                                        className={styles.cancelButton}
                                        style={{ minHeight: '30px', padding: '0.2rem 0.55rem', fontSize: '0.78rem' }}
                                        disabled={snapshotEntries.length >= SUPPORTED_CURRENCIES.length}
                                        onClick={() =>
                                            setSnapshotEntries((prev) => {
                                                const used = new Set(prev.map((r) => r.currency.toUpperCase()));
                                                const nextCur = SUPPORTED_CURRENCIES.find((c) => !used.has(c.code))?.code;
                                                if (!nextCur) return prev;
                                                return [...prev, { currency: nextCur, amount: '0' }];
                                            })
                                        }
                                    >
                                        + Add Currency
                                    </button>
                                </div>
                                {snapshotEntries.map((row, idx) => (
                                    <div key={`snap-${idx}`} className={styles.jointSplitRow}>
                                        <select
                                            aria-label={`Snapshot currency ${idx + 1}`}
                                            value={row.currency}
                                            onChange={(e) => {
                                                const next = [...snapshotEntries];
                                                next[idx] = { ...row, currency: e.target.value };
                                                setSnapshotEntries(next);
                                            }}
                                            className={styles.select}
                                            style={{ width: '96px' }}
                                        >
                                            {SUPPORTED_CURRENCIES.map((c) => (
                                                <option key={c.code} value={c.code}>{c.code}</option>
                                            ))}
                                        </select>
                                        <input
                                            type="number"
                                            step="0.01"
                                            aria-label={`Snapshot amount ${idx + 1}`}
                                            value={row.amount}
                                            onChange={(e) => {
                                                const next = [...snapshotEntries];
                                                next[idx] = { ...row, amount: e.target.value };
                                                setSnapshotEntries(next);
                                            }}
                                            className={styles.input}
                                            style={{ flex: 1 }}
                                        />
                                        {snapshotEntries.length > 1 && (
                                            <button
                                                type="button"
                                                className={styles.deleteButton}
                                                onClick={() =>
                                                    setSnapshotEntries((prev) => prev.filter((_, i) => i !== idx))
                                                }
                                            >
                                                Remove
                                            </button>
                                        )}
                                    </div>
                                ))}
                            </div>

                            <div className={styles.modalFooter}>
                                <button
                                    type="button"
                                    className={styles.cancelButton}
                                    onClick={closeSnapshotModal}
                                    disabled={isSavingSnapshot}
                                >
                                    Cancel
                                </button>
                                <button type="submit" className={styles.saveButton} disabled={isSavingSnapshot}>
                                    {isSavingSnapshot ? 'Saving...' : 'Save Snapshot & Enable'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}
