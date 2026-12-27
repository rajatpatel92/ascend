export type TaxStatus = 'TAX_FREE' | 'TAX_DEFERRED' | 'TAXABLE';

export const VALID_TAX_STATUSES: readonly TaxStatus[] = ['TAX_FREE', 'TAX_DEFERRED', 'TAXABLE'] as const;

export interface ContributionLimitRecord {
    id?: string;
    taxYear: number;
    limitAmount: number;
    windowStart: string; // YYYY-MM-DD (UTC inclusive)
    windowEnd: string;   // YYYY-MM-DD (UTC inclusive)
}

export interface AccountTypeTaxConfig {
    id?: string;
    name: string;
    currency: string;
    taxStatus: TaxStatus;
    contributionLimits: ContributionLimitRecord[];
}

export interface ActivityForContribution {
    type: string;
    quantity: number;
    price: number;
    fee?: number | null;
    currency?: string | null;
    date: Date | string;
    accountId: string | null;
    investment?: { symbol?: string; currencyCode?: string; currency?: string } | null;
}

export interface AccountForContribution {
    id: string;
    name: string;
    type: string;
    currency: string;
    isActive?: boolean;
    platform?: { name: string } | null;
    ownerships?: Array<{
        ownerId: string;
        ownershipPercent: number;
        owner?: { id?: string; name?: string | null } | null;
    }> | null;
}

export interface OverlappingNextWindowSummary {
    taxYear: number;
    windowStart: string;
    windowEnd: string;
    limitNative: number;
    usedNative: number;
    remainingNative: number;
    limitDisplay: number;
    usedDisplay: number;
    remainingDisplay: number;
}

export interface OwnerAccountTypeRoomSummary {
    bucketKey: string;
    ownerName: string;
    accountType: string;
    accountCurrency: string;
    taxStatus: TaxStatus;
    hasLimit: boolean;
    taxYear: number | null;
    windowStart: string | null;
    windowEnd: string | null;
    isStaleLimit: boolean;
    limitNative: number;
    usedNative: number;
    remainingNative: number;
    limitDisplay: number;
    usedDisplay: number;
    remainingDisplay: number;
    plannedContributionDisplay: number;
    remainingAfterDisplay: number;
    isCapReached: boolean;
    overlappingNextWindow?: OverlappingNextWindowSummary;
}

export interface EffectiveLimitWindow {
    taxYear: number;
    limitAmount: number;
    windowStart: string;
    windowEnd: string;
    isStaleLimit: boolean;
}

export interface WindowValidationResult {
    ok: boolean;
    error?: string;
    data?: {
        taxYear: number;
        limitAmount: number;
        windowStart: Date;
        windowEnd: Date;
        windowStartIso: string;
        windowEndIso: string;
    };
}

export type LimitWindowPreset = 'CALENDAR' | 'RRSP' | 'US_IRA' | 'INDIA_FY';

const VALUE_EPSILON = 0.01;
const ISO_DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}/;

export function isValidTaxStatus(value: unknown): value is TaxStatus {
    return typeof value === 'string' && VALID_TAX_STATUSES.includes(value as TaxStatus);
}

export function normalizeTaxStatus(value: unknown, fallback: TaxStatus = 'TAXABLE'): TaxStatus {
    if (typeof value === 'string') {
        const upper = value.trim().toUpperCase();
        if (upper === 'TAX_FREE' || upper === 'TAX_DEFERRED' || upper === 'TAXABLE') {
            return upper;
        }
    }
    return fallback;
}

/**
 * Normalizes a Date or ISO string to UTC YYYY-MM-DD format.
 */
export function toUtcDateKey(input: Date | string): string {
    if (typeof input === 'string') {
        const trimmed = input.trim();
        if (ISO_DATE_PREFIX_RE.test(trimmed)) {
            const prefix = trimmed.slice(0, 10);
            const [y, m, d] = prefix.split('-').map(Number);
            const check = new Date(Date.UTC(y, m - 1, d));
            if (
                check.getUTCFullYear() === y &&
                check.getUTCMonth() === m - 1 &&
                check.getUTCDate() === d
            ) {
                return prefix;
            }
        }
        const parsed = new Date(trimmed);
        if (!Number.isNaN(parsed.getTime())) {
            return parsed.toISOString().slice(0, 10);
        }
        return '';
    }
    if (input instanceof Date && !Number.isNaN(input.getTime())) {
        return input.toISOString().slice(0, 10);
    }
    return '';
}

