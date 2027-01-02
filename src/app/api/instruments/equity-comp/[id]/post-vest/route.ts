import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { assertAccountAccess, assertOwnerAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
} from '@/lib/demo-mode';
import {
    VALID_EQUITY_GRANT_TYPES,
    buildPostVestActivities,
    sanitizeVestSchedule,
    type EquityGrantRecord,
    type EquityGrantType,
} from '@/lib/equity-comp';

function toRecord(row: {
    id: string;
    ownerId: string;
    accountId: string | null;
    symbol: string;
    grantType: string;
    grantName: string;
    grantDate: Date;
    totalShares: number;
    vestedShares: number;
    strikePrice: number | null;
    esppDiscountPct: number | null;
    offeringStartPrice: number | null;
    withholdingTaxPct: number;
    vestSchedule: unknown;
    currency: string;
    notes: string | null;
}): EquityGrantRecord {
    const rawType = String(row.grantType || 'RSU').trim().toUpperCase();
    const grantType: EquityGrantType = (VALID_EQUITY_GRANT_TYPES as readonly string[]).includes(rawType)
        ? (rawType as EquityGrantType)
        : 'RSU';
    return {
        id: row.id,
        ownerId: row.ownerId,
        accountId: row.accountId,
        symbol: row.symbol.toUpperCase(),
        grantType,
        grantName: row.grantName,
        grantDate: row.grantDate.toISOString().slice(0, 10),
        totalShares: row.totalShares,
        vestedShares: row.vestedShares,
        strikePrice: row.strikePrice,
        esppDiscountPct: row.esppDiscountPct,
        offeringStartPrice: row.offeringStartPrice,
        withholdingTaxPct: row.withholdingTaxPct,
        vestSchedule: sanitizeVestSchedule(row.vestSchedule),
        currency: row.currency.toUpperCase(),
        notes: row.notes,
    };
}

