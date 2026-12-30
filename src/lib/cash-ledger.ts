import { normalizeActivityType } from './activity-helpers.ts';

export interface CashLedgerAccountInput {
    id: string;
    name?: string | null;
    displayName?: string | null;
    type?: string | null;
    currency: string;
    cashTrackingMode?: string | null;
    cashAnchorDate?: Date | string | null;
    cashAnchorBalances?: unknown;
}

export interface CashLedgerActivityInput {
    id?: string;
    accountId?: string | null;
    investmentId?: string | null;
    type: string;
    date: Date | string;
    quantity: number;
    price: number;
    fee?: number | null;
    currency?: string | null;
    meta?: unknown;
}

export interface AccountCashBalanceResult {
    accountId: string;
    accountLabel: string;
    tracked: boolean;
    anchorDate: string | null;
    balancesByCurrency: Record<string, number>;
}

const MS_PER_DAY = 86_400_000;
const CASH_DUST_EPS = 1e-6;

function toIsoDay(input: Date | string | null | undefined): string {
    if (!input) return '';
    if (typeof input === 'string') {
        const trimmed = input.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
        const d = new Date(trimmed);
        return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
    }
    if (input instanceof Date && !Number.isNaN(input.getTime())) {
        return input.toISOString().slice(0, 10);
    }
    return '';
}

function parseAnchorBalances(raw: unknown, fallbackCurrency: string): Record<string, number> {
    const out: Record<string, number> = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
            const cur = k.trim().toUpperCase();
            const num = Number(v);
            if (cur && Number.isFinite(num)) {
                out[cur] = num;
            }
        }
    }
    if (Object.keys(out).length === 0) {
        out[(fallbackCurrency || 'USD').trim().toUpperCase()] = 0;
    }
    return out;
}

function dayDiff(laterIso: string, earlierIso: string): number {
    const l = Date.parse(`${laterIso}T00:00:00Z`);
    const e = Date.parse(`${earlierIso}T00:00:00Z`);
    if (!Number.isFinite(l) || !Number.isFinite(e)) return Number.POSITIVE_INFINITY;
    return Math.round((l - e) / MS_PER_DAY);
}

/**
 * Computes opt-in Dual-Mode account cash balances.
 * - HOLDINGS_ONLY (default): always returns `{ tracked: false, balancesByCurrency: {} }`
 *   so legacy accounts never display phantom negative cash.
 * - CASH_TRACKED: seeds from `cashAnchorBalances` on/after `cashAnchorDate`, applies trades,
 *   dividends, ROC, pure cash flows, FX_CONVERSIONs, and applies the Paired-Dividend DRIP guard
 *   (DRIP only debits cash when paired with a DIVIDEND for the same account+security within [-1, +5] days).
 */