/**
 * Builds standard UTC window start/end dates for a tax year and preset.
 */
export function getPresetWindowDates(
    taxYear: number,
    preset: LimitWindowPreset
): { windowStart: string; windowEnd: string } {
    const y = Math.floor(taxYear);
    switch (preset) {
        case 'RRSP':
            return { windowStart: `${y}-01-01`, windowEnd: `${y + 1}-03-31` };
        case 'US_IRA':
            return { windowStart: `${y}-01-01`, windowEnd: `${y + 1}-04-15` };
        case 'INDIA_FY':
            return { windowStart: `${y}-04-01`, windowEnd: `${y + 1}-03-31` };
        case 'CALENDAR':
        default:
            return { windowStart: `${y}-01-01`, windowEnd: `${y}-12-31` };
    }
}

/**
 * Detects which preset matches a given windowStart/windowEnd pair for a taxYear, if any.
 */
export function detectLimitWindowPreset(
    taxYear: number,
    windowStart: string,
    windowEnd: string
): LimitWindowPreset | 'CUSTOM' {
    const startKey = toUtcDateKey(windowStart);
    const endKey = toUtcDateKey(windowEnd);
    const presets: LimitWindowPreset[] = ['CALENDAR', 'RRSP', 'US_IRA', 'INDIA_FY'];
    for (const preset of presets) {
        const expected = getPresetWindowDates(taxYear, preset);
        if (startKey === expected.windowStart && endKey === expected.windowEnd) {
            return preset;
        }
    }
    return 'CUSTOM';
}

/**
 * Strictly parses a finite number from a number or numeric string (rejecting "", null, booleans, arrays, and trailing junk).
 */
function parseStrictFiniteNumber(value: unknown): number | null {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return null;
        if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(trimmed)) return null;
        const parsed = Number(trimmed);
        return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
}

/**
 * Strict server-side validation for creating or updating a yearly contribution limit row.
 */
export function validateContributionLimitPayload(raw: unknown): WindowValidationResult {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, error: 'Invalid contribution limit payload.' };
    }
    const obj = raw as Record<string, unknown>;
    const taxYearNum = parseStrictFiniteNumber(obj.taxYear);
    if (taxYearNum === null || !Number.isInteger(taxYearNum) || taxYearNum < 2000 || taxYearNum > 2100) {
        return { ok: false, error: 'Tax year must be an integer between 2000 and 2100.' };
    }

    const limitNum = parseStrictFiniteNumber(obj.limitAmount);
    if (limitNum === null || limitNum < 0) {
        return { ok: false, error: 'Limit amount must be a finite number greater than or equal to 0.' };
    }

    const startIso = typeof obj.windowStart === 'string' || obj.windowStart instanceof Date
        ? toUtcDateKey(obj.windowStart)
        : '';
    const endIso = typeof obj.windowEnd === 'string' || obj.windowEnd instanceof Date
        ? toUtcDateKey(obj.windowEnd)
        : '';

    if (!startIso || !endIso) {
        return { ok: false, error: 'Valid windowStart and windowEnd dates (YYYY-MM-DD) are required.' };
    }
    if (startIso > endIso) {
        return { ok: false, error: 'Window start date must be on or before window end date.' };
    }

    const [sy, sm, sd] = startIso.split('-').map(Number);
    const [ey, em, ed] = endIso.split('-').map(Number);
    return {
        ok: true,
        data: {
            taxYear: taxYearNum,
            limitAmount: limitNum,
            windowStart: new Date(Date.UTC(sy, sm - 1, sd, 0, 0, 0, 0)),
            windowEnd: new Date(Date.UTC(ey, em - 1, ed, 23, 59, 59, 999)),
            windowStartIso: startIso,
            windowEndIso: endIso
        }
    };
}

