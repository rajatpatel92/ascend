import { SUPPORTED_CURRENCIES } from './currencies.ts';
import {
    VALID_DRAWDOWN_ORDERS,
    VALID_FIRE_GUARDRAILS,
    VALID_FIRE_JURISDICTIONS,
    VALID_FIRE_REGIMES,
    VALID_FIRE_SIM_MODES,
    type FireGuardrailStrategy,
    type FireJurisdiction,
    type FireRegime,
    type FireSimMode,
    type LifecycleCashflowEvent,
    type TaxDrawdownOrder,
} from './fire-montecarlo.ts';

export type FireCalculationMode = 'FIXED_RATE' | 'FIXED_HORIZON';

export interface FireStochasticConfig {
    mode: FireSimMode;
    regime: FireRegime;
    guardrail: FireGuardrailStrategy;
    drawdownOrder: TaxDrawdownOrder;
    jurisdiction: FireJurisdiction;
    equityPct: number; // 0..100
    currentAge: number;
    horizonAge: number;
    includeRsuWindfalls: boolean;
    lifecycleCashflows: LifecycleCashflowEvent[];
}

export interface FireSimulationParams {
    fireDate: string; // YYYY-MM
    monthlyContribution: number;
    expectedReturn: number; // Annual %
    inflationRate: number; // Annual %
    currentMonthlyExpense: number;
    calculationMode: FireCalculationMode;
    withdrawalRate: number; // Annual %
    withdrawalDuration: number; // Years
    stochasticConfig?: FireStochasticConfig;
}

export interface FireProfile {
    id: string;
    name: string;
    currency: string;
    params: FireSimulationParams;
    updatedAt: string;
}

export interface FireProfileStore {
    activeProfileId: string;
    profiles: FireProfile[];
}

const SUPPORTED_CURRENCY_SET = new Set(SUPPORTED_CURRENCIES.map((c) => c.code));

