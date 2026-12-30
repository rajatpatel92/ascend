import { abslAdapter } from './absl.ts';
import { bmoAdapter } from './bmo.ts';
import { cibcAdapter } from './cibc.ts';
import { hdfcAdapter } from './hdfc.ts';
import { emitIssuerDiagnostic, formatErrorDetails } from './http.ts';
import { iciciAdapter } from './icici.ts';
import { invescoAdapter } from './invesco.ts';
import { isharesAdapter } from './ishares.ts';
import { nipponAdapter } from './nippon.ts';
import { ppfasAdapter } from './ppfas.ts';
import { sbiAdapter } from './sbi.ts';
import { schwabAdapter } from './schwab.ts';
import { spdrAdapter } from './spdr.ts';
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
export { hdfcAdapter } from './hdfc.ts';
export { iciciAdapter } from './icici.ts';
export { invescoAdapter } from './invesco.ts';
export { isharesAdapter } from './ishares.ts';
export { nipponAdapter } from './nippon.ts';
export { ppfasAdapter } from './ppfas.ts';
export { sbiAdapter } from './sbi.ts';
export { schwabAdapter } from './schwab.ts';
export { spdrAdapter } from './spdr.ts';
export { tdAdapter } from './td.ts';
export { utiAdapter } from './uti.ts';
export { vanguardAdapter } from './vanguard.ts';

export interface IssuerAdapterMetadata {
    id: string;
    label: string;
    region: 'CA' | 'US' | 'IN' | 'GLOBAL';
    examples: string;
    isWave2: boolean;
}

export const ISSUER_ADAPTER_METADATA: ReadonlyArray<IssuerAdapterMetadata> = [
    { id: 'ishares', label: 'iShares', region: 'GLOBAL', examples: 'XEQT.TO, XIC.TO, IVV', isWave2: false },
    { id: 'vanguard', label: 'Vanguard', region: 'GLOBAL', examples: 'VEQT.TO, VFV.TO, VTI', isWave2: false },
    { id: 'bmo', label: 'BMO', region: 'CA', examples: 'ZSP.TO, ZAG.TO, ZCN.TO', isWave2: false },
    { id: 'td', label: 'TD', region: 'CA', examples: 'TDB902, TPU.TO, TTP.TO', isWave2: false },
    { id: 'cibc', label: 'CIBC', region: 'CA', examples: 'CIBC ETFs & Index Funds', isWave2: false },
    { id: 'uti', label: 'UTI MF', region: 'IN', examples: 'UTI Nifty 50 Index', isWave2: false },
    { id: 'absl', label: 'ABSL MF', region: 'IN', examples: 'ABSL Flexi Cap', isWave2: false },
    { id: 'spdr', label: 'SPDR (SSGA)', region: 'US', examples: 'SPY, XLK, GLD', isWave2: true },
    { id: 'invesco', label: 'Invesco', region: 'US', examples: 'QQQ, QQQM, RSP', isWave2: true },
    { id: 'schwab', label: 'Schwab', region: 'US', examples: 'SCHD, SCHB, SCHG', isWave2: true },
    { id: 'hdfc', label: 'HDFC MF', region: 'IN', examples: 'HDFC Mid-Cap, Index', isWave2: true },
    { id: 'icici', label: 'ICICI Pru', region: 'IN', examples: 'ICICI Pru Bluechip', isWave2: true },
    { id: 'sbi', label: 'SBI MF', region: 'IN', examples: 'SBI Small Cap, Nifty', isWave2: true },
    { id: 'nippon', label: 'Nippon India', region: 'IN', examples: 'Nippon Small Cap', isWave2: true },
    { id: 'ppfas', label: 'Parag Parikh (PPFAS)', region: 'IN', examples: 'PPFAS Flexi Cap', isWave2: true },
];

export const REGISTERED_ISSUER_ADAPTERS: EtfIssuerAdapter[] = [
    isharesAdapter,
    vanguardAdapter,
    bmoAdapter,
    tdAdapter,
    cibcAdapter,
    utiAdapter,
    abslAdapter,
    spdrAdapter,
    invescoAdapter,
    schwabAdapter,
    hdfcAdapter,
    iciciAdapter,
    sbiAdapter,
    nipponAdapter,
    ppfasAdapter,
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