/**
 * Builds the canonical bucket key scoping a yearly contribution limit per Owner + AccountType + Currency.
 */
export function buildOwnerAccountTypeBucketKey(
    ownerName: string,
    accountType: string,
    currency: string
): string {
    return `${(ownerName || '').trim().toUpperCase()}::${(accountType || '').trim().toUpperCase()}::${(currency || 'USD').trim().toUpperCase()}`;
}

/**
 * Projects a stale past-year limit's month/day window forward so it covers asOfDate.
 * Checks prior year first so overlapping cross-year windows (e.g., RRSP Jan-Mar grace period)
 * are preserved in chronological FIFO order.
 */
function projectWindowsForward(
    latest: ContributionLimitRecord,
    asOfDateKey: string
): EffectiveLimitWindow[] {
    const startKey = toUtcDateKey(latest.windowStart);
    const endKey = toUtcDateKey(latest.windowEnd);
    const [sy, sm, sd] = startKey.split('-').map(Number);
    const [ey, em, ed] = endKey.split('-').map(Number);
    const yearSpan = Math.max(0, ey - sy);
    const asOfYear = Number(asOfDateKey.slice(0, 4));

    const pad = (n: number) => String(n).padStart(2, '0');
    const makeSafeDateKey = (year: number, month: number, day: number) => {
        const dt = new Date(Date.UTC(year, month - 1, day));
        if (dt.getUTCMonth() !== month - 1) {
            // Clamp Feb 29 in non-leap years to Feb 28
            return `${year}-${pad(month)}-28`;
        }
        return `${year}-${pad(month)}-${pad(day)}`;
    };

    const matches: EffectiveLimitWindow[] = [];
    for (const baseYear of [asOfYear - 1, asOfYear, asOfYear + 1]) {
        const candStart = makeSafeDateKey(baseYear, sm, sd);
        const candEnd = makeSafeDateKey(baseYear + yearSpan, em, ed);
        if (candStart <= asOfDateKey && asOfDateKey <= candEnd) {
            matches.push({
                taxYear: baseYear,
                limitAmount: latest.limitAmount,
                windowStart: candStart,
                windowEnd: candEnd,
                isStaleLimit: true
            });
        }
    }

    if (matches.length > 0) {
        return matches.sort((a, b) => a.taxYear - b.taxYear || a.windowEnd.localeCompare(b.windowEnd));
    }

    return [{
        taxYear: asOfYear,
        limitAmount: latest.limitAmount,
        windowStart: `${asOfYear}-01-01`,
        windowEnd: `${asOfYear}-12-31`,
        isStaleLimit: true
    }];
}

/**
 * Resolves all active limit windows covering `asOfDate`, sorted by earliest taxYear first
 * so grace-period windows (e.g., 2026 RRSP ending Mar 31, 2027) consume FIFO ahead of the new year.
 * If no configured window covers `asOfDate` and prior rows exist, projects the latest row forward
 * and marks `isStaleLimit = true`.
 */
export function resolveActiveWindows(
    limits: ContributionLimitRecord[] | undefined,
    asOfDate: Date | string = new Date()
): EffectiveLimitWindow[] {
    if (!limits || limits.length === 0) return [];
    const asOfKey = toUtcDateKey(asOfDate);
    if (!asOfKey) return [];

    const normalized: EffectiveLimitWindow[] = limits
        .map((l) => ({
            taxYear: l.taxYear,
            limitAmount: Math.max(0, Number(l.limitAmount) || 0),
            windowStart: toUtcDateKey(l.windowStart),
            windowEnd: toUtcDateKey(l.windowEnd),
            isStaleLimit: false
        }))
        .filter((l) => l.windowStart && l.windowEnd && l.windowStart <= l.windowEnd);

    if (normalized.length === 0) return [];

    const covering = normalized
        .filter((l) => l.windowStart <= asOfKey && asOfKey <= l.windowEnd)
        .sort((a, b) => a.taxYear - b.taxYear || a.windowEnd.localeCompare(b.windowEnd));

    if (covering.length > 0) {
        return covering;
    }

    // Fallback: pick latest taxYear row and project its month/day window(s) to cover asOfKey
    const sortedByYearDesc = [...normalized].sort((a, b) => b.taxYear - a.taxYear);
    return projectWindowsForward(sortedByYearDesc[0], asOfKey);
}