function finiteOr(value: unknown, fallback: number): number {
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(n) ? n : fallback;
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

export function normalizeFireCurrency(code: unknown, fallback = 'CAD'): string {
    if (typeof code === 'string') {
        const upper = code.trim().toUpperCase();
        if (SUPPORTED_CURRENCY_SET.has(upper)) {
            return upper;
        }
    }
    const upperFallback = fallback.trim().toUpperCase();
    return SUPPORTED_CURRENCY_SET.has(upperFallback) ? upperFallback : 'CAD';
}

export function getDefaultFireDate(referenceDate: Date = new Date()): string {
    const y = referenceDate.getFullYear() + 10;
    const m = String(referenceDate.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
}

export function sanitizeFireDate(value: unknown, referenceDate: Date = new Date()): string {
    if (typeof value !== 'string') {
        return getDefaultFireDate(referenceDate);
    }
    const match = /^(\d{4})-(\d{2})$/.exec(value.trim());
    if (!match) {
        return getDefaultFireDate(referenceDate);
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const maxYear = referenceDate.getFullYear() + 80;
    if (!Number.isInteger(year) || !Number.isInteger(month) || year < 1900 || year > maxYear || month < 1 || month > 12) {
        return getDefaultFireDate(referenceDate);
    }
    return `${year}-${String(month).padStart(2, '0')}`;
}

export function createDefaultStochasticConfig(referenceDate: Date = new Date()): FireStochasticConfig {
    const year = referenceDate.getUTCFullYear();
    return {
        mode: 'monte_carlo',
        regime: 'bootstrap',
        guardrail: 'GUYTON_KLINGER',
        drawdownOrder: 'TAXABLE_FIRST',
        jurisdiction: 'CA',
        equityPct: 75,
        currentAge: 38,
        horizonAge: 90,
        includeRsuWindfalls: false,
        lifecycleCashflows: [
            {
                id: 'default-gov-pension',
                name: 'Government Pension (CPP/OAS / SS)',
                startYear: year + 27,
                annualAmount: 22000,
                inflationAdjusted: true,
                enabled: true,
                source: 'PENSION',
            },
        ],
    };
}

export function sanitizeLifecycleCashflows(raw: unknown): LifecycleCashflowEvent[] {
    if (!Array.isArray(raw)) return [];
    const out: LifecycleCashflowEvent[] = [];
    const MAX_EVENTS = 40;
    const limit = Math.min(raw.length, MAX_EVENTS);
    for (let i = 0; i < limit; i++) {
        const entry = raw[i];
        if (!entry || typeof entry !== 'object') continue;
        const obj = entry as Record<string, unknown>;
        const id =
            typeof obj.id === 'string' && obj.id.trim()
                ? obj.id.trim().slice(0, 64)
                : `cf-${i + 1}`;
        const name =
            typeof obj.name === 'string' && obj.name.trim()
                ? obj.name.trim().slice(0, 80)
                : 'Cashflow Event';
        const startYear = Math.round(clamp(finiteOr(obj.startYear, 2030), 1990, 2150));
        const endYearRaw =
            obj.endYear !== undefined && obj.endYear !== null && obj.endYear !== ''
                ? Math.round(clamp(finiteOr(obj.endYear, startYear), startYear, 2150))
                : null;
        const annualAmount = Math.round(clamp(finiteOr(obj.annualAmount, 0), -50_000_000, 50_000_000) * 100) / 100;
        const rawSource = typeof obj.source === 'string' ? obj.source.trim().toUpperCase() : 'MANUAL';
        const source =
            rawSource === 'PENSION' || rawSource === 'RSU_WINDFALL' || rawSource === 'MILESTONE'
                ? rawSource
                : 'MANUAL';

        out.push({
            id,
            name,
            startYear,
            endYear: endYearRaw,
            annualAmount,
            inflationAdjusted: obj.inflationAdjusted !== false,
            enabled: Boolean(obj.enabled),
            source,
        });
    }
    return out;
}

export function sanitizeStochasticConfig(
    raw: Partial<FireStochasticConfig> | null | undefined,
    referenceDate: Date = new Date()
): FireStochasticConfig {
    const def = createDefaultStochasticConfig(referenceDate);
    if (!raw || typeof raw !== 'object') return def;

    const mode: FireSimMode = (VALID_FIRE_SIM_MODES as readonly string[]).includes(String(raw.mode))
        ? (raw.mode as FireSimMode)
        : def.mode;
    const regime: FireRegime = (VALID_FIRE_REGIMES as readonly string[]).includes(String(raw.regime))
        ? (raw.regime as FireRegime)
        : def.regime;
    const guardrail: FireGuardrailStrategy = (VALID_FIRE_GUARDRAILS as readonly string[]).includes(String(raw.guardrail))
        ? (raw.guardrail as FireGuardrailStrategy)
        : def.guardrail;
    const drawdownOrder: TaxDrawdownOrder = (VALID_DRAWDOWN_ORDERS as readonly string[]).includes(
        String(raw.drawdownOrder)
    )
        ? (raw.drawdownOrder as TaxDrawdownOrder)
        : def.drawdownOrder;
    const jurisdiction: FireJurisdiction = (VALID_FIRE_JURISDICTIONS as readonly string[]).includes(
        String(raw.jurisdiction)
    )
        ? (raw.jurisdiction as FireJurisdiction)
        : def.jurisdiction;
    const currentAge = Math.round(clamp(finiteOr(raw.currentAge, def.currentAge), 18, 95));
    const horizonAge = Math.round(clamp(finiteOr(raw.horizonAge, def.horizonAge), currentAge + 1, 105));
    const equityPct = Math.round(clamp(finiteOr(raw.equityPct, def.equityPct), 0, 100) * 10) / 10;
    const lifecycleCashflows = Array.isArray(raw.lifecycleCashflows)
        ? sanitizeLifecycleCashflows(raw.lifecycleCashflows)
        : def.lifecycleCashflows;

    return {
        mode,
        regime,
        guardrail,
        drawdownOrder,
        jurisdiction,
        equityPct,
        currentAge,
        horizonAge,
        includeRsuWindfalls: Boolean(raw.includeRsuWindfalls),
        lifecycleCashflows,
    };
}

export function sanitizeFireParams(
    raw: Partial<FireSimulationParams> | null | undefined,
    referenceDate: Date = new Date()
): FireSimulationParams {
    const base: FireSimulationParams = {
        fireDate: sanitizeFireDate(raw?.fireDate, referenceDate),
        monthlyContribution: Math.max(0, Math.round(finiteOr(raw?.monthlyContribution, 2000) * 100) / 100),
        expectedReturn: clamp(Math.round(finiteOr(raw?.expectedReturn, 7.0) * 100) / 100, -99, 50),
        inflationRate: clamp(Math.round(finiteOr(raw?.inflationRate, 2.5) * 100) / 100, -99, 30),
        currentMonthlyExpense: Math.max(0, Math.round(finiteOr(raw?.currentMonthlyExpense, 2000) * 100) / 100),
        calculationMode: raw?.calculationMode === 'FIXED_HORIZON' ? 'FIXED_HORIZON' : 'FIXED_RATE',
        withdrawalRate: clamp(Math.round(finiteOr(raw?.withdrawalRate, 4.0) * 100) / 100, 0.1, 25),
        withdrawalDuration: Math.round(clamp(finiteOr(raw?.withdrawalDuration, 30), 1, 80))
    };
    if (raw?.stochasticConfig && typeof raw.stochasticConfig === 'object') {
        base.stochasticConfig = sanitizeStochasticConfig(raw.stochasticConfig, referenceDate);
    }
    return base;
}

export function createDefaultFireProfile(
    currency = 'CAD',
    referenceDate: Date = new Date()
): FireProfile {
    return {
        id: 'default',
        name: 'Default FIRE Plan',
        currency: normalizeFireCurrency(currency),
        params: sanitizeFireParams(undefined, referenceDate),
        updatedAt: referenceDate.toISOString()
    };
}

export function sanitizeFireProfile(
    raw: Partial<FireProfile> | null | undefined,
    fallbackCurrency = 'CAD',
    referenceDate: Date = new Date()
): FireProfile {
    const id = typeof raw?.id === 'string' && raw.id.trim() ? raw.id.trim() : `fire-${referenceDate.getTime()}`;
    const name = typeof raw?.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : 'Untitled FIRE Plan';
    const currency = normalizeFireCurrency(raw?.currency, fallbackCurrency);
    const params = sanitizeFireParams(raw?.params, referenceDate);
    const updatedAt =
        typeof raw?.updatedAt === 'string' && !Number.isNaN(Date.parse(raw.updatedAt))
            ? raw.updatedAt
            : referenceDate.toISOString();

    return {
        id,
        name,
        currency,
        params,
        updatedAt
    };
}

export function buildFireProfileSlugId(name: string, now: number = Date.now()): string {
    const slug =
        name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || 'custom';
    return `${slug}-${now.toString(36)}`;
}

/**
 * Checks whether the in-editor simulation parameters diverge from the currently selected saved profile
 * (converting profile monetary values into activeCurrency for apples-to-apples comparison).
 */
export function hasFireProfileChanges(
    profile: FireProfile | undefined,
    currentParams: FireSimulationParams,
    activeCurrency: string,
    convertAmount: (amount: number, fromCurrency: string) => number
): boolean {
    if (!profile) return false;

    const saved = profile.params;
    if (saved.fireDate !== currentParams.fireDate) return true;
    if (saved.calculationMode !== currentParams.calculationMode) return true;
    if (Math.abs(saved.expectedReturn - currentParams.expectedReturn) > 0.005) return true;
    if (Math.abs(saved.inflationRate - currentParams.inflationRate) > 0.005) return true;

    if (currentParams.calculationMode === 'FIXED_RATE') {
        if (Math.abs(saved.withdrawalRate - currentParams.withdrawalRate) > 0.005) return true;
    } else if (Math.abs(saved.withdrawalDuration - currentParams.withdrawalDuration) > 0) {
        return true;
    }

    const sameCurrency = normalizeFireCurrency(profile.currency) === normalizeFireCurrency(activeCurrency);
    const expectedContribution = sameCurrency
        ? saved.monthlyContribution
        : Math.round(convertAmount(saved.monthlyContribution, profile.currency));
    const expectedExpense = sameCurrency
        ? saved.currentMonthlyExpense
        : Math.round(convertAmount(saved.currentMonthlyExpense, profile.currency));

    // Allow $1 rounding tolerance when FX conversion is involved
    const moneyTolerance = sameCurrency ? 0.01 : 1;
    if (Math.abs(expectedContribution - currentParams.monthlyContribution) > moneyTolerance) return true;
    if (Math.abs(expectedExpense - currentParams.currentMonthlyExpense) > moneyTolerance) return true;

    if (Boolean(saved.stochasticConfig) !== Boolean(currentParams.stochasticConfig)) {
        if (currentParams.stochasticConfig) return true;
    } else if (saved.stochasticConfig && currentParams.stochasticConfig) {
        if (JSON.stringify(saved.stochasticConfig) !== JSON.stringify(currentParams.stochasticConfig)) {
            return true;
        }
    }

    return false;
}
