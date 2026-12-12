import { abslAdapter } from './absl.ts';
import { bmoAdapter } from './bmo.ts';
import { cibcAdapter } from './cibc.ts';
import { emitIssuerDiagnostic, formatErrorDetails } from './http.ts';
import { isharesAdapter } from './ishares.ts';
import { tdAdapter } from './td.ts';
import type { EtfIssuerAdapter, IssuerAllocationResult, IssuerLookupContext } from './types.ts';
import { utiAdapter } from './uti.ts';
import { vanguardAdapter } from './vanguard.ts';

export {
    MAX_UNDERLYING_HOLDINGS,
    type AllocationWeightEntry,
    type EtfIssuerAdapter,
    type IssuerAllocationResult,
    type IssuerLookupContext,
    type UnderlyingHoldingAssetClass,
    type UnderlyingHoldingEntry,
} from './types.ts';
export { abslAdapter } from './absl.ts';
export { bmoAdapter } from './bmo.ts';
export { cibcAdapter } from './cibc.ts';
export { isharesAdapter } from './ishares.ts';
export { tdAdapter } from './td.ts';
export { utiAdapter } from './uti.ts';
export { vanguardAdapter } from './vanguard.ts';

export const REGISTERED_ISSUER_ADAPTERS: EtfIssuerAdapter[] = [
    isharesAdapter,
    vanguardAdapter,
    bmoAdapter,
    tdAdapter,
    cibcAdapter,
    utiAdapter,
    abslAdapter,
];

const inFlightLookups = new Map<string, Promise<IssuerAllocationResult | null>>();

async function executeAdapterChain(
    ctx: IssuerLookupContext,
    adapters: EtfIssuerAdapter[]
): Promise<IssuerAllocationResult | null> {
    for (const adapter of adapters) {
        if (!adapter.canHandle(ctx)) {
            continue;
        }

        try {
            const result = await adapter.fetchAllocations(ctx);
            if (result && result.countryAllocations.length > 0) {
                return result;
            }
        } catch (error) {
            const msg = formatErrorDetails(error);
            const diag = `[IssuerAdapter:${adapter.id}] Failed to resolve ${ctx.symbol}: ${msg}`;
            emitIssuerDiagnostic(ctx, diag);
        }
    }

    return null;
}

/**
 * Attempts to resolve underlying ETF geographic/sector allocations from registered
 * direct-issuer adapters. Coalesces concurrent requests per symbol and fails soft (`null`)
 * so quote fetches never break if an issuer endpoint is unreachable or does not cover the asset.
 */
export async function resolveIssuerAllocations(
    ctx: IssuerLookupContext,
    adapters: EtfIssuerAdapter[] = REGISTERED_ISSUER_ADAPTERS
): Promise<IssuerAllocationResult | null> {
    if (adapters !== REGISTERED_ISSUER_ADAPTERS || ctx.fetchFn) {
        return executeAdapterChain(ctx, adapters);
    }

    const key = `${ctx.symbol.trim().toUpperCase()}|${ctx.fundName?.trim().toLowerCase() ?? ''}`;
    const existing = inFlightLookups.get(key);
    if (existing) {
        return existing;
    }

    const promise = executeAdapterChain(ctx, adapters).finally(() => {
        inFlightLookups.delete(key);
    });
    inFlightLookups.set(key, promise);
    return promise;
}