/**
 * Builds a lookup map from AccountType key (`NAME::CURRENCY` and fallback `NAME`) to config.
 */
export function buildAccountTypeConfigMap(
    configs: AccountTypeTaxConfig[] | undefined
): Map<string, AccountTypeTaxConfig> {
    const map = new Map<string, AccountTypeTaxConfig>();
    if (!configs) return map;
    for (const cfg of configs) {
        const nameKey = (cfg.name || '').trim().toUpperCase();
        const currKey = (cfg.currency || '').trim().toUpperCase();
        if (!nameKey) continue;
        if (currKey) {
            map.set(`${nameKey}::${currKey}`, cfg);
        }
        if (!map.has(nameKey)) {
            map.set(nameKey, cfg);
        }
    }
    return map;
}

export function lookupAccountTypeConfig(
    map: Map<string, AccountTypeTaxConfig> | undefined,
    accountType: string,
    currency?: string
): AccountTypeTaxConfig | undefined {
    if (!map) return undefined;
    const nameKey = (accountType || '').trim().toUpperCase();
    const currKey = (currency || '').trim().toUpperCase();
    if (currKey && map.has(`${nameKey}::${currKey}`)) {
        return map.get(`${nameKey}::${currKey}`);
    }
    return map.get(nameKey);
}

/**
 * Builds a simple name/currency -> TaxStatus map for fast lookup in rebalance routing.
 */
export function buildTaxStatusMap(
    configs: Array<{ name: string; currency?: string; taxStatus?: string | null }> | undefined
): Map<string, TaxStatus> {
    const map = new Map<string, TaxStatus>();
    if (!configs) return map;
    for (const cfg of configs) {
        const nameKey = (cfg.name || '').trim().toUpperCase();
        if (!nameKey) continue;
        const status = normalizeTaxStatus(cfg.taxStatus, 'TAXABLE');
        if (cfg.currency) {
            map.set(`${nameKey}::${cfg.currency.trim().toUpperCase()}`, status);
        }
        if (!map.has(nameKey)) {
            map.set(nameKey, status);
        }
    }
    return map;
}

function getActivityPriority(type: string): number {
    const upper = type.toUpperCase();
    if (upper === 'DIVIDEND' || upper === 'INTEREST') return 0;
    if (upper === 'SELL' || upper === 'REMOVE') return 1;
    if (upper === 'DRIP') return 2;
    if (upper === 'DEPOSIT' || upper === 'BUY' || upper === 'ADD') return 3;
    return 4;
}

/**
 * Computes per-(Owner, AccountType, Currency) YTD contribution room usage from the activity ledger.
 *
 * Rules:
 * - Processes activities chronologically (DIVIDEND -> SELL -> DRIP -> DEPOSIT/BUY/ADD within the same UTC day).
 * - Internal pools per accountId:
 *   - DIVIDEND credits dividendCashPool.
 *   - SELL / REMOVE credits internalSellPool (same-account rebalance proceeds).
 *   - DRIP draws from dividendCashPool and contributes 0 external room.
 *   - TRANSFER_IN contributes 0 external room.
 *   - DEPOSIT counts 100% as external contribution.
 *   - BUY / ADD draws from dividendCashPool first, then internalSellPool; only remaining net amount counts.
 *   - WITHDRAWAL / TRANSFER_OUT does NOT restore current-year room.
 * - Multi-window FIFO attribution: if multiple configured limit windows contain an activity date
 *   (e.g., Jan-Mar RRSP grace period overlap), external contributions fill the earliest taxYear window first,
 *   then spill any remainder to the next open window.
 */