export function computeAccountCashBalances(
    accounts: CashLedgerAccountInput[],
    activities: CashLedgerActivityInput[]
): Map<string, AccountCashBalanceResult> {
    const result = new Map<string, AccountCashBalanceResult>();
    const trackedAccounts = new Map<string, CashLedgerAccountInput>();

    for (const acc of accounts) {
        const label = (acc.displayName || acc.name || acc.id).trim() || acc.id;
        if (acc.cashTrackingMode !== 'CASH_TRACKED') {
            result.set(acc.id, {
                accountId: acc.id,
                accountLabel: label,
                tracked: false,
                anchorDate: null,
                balancesByCurrency: {},
            });
        } else {
            trackedAccounts.set(acc.id, acc);
        }
    }

    if (trackedAccounts.size === 0) {
        return result;
    }

    // Group activities by tracked accountId
    const byAccount = new Map<string, Array<{ act: CashLedgerActivityInput; isoDay: string; normType: string; idx: number }>>();
    activities.forEach((act, idx) => {
        if (!act.accountId || !trackedAccounts.has(act.accountId)) return;
        const isoDay = toIsoDay(act.date);
        const normType = normalizeActivityType(act.type);
        const list = byAccount.get(act.accountId) || [];
        list.push({ act, isoDay, normType, idx });
        byAccount.set(act.accountId, list);
    });

    for (const [accountId, acc] of trackedAccounts.entries()) {
        const label = (acc.displayName || acc.name || accountId).trim() || accountId;
        const anchorDate = toIsoDay(acc.cashAnchorDate);
        const balances = parseAnchorBalances(acc.cashAnchorBalances, acc.currency);
        const rows = (byAccount.get(accountId) || [])
            .filter((row) => !anchorDate || (Boolean(row.isoDay) && row.isoDay >= anchorDate))
            .sort((a, b) => a.isoDay.localeCompare(b.isoDay) || a.idx - b.idx);

        // Pre-index DIVIDEND dates per (investmentId, currency) for Paired-Dividend DRIP guard
        const dividendDatesByKey = new Map<string, Array<{ isoDay: string; used: boolean }>>();
        for (const row of rows) {
            if (row.normType === 'DIVIDEND' && row.act.investmentId && row.isoDay) {
                const cur = String(row.act.currency || acc.currency || 'USD').trim().toUpperCase();
                const key = `${row.act.investmentId}::${cur}`;
                const list = dividendDatesByKey.get(key) || [];
                list.push({ isoDay: row.isoDay, used: false });
                dividendDatesByKey.set(key, list);
            }
        }

        const addCash = (currency: string, delta: number) => {
            if (!currency || !Number.isFinite(delta) || Math.abs(delta) === 0) return;
            balances[currency] = (balances[currency] || 0) + delta;
        };

        for (const { act, isoDay, normType } of rows) {
            const cur = String(act.currency || acc.currency || 'USD').trim().toUpperCase();
            const absQty = Math.abs(Number(act.quantity) || 0);
            const price = Math.max(0, Number(act.price) || 0);
            const fee = Math.max(0, Number(act.fee) || 0);
            const gross = absQty * price;
            const isPureCash = !act.investmentId;

            if (normType === 'BUY') {
                addCash(cur, -(gross + fee));
            } else if (normType === 'SELL') {
                addCash(cur, gross - fee);
            } else if (normType === 'DIVIDEND' || normType === 'RETURN_OF_CAPITAL' || normType === 'INTEREST') {
                addCash(cur, gross - fee);
            } else if (normType === 'DRIP') {
                if (act.investmentId && isoDay) {
                    const divList = dividendDatesByKey.get(`${act.investmentId}::${cur}`) || [];
                    let bestMatch: { isoDay: string; used: boolean } | null = null;
                    let bestAbsDiff = Number.POSITIVE_INFINITY;
                    for (const d of divList) {
                        if (d.used) continue;
                        const diff = dayDiff(isoDay, d.isoDay);
                        if (diff >= -1 && diff <= 5) {
                            const absDiff = Math.abs(diff);
                            if (absDiff < bestAbsDiff) {
                                bestAbsDiff = absDiff;
                                bestMatch = d;
                            }
                        }
                    }
                    if (bestMatch) {
                        bestMatch.used = true;
                        addCash(cur, -(gross + fee));
                    }
                    // Standalone DRIP (no matching same-currency DIVIDEND row) applies 0 cash change
                }
            } else if (normType === 'TAX_WITHHELD' || normType === 'ACCOUNT_FEE') {
                addCash(cur, -(gross + fee));
            } else if (isPureCash) {
                if (normType === 'DEPOSIT') {
                    addCash(cur, gross - fee);
                } else if (normType === 'WITHDRAWAL') {
                    addCash(cur, -(gross + fee));
                } else if (normType === 'FX_CONVERSION') {
                    addCash(cur, -(gross + fee));
                    const meta = act.meta && typeof act.meta === 'object' && !Array.isArray(act.meta)
                        ? (act.meta as { toCurrency?: unknown; toAmount?: unknown })
                        : null;
                    const toCur = typeof meta?.toCurrency === 'string' ? meta.toCurrency.trim().toUpperCase() : '';
                    const toAmt = Number(meta?.toAmount);
                    if (toCur && Number.isFinite(toAmt) && toAmt > 0) {
                        addCash(toCur, toAmt);
                    }
                }
            }
        }

        // Clean float dust
        for (const key of Object.keys(balances)) {
            if (Math.abs(balances[key]) < CASH_DUST_EPS) {
                balances[key] = 0;
            }
        }

        result.set(accountId, {
            accountId,
            accountLabel: label,
            tracked: true,
            anchorDate: anchorDate || null,
            balancesByCurrency: balances,
        });
    }

    return result;
}

/**
 * Summarizes tracked account cash balances converted into a display currency.
 */
export function summarizeTrackedCashDisplay(
    balancesByAccount: Map<string, AccountCashBalanceResult>,
    convertToDisplay: (amount: number, fromCurrency: string) => number
): {
    totalCashDisplay: number;
    positiveIdleCashDisplay: number;
    byAccount: Array<{
        accountId: string;
        accountLabel: string;
        totalDisplay: number;
        balancesByCurrency: Record<string, number>;
        anchorDate: string | null;
    }>;
} {
    let totalCashDisplay = 0;
    let positiveIdleCashDisplay = 0;
    const byAccount: Array<{
        accountId: string;
        accountLabel: string;
        totalDisplay: number;
        balancesByCurrency: Record<string, number>;
        anchorDate: string | null;
    }> = [];

    for (const entry of balancesByAccount.values()) {
        if (!entry.tracked) continue;
        let accTotal = 0;
        for (const [cur, amt] of Object.entries(entry.balancesByCurrency)) {
            if (!Number.isFinite(amt) || Math.abs(amt) < CASH_DUST_EPS) continue;
            accTotal += convertToDisplay(amt, cur);
        }
        totalCashDisplay += accTotal;
        if (accTotal > 0) positiveIdleCashDisplay += accTotal;
        byAccount.push({
            accountId: entry.accountId,
            accountLabel: entry.accountLabel,
            totalDisplay: accTotal,
            balancesByCurrency: entry.balancesByCurrency,
            anchorDate: entry.anchorDate,
        });
    }

    return {
        totalCashDisplay,
        positiveIdleCashDisplay,
        byAccount,
    };
}
