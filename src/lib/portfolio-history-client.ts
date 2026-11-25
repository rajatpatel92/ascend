import { ClientCache } from './client-cache';
import type { HistoryPointInput } from './performance-chart';

export interface PortfolioHistoryQueryParams {
    range: string;
    currency: string;
    customStart?: string;
    customEnd?: string;
    investmentTypes?: string[];
    accountTypes?: string[];
}

const inFlightHistoryRequests = new Map<string, Promise<HistoryPointInput[]>>();
let historySyncEpoch = 0;
let lastClearEventId: string | null = null;
let lastClearAt = 0;

export function buildPortfolioHistoryCacheKey({
    range,
    currency,
    customStart = '',
    customEnd = '',
    investmentTypes,
    accountTypes,
}: PortfolioHistoryQueryParams): string {
    const invKey = (investmentTypes || []).slice().sort().join('-');
    const accKey = (accountTypes || []).slice().sort().join('-');
    return `portfolio-history-${range}-${currency}-${customStart}-${customEnd}-${invKey}_${accKey}-v7`;
}

export function clearPortfolioHistoryInFlight(eventId?: string): void {
    if (eventId && eventId === lastClearEventId) {
        return;
    }
    const now = Date.now();
    if (!eventId && now - lastClearAt < 500) {
        return;
    }
    lastClearEventId = eventId ?? null;
    lastClearAt = now;
    historySyncEpoch += 1;
    inFlightHistoryRequests.clear();
}

export function fetchPortfolioHistoryShared(
    params: PortfolioHistoryQueryParams
): Promise<HistoryPointInput[]> {
    const cacheKey = buildPortfolioHistoryCacheKey(params);
    const existing = inFlightHistoryRequests.get(cacheKey);
    if (existing) {
        return existing;
    }

    const capturedEpoch = historySyncEpoch;
    let url = `/api/portfolio/history?range=${encodeURIComponent(params.range)}&currency=${encodeURIComponent(params.currency)}`;
    if (params.range === 'CUSTOM' && params.customStart && params.customEnd) {
        url += `&startDate=${encodeURIComponent(params.customStart)}&endDate=${encodeURIComponent(params.customEnd)}`;
    }
    if (params.investmentTypes && params.investmentTypes.length > 0) {
        url += `&investmentTypes=${encodeURIComponent(params.investmentTypes.join(','))}`;
    }
    if (params.accountTypes && params.accountTypes.length > 0) {
        url += `&accountTypes=${encodeURIComponent(params.accountTypes.join(','))}`;
    }

    const promise = fetch(url, { cache: 'no-store' })
        .then(async (res) => {
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            const json = await res.json();
            if (!Array.isArray(json)) {
                throw new Error('Invalid portfolio history response');
            }
            if (historySyncEpoch === capturedEpoch) {
                ClientCache.set(cacheKey, json);
            }
            return json as HistoryPointInput[];
        })
        .finally(() => {
            if (inFlightHistoryRequests.get(cacheKey) === promise) {
                inFlightHistoryRequests.delete(cacheKey);
            }
        });

    inFlightHistoryRequests.set(cacheKey, promise);
    return promise;
}