export function computeOwnerContributionUsage(params: {
    activities: ActivityForContribution[];
    accounts: AccountForContribution[];
    accountTypeConfigs: AccountTypeTaxConfig[];
    convertToCurrency: (amount: number, fromCurrency: string, toCurrency: string) => number;
    displayCurrency: string;
    asOfDate?: Date | string;
    taxStatusFallback?: (accountType: string, currency?: string) => TaxStatus;
}): OwnerAccountTypeRoomSummary[] {
    const {
        activities,
        accounts,
        accountTypeConfigs,
        convertToCurrency,
        displayCurrency,
        asOfDate = new Date(),
        taxStatusFallback
    } = params;

    const asOfKey = toUtcDateKey(asOfDate);
    const normDisplayCurrency = (displayCurrency || 'USD').toUpperCase();
    const configMap = buildAccountTypeConfigMap(accountTypeConfigs);

    const activeAccounts = accounts.filter((a) => a.isActive !== false);
    const accountById = new Map<string, AccountForContribution>();
    for (const acc of activeAccounts) {
        accountById.set(acc.id, acc);
    }

    // Group active accounts by canonical matched AccountType config currency so
    // e.g. a CAD TFSA + USD TFSA sharing a single TFSA(CAD) config share ONE cap bucket.
    interface BucketMeta {
        bucketKey: string;
        ownerName: string;
        accountType: string;
        accountCurrency: string; // Canonical limit currency (cfg.currency when matched)
        taxStatus: TaxStatus;
        windows: EffectiveLimitWindow[];
        activeWindows: EffectiveLimitWindow[];
        usedByYear: Map<number, number>;
    }

    const resolveOwnerShares = (acc: AccountForContribution): Array<{ shareKey: string; ownerName: string; factor: number }> => {
        const ownerships = (acc.ownerships || []).filter(
            (o) => o && o.ownerId && Number.isFinite(Number(o.ownershipPercent)) && Number(o.ownershipPercent) > 0
        );
        if (ownerships.length > 0) {
            return ownerships.map((o) => ({
                shareKey: o.ownerId,
                ownerName: o.owner?.name?.trim() || acc.name,
                factor: Number(o.ownershipPercent) / 100,
            }));
        }
        return [{ shareKey: acc.name, ownerName: acc.name, factor: 1 }];
    };

    const resolveAccountConfigAndCurr = (acc: AccountForContribution) => {
        const rawCurr = (acc.currency || 'USD').toUpperCase();
        const cfg = lookupAccountTypeConfig(configMap, acc.type, rawCurr);
        const canonicalCurr = cfg ? (cfg.currency || rawCurr).toUpperCase() : rawCurr;
        return { cfg, canonicalCurr };
    };

    const buckets = new Map<string, BucketMeta>();
    for (const acc of activeAccounts) {
        const { cfg, canonicalCurr } = resolveAccountConfigAndCurr(acc);
        const taxStatus = cfg
            ? normalizeTaxStatus(cfg.taxStatus, 'TAXABLE')
            : (taxStatusFallback ? taxStatusFallback(acc.type, acc.currency) : 'TAXABLE');

        for (const share of resolveOwnerShares(acc)) {
            const bucketKey = buildOwnerAccountTypeBucketKey(share.shareKey, acc.type, canonicalCurr);
            if (buckets.has(bucketKey)) continue;

            const configuredLimits = (cfg?.contributionLimits || []).map((l) => ({
                taxYear: l.taxYear,
                limitAmount: Math.max(0, Number(l.limitAmount) || 0),
                windowStart: toUtcDateKey(l.windowStart),
                windowEnd: toUtcDateKey(l.windowEnd),
                isStaleLimit: false
            })).filter((l) => l.windowStart && l.windowEnd && l.windowStart <= l.windowEnd)
                .sort((a, b) => a.taxYear - b.taxYear || a.windowEnd.localeCompare(b.windowEnd));

            const activeWindows = resolveActiveWindows(cfg?.contributionLimits, asOfKey);

            // Merge any projected stale window into the list we track usage against
            const allWindows = [...configuredLimits];
            for (const aw of activeWindows) {
                if (aw.isStaleLimit && !allWindows.some((w) => w.taxYear === aw.taxYear)) {
                    allWindows.push(aw);
                }
            }
            allWindows.sort((a, b) => a.taxYear - b.taxYear || a.windowEnd.localeCompare(b.windowEnd));

            buckets.set(bucketKey, {
                bucketKey,
                ownerName: share.ownerName,
                accountType: acc.type,
                accountCurrency: canonicalCurr,
                taxStatus,
                windows: allWindows,
                activeWindows,
                usedByYear: new Map<number, number>()
            });
        }
    }

    // Track per-(accountId, ownerShare) internal pools strictly in the bucket's canonical currency
    const dividendPoolByShare = new Map<string, number>();
    const sellPoolByShare = new Map<string, number>();

    // Only sort activities belonging to active accounts that have at least one owner share with an active limit window
    const trackedAccountIds = new Set<string>();
    for (const acc of activeAccounts) {
        const { canonicalCurr } = resolveAccountConfigAndCurr(acc);
        const hasTrackedShare = resolveOwnerShares(acc).some((share) => {
            const bucket = buckets.get(buildOwnerAccountTypeBucketKey(share.shareKey, acc.type, canonicalCurr));
            return Boolean(bucket && bucket.activeWindows.length > 0);
        });
        if (hasTrackedShare) {
            trackedAccountIds.add(acc.id);
        }
    }

    const relevantActivities = activities
        .filter((a) => a.accountId && trackedAccountIds.has(a.accountId))
        .map((a) => ({
            activity: a,
            dateKey: toUtcDateKey(a.date),
            priority: getActivityPriority(a.type)
        }))
        .filter((entry) => entry.dateKey && entry.dateKey <= asOfKey)
        .sort((a, b) => a.dateKey.localeCompare(b.dateKey) || a.priority - b.priority);

    const safeConvert = (amount: number, fromCurr: string, toCurr: string): number => {
        if (!Number.isFinite(amount) || amount <= 0) return 0;
        const from = (fromCurr || toCurr || 'USD').toUpperCase();
        const to = (toCurr || 'USD').toUpperCase();
        if (from === to) return amount;
        const converted = convertToCurrency(amount, from, to);
        return Number.isFinite(converted) && converted >= 0 ? converted : amount;
    };

    const attributeExternalContribution = (bucket: BucketMeta, dateKey: string, amountNative: number) => {
        if (amountNative <= VALUE_EPSILON) return;
        const covering = bucket.windows.filter(
            (w) => w.windowStart <= dateKey && dateKey <= w.windowEnd
        );
        if (covering.length === 0) return;

        let remaining = amountNative;
        for (let i = 0; i < covering.length; i += 1) {
            if (remaining <= VALUE_EPSILON) break;
            const win = covering[i];
            const alreadyUsed = bucket.usedByYear.get(win.taxYear) || 0;
            const isLast = i === covering.length - 1;
            const roomLeft = Math.max(0, win.limitAmount - alreadyUsed);

            if (isLast || roomLeft >= remaining) {
                bucket.usedByYear.set(win.taxYear, alreadyUsed + remaining);
                remaining = 0;
            } else if (roomLeft > VALUE_EPSILON) {
                bucket.usedByYear.set(win.taxYear, alreadyUsed + roomLeft);
                remaining -= roomLeft;
            }
        }
    };

    for (const { activity: a, dateKey } of relevantActivities) {
        const account = accountById.get(a.accountId!);
        if (!account) continue;
        const { canonicalCurr } = resolveAccountConfigAndCurr(account);

        const txType = (a.type || '').toUpperCase();
        const txCurrency = (
            a.currency ||
            a.investment?.currencyCode ||
            a.investment?.currency ||
            canonicalCurr
        ).toUpperCase();

        const absQty = Math.abs(Number(a.quantity) || 0);
        const price = Math.max(0, Number(a.price) || 0);
        const fee = Math.max(0, Number(a.fee) || 0);

        for (const share of resolveOwnerShares(account)) {
            const bucketKey = buildOwnerAccountTypeBucketKey(share.shareKey, account.type, canonicalCurr);
            const bucket = buckets.get(bucketKey);
            if (!bucket) continue;
            const poolKey = `${account.id}::${share.shareKey}`;
            const factor = share.factor;

            if (txType === 'DIVIDEND' || txType === 'INTEREST') {
                const net = Math.max(0, absQty * price - fee) * factor;
                const nativeAmt = safeConvert(net, txCurrency, canonicalCurr);
                dividendPoolByShare.set(poolKey, (dividendPoolByShare.get(poolKey) || 0) + nativeAmt);
            } else if (txType === 'TAX_WITHHELD' || txType === 'ACCOUNT_FEE') {
                const debit = (absQty * price + fee) * factor;
                const nativeAmt = safeConvert(debit, txCurrency, canonicalCurr);
                const divPool = dividendPoolByShare.get(poolKey) || 0;
                dividendPoolByShare.set(poolKey, Math.max(0, divPool - nativeAmt));
            } else if (txType === 'SELL' || txType === 'REMOVE') {
                const net = Math.max(0, absQty * price - fee) * factor;
                const nativeAmt = safeConvert(net, txCurrency, canonicalCurr);
                sellPoolByShare.set(poolKey, (sellPoolByShare.get(poolKey) || 0) + nativeAmt);
            } else if (txType === 'DRIP') {
                const gross = (absQty * price + fee) * factor;
                const nativeAmt = safeConvert(gross, txCurrency, canonicalCurr);
                const divPool = dividendPoolByShare.get(poolKey) || 0;
                dividendPoolByShare.set(poolKey, Math.max(0, divPool - nativeAmt));
            } else if (txType === 'DEPOSIT') {
                // Standalone cash/asset deposit counts as external contribution
                const gross = (absQty * price + fee) * factor;
                const nativeAmt = safeConvert(gross, txCurrency, canonicalCurr);
                attributeExternalContribution(bucket, dateKey, nativeAmt);
            } else if (txType === 'BUY' || txType === 'ADD') {
                const gross = (absQty * price + fee) * factor;
                let remaining = safeConvert(gross, txCurrency, canonicalCurr);

                const divPool = dividendPoolByShare.get(poolKey) || 0;
                const usedDiv = Math.min(remaining, divPool);
                if (usedDiv > 0) {
                    dividendPoolByShare.set(poolKey, divPool - usedDiv);
                    remaining -= usedDiv;
                }

                if (remaining > VALUE_EPSILON) {
                    const sellPool = sellPoolByShare.get(poolKey) || 0;
                    const usedSell = Math.min(remaining, sellPool);
                    if (usedSell > 0) {
                        sellPoolByShare.set(poolKey, sellPool - usedSell);
                        remaining -= usedSell;
                    }
                }

                if (remaining > VALUE_EPSILON) {
                    attributeExternalContribution(bucket, dateKey, remaining);
                }
            } else if (txType === 'WITHDRAWAL' || txType === 'TRANSFER_OUT') {
                // Drain internal dividend/sell cash pools when funds leave the account
                // so withdrawn prior-year proceeds cannot shield future external buys.
                // Does NOT restore current-year contribution room.
                const outflow = Math.max(0, absQty * price - fee) * factor;
                let remainingOut = safeConvert(outflow, txCurrency, canonicalCurr);

                const divPool = dividendPoolByShare.get(poolKey) || 0;
                const drainDiv = Math.min(remainingOut, divPool);
                if (drainDiv > 0) {
                    dividendPoolByShare.set(poolKey, divPool - drainDiv);
                    remainingOut -= drainDiv;
                }

                if (remainingOut > VALUE_EPSILON) {
                    const sellPool = sellPoolByShare.get(poolKey) || 0;
                    const drainSell = Math.min(remainingOut, sellPool);
                    if (drainSell > 0) {
                        sellPoolByShare.set(poolKey, sellPool - drainSell);
                    }
                }
            }
            // TRANSFER_IN, STOCK_SPLIT, SPLIT do not add or restore contribution room.
        }
    }

    const summaries: OwnerAccountTypeRoomSummary[] = [];

    for (const bucket of buckets.values()) {
        if (bucket.activeWindows.length === 0) {
            summaries.push({
                bucketKey: bucket.bucketKey,
                ownerName: bucket.ownerName,
                accountType: bucket.accountType,
                accountCurrency: bucket.accountCurrency,
                taxStatus: bucket.taxStatus,
                hasLimit: false,
                taxYear: null,
                windowStart: null,
                windowEnd: null,
                isStaleLimit: false,
                limitNative: 0,
                usedNative: 0,
                remainingNative: 0,
                limitDisplay: 0,
                usedDisplay: 0,
                remainingDisplay: 0,
                plannedContributionDisplay: 0,
                remainingAfterDisplay: 0,
                isCapReached: false
            });
            continue;
        }

        // If overlapping windows are open (e.g., Jan-Mar RRSP grace period), pick earliest window that still has room;
        // otherwise advance to the newer window.
        let primaryIdx = 0;
        if (bucket.activeWindows.length > 1) {
            const firstWithRoom = bucket.activeWindows.findIndex((w) => {
                const used = bucket.usedByYear.get(w.taxYear) || 0;
                return w.limitAmount - used > VALUE_EPSILON;
            });
            primaryIdx = firstWithRoom !== -1 ? firstWithRoom : bucket.activeWindows.length - 1;
        }

        const primary = bucket.activeWindows[primaryIdx];
        const usedNative = bucket.usedByYear.get(primary.taxYear) || 0;
        const remainingNative = Math.max(0, primary.limitAmount - usedNative);

        const limitDisplay = safeConvert(primary.limitAmount, bucket.accountCurrency, normDisplayCurrency);
        const usedDisplay = safeConvert(usedNative, bucket.accountCurrency, normDisplayCurrency);
        const remainingDisplay = Math.max(0, limitDisplay - usedDisplay);

        let overlappingNextWindow: OverlappingNextWindowSummary | undefined;
        if (primaryIdx + 1 < bucket.activeWindows.length) {
            const nextWin = bucket.activeWindows[primaryIdx + 1];
            const nextUsedNative = bucket.usedByYear.get(nextWin.taxYear) || 0;
            const nextRemainingNative = Math.max(0, nextWin.limitAmount - nextUsedNative);
            const nextLimitDisplay = safeConvert(nextWin.limitAmount, bucket.accountCurrency, normDisplayCurrency);
            const nextUsedDisplay = safeConvert(nextUsedNative, bucket.accountCurrency, normDisplayCurrency);
            overlappingNextWindow = {
                taxYear: nextWin.taxYear,
                windowStart: nextWin.windowStart,
                windowEnd: nextWin.windowEnd,
                limitNative: nextWin.limitAmount,
                usedNative: nextUsedNative,
                remainingNative: nextRemainingNative,
                limitDisplay: nextLimitDisplay,
                usedDisplay: nextUsedDisplay,
                remainingDisplay: Math.max(0, nextLimitDisplay - nextUsedDisplay)
            };
        }

        summaries.push({
            bucketKey: bucket.bucketKey,
            ownerName: bucket.ownerName,
            accountType: bucket.accountType,
            accountCurrency: bucket.accountCurrency,
            taxStatus: bucket.taxStatus,
            hasLimit: true,
            taxYear: primary.taxYear,
            windowStart: primary.windowStart,
            windowEnd: primary.windowEnd,
            isStaleLimit: primary.isStaleLimit,
            limitNative: primary.limitAmount,
            usedNative,
            remainingNative,
            limitDisplay,
            usedDisplay,
            remainingDisplay,
            plannedContributionDisplay: 0,
            remainingAfterDisplay: remainingDisplay,
            isCapReached: remainingNative <= VALUE_EPSILON,
            overlappingNextWindow
        });
    }

    // Sort: limited accounts first, then Tax-Free -> Tax-Deferred -> Taxable, then owner/type
    const rank = (s: TaxStatus) => (s === 'TAX_FREE' ? 0 : s === 'TAX_DEFERRED' ? 1 : 2);
    return summaries.sort((a, b) => {
        if (a.hasLimit !== b.hasLimit) return a.hasLimit ? -1 : 1;
        const r = rank(a.taxStatus) - rank(b.taxStatus);
        if (r !== 0) return r;
        const ownerCmp = a.ownerName.localeCompare(b.ownerName);
        if (ownerCmp !== 0) return ownerCmp;
        return a.accountType.localeCompare(b.accountType);
    });
}