export async function POST(
    request: Request,
    context: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'equity-comp-post-vest', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await context.params;
        const bounded = await readDemoBoundedJson<{
            trancheId?: unknown;
            vestFmv?: unknown;
            withholdingTaxPct?: unknown;
            sellToCover?: unknown;
            accountId?: unknown;
            dryRun?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;

        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const trancheId = typeof body.trancheId === 'string' ? body.trancheId.trim() : '';
        if (!trancheId) {
            return NextResponse.json({ error: 'trancheId is required.' }, { status: 400 });
        }

        const vestFmv = Number(body.vestFmv);
        if (!Number.isFinite(vestFmv) || vestFmv <= 0) {
            return NextResponse.json({ error: 'vestFmv must be a positive number.' }, { status: 400 });
        }

        const overrideWithholdingPct =
            body.withholdingTaxPct !== undefined && body.withholdingTaxPct !== null && body.withholdingTaxPct !== ''
                ? Number(body.withholdingTaxPct)
                : undefined;
        if (
            overrideWithholdingPct !== undefined &&
            (!Number.isFinite(overrideWithholdingPct) || overrideWithholdingPct < 0 || overrideWithholdingPct > 100)
        ) {
            return NextResponse.json({ error: 'withholdingTaxPct must be between 0 and 100.' }, { status: 400 });
        }

        const sellToCover = body.sellToCover !== false;
        const dryRun = body.dryRun === true;
        const bodyAccountId =
            typeof body.accountId === 'string' && body.accountId.trim().length > 0 ? body.accountId.trim() : undefined;

        if (dryRun) {
            const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
            const grantRow = await prisma.equityGrant.findUnique({ where: { id } });
            if (!grantRow) {
                return NextResponse.json({ error: 'Equity grant not found.' }, { status: 404 });
            }
            if (!assertOwnerAccess(grantRow.ownerId, scope, 'WRITE')) {
                return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
            }
            const grant = toRecord(grantRow);
            const targetAccountId = bodyAccountId ?? grant.accountId ?? null;
            if (targetAccountId) {
                const account = await prisma.account.findUnique({
                    where: { id: targetAccountId },
                    include: { ownerships: { select: { ownerId: true, ownershipPercent: true } } },
                });
                if (!account) {
                    return NextResponse.json({ error: 'Target account not found.' }, { status: 404 });
                }
                if (!assertAccountAccess(account, scope, 'WRITE')) {
                    return NextResponse.json({ error: 'Forbidden: cannot post to this account.' }, { status: 403 });
                }
            }
            const tranche = grant.vestSchedule.find((t) => t.id === trancheId);
            if (!tranche) {
                return NextResponse.json({ error: 'Vesting tranche not found.' }, { status: 404 });
            }
            if (tranche.status === 'FORFEITED') {
                return NextResponse.json({ error: 'Cannot post a forfeited tranche.' }, { status: 400 });
            }

            const plan = buildPostVestActivities({
                grant,
                tranche,
                vestFmv,
                withholdingTaxPct: overrideWithholdingPct,
                sellToCover,
            });
            const existingHashes = await prisma.activity.findMany({
                where: { importHash: { in: plan.activities.map((a) => a.importHash) } },
                select: { importHash: true },
            });
            const alreadyPosted =
                tranche.status === 'POSTED' ||
                tranche.postedActivityHash === plan.importHash ||
                existingHashes.some((h) => h.importHash === plan.importHash);

            return NextResponse.json({
                dryRun: true,
                alreadyPosted,
                plan,
                createdActivities: [],
            });
        }

        const txResult = await prisma.$transaction(async (tx) => {
            const txScope = await resolveAccessibleOwnerScope(authResult.auth, tx);
            const grantRow = await tx.equityGrant.findUnique({ where: { id } });
            if (!grantRow) {
                return { ok: false as const, response: NextResponse.json({ error: 'Equity grant not found.' }, { status: 404 }) };
            }
            if (!assertOwnerAccess(grantRow.ownerId, txScope, 'WRITE')) {
                return { ok: false as const, response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
            }

            const grant = toRecord(grantRow);
            const trancheIdx = grant.vestSchedule.findIndex((t) => t.id === trancheId);
            if (trancheIdx === -1) {
                return {
                    ok: false as const,
                    response: NextResponse.json({ error: 'Vesting tranche not found.' }, { status: 404 }),
                };
            }
            const tranche = grant.vestSchedule[trancheIdx];
            if (tranche.status === 'FORFEITED') {
                return {
                    ok: false as const,
                    response: NextResponse.json({ error: 'Cannot post a forfeited tranche.' }, { status: 400 }),
                };
            }

            const targetAccountId = bodyAccountId ?? grant.accountId ?? null;
            let platformId: string | null = null;
            if (targetAccountId) {
                const account = await tx.account.findUnique({
                    where: { id: targetAccountId },
                    include: { ownerships: { select: { ownerId: true, ownershipPercent: true } } },
                });
                if (!account) {
                    return {
                        ok: false as const,
                        response: NextResponse.json({ error: 'Target account not found.' }, { status: 404 }),
                    };
                }
                if (!assertAccountAccess(account, txScope, 'WRITE')) {
                    return {
                        ok: false as const,
                        response: NextResponse.json({ error: 'Forbidden: cannot post to this account.' }, { status: 403 }),
                    };
                }
                platformId = account.platformId;
            }

            const plan = buildPostVestActivities({
                grant,
                tranche,
                vestFmv,
                withholdingTaxPct: overrideWithholdingPct,
                sellToCover,
            });

            const existingRows = await tx.activity.findMany({
                where: { importHash: { in: plan.activities.map((a) => a.importHash) } },
                select: { id: true, type: true, importHash: true },
            });
            const existingHashSet = new Set(existingRows.map((r) => r.importHash).filter(Boolean) as string[]);
            const toCreate = plan.activities.filter((a) => !existingHashSet.has(a.importHash));

            if (tranche.status === 'POSTED' && toCreate.length === 0) {
                return {
                    ok: true as const,
                    mutated: false,
                    payload: {
                        dryRun: false,
                        alreadyPosted: true,
                        plan,
                        createdActivities: [],
                        grant: {
                            ...grant,
                            createdAt: grantRow.createdAt.toISOString(),
                            updatedAt: grantRow.updatedAt.toISOString(),
                        },
                    },
                };
            }

            const demo = isDemoMode();
            if (demo && toCreate.length > 0) {
                const actCount = await tx.activity.count();
                if (actCount + toCreate.length > DEMO_ENTITY_LIMITS.maxActivities) {
                    return {
                        ok: false as const,
                        response: demoLimitResponse('activities', DEMO_ENTITY_LIMITS.maxActivities),
                    };
                }
            }

            let investment = await tx.investment.findUnique({ where: { symbol: plan.symbol } });
            if (!investment) {
                if (demo) {
                    const invCount = await tx.investment.count();
                    if (invCount >= DEMO_ENTITY_LIMITS.maxInvestments) {
                        return {
                            ok: false as const,
                            response: demoLimitResponse('investments', DEMO_ENTITY_LIMITS.maxInvestments),
                        };
                    }
                }
                await tx.currency.upsert({
                    where: { code: grant.currency },
                    update: {},
                    create: { code: grant.currency, rateToBase: 1 },
                });
                investment = await tx.investment.create({
                    data: {
                        symbol: plan.symbol,
                        name: plan.symbol,
                        type: 'Equity',
                        currencyCode: grant.currency,
                    },
                });
            }

            const createdActivities: Array<{
                id: string;
                type: string;
                date: string;
                quantity: number;
                price: number;
                currency: string;
                importHash: string | null;
            }> = [];

            for (const draft of toCreate) {
                const createdAct = await tx.activity.create({
                    data: {
                        investmentId: investment.id,
                        type: draft.type,
                        date: new Date(`${draft.date}T00:00:00.000Z`),
                        quantity: draft.quantity,
                        price: draft.price,
                        fee: draft.fee,
                        currency: draft.currency,
                        accountId: targetAccountId,
                        platformId,
                        importHash: draft.importHash,
                        notes: draft.notes,
                        meta: JSON.parse(JSON.stringify(draft.meta)),
                    },
                    select: {
                        id: true,
                        type: true,
                        date: true,
                        quantity: true,
                        price: true,
                        currency: true,
                        importHash: true,
                    },
                });
                createdActivities.push({
                    ...createdAct,
                    date: createdAct.date.toISOString().slice(0, 10),
                });
            }

            const nowIso = new Date().toISOString();
            const nextSchedule = [...grant.vestSchedule];
            nextSchedule[trancheIdx] = {
                ...tranche,
                status: 'POSTED',
                postedActivityHash: plan.importHash,
                postedAt: tranche.postedAt || nowIso,
                vestFmv: plan.vestFmv,
                withheldShares: plan.withheldShares,
                netShares: plan.netShares,
                purchasePrice: plan.purchasePrice,
                taxWithheld: plan.taxWithheldValue,
            };
            const nextVestedShares = nextSchedule
                .filter((t) => t.status === 'VESTED' || t.status === 'POSTED')
                .reduce((sum, t) => sum + t.shares, 0);

            const updatedGrant = await tx.equityGrant.update({
                where: { id: grant.id },
                data: {
                    vestSchedule: JSON.parse(JSON.stringify(nextSchedule)),
                    vestedShares: nextVestedShares,
                },
                include: {
                    owner: { select: { id: true, name: true, taxJurisdiction: true } },
                    account: { select: { id: true, name: true, type: true, currency: true } },
                },
            });

            return {
                ok: true as const,
                mutated: createdActivities.length > 0 || tranche.status !== 'POSTED',
                payload: {
                    dryRun: false,
                    alreadyPosted: createdActivities.length === 0,
                    plan,
                    createdActivities,
                    grant: {
                        ...toRecord(updatedGrant),
                        createdAt: updatedGrant.createdAt.toISOString(),
                        updatedAt: updatedGrant.updatedAt.toISOString(),
                        owner: updatedGrant.owner,
                        account: updatedGrant.account,
                    },
                },
            };
        });

        if (!txResult.ok) return txResult.response;
        if (txResult.mutated) {
            invalidatePortfolioMutationCaches();
        }
        return NextResponse.json(txResult.payload, { status: 200 });
    } catch (error) {
        const prismaCode = (error as { code?: string } | null)?.code;
        if (prismaCode === 'P2002') {
            return NextResponse.json(
                { dryRun: false, alreadyPosted: true, error: 'This tranche has already been posted to the ledger.' },
                { status: 409 }
            );
        }
        console.error('Error posting equity vest to ledger:', error);
        return NextResponse.json({ error: 'Failed to post equity vest to ledger.' }, { status: 500 });
    }
}
