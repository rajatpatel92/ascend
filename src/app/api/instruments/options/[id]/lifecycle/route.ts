import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { assertAccountAccess, assertOwnerAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
} from '@/lib/demo-mode';
import {
    VALID_OPTION_ACTIONS,
    VALID_OPTION_SIDES,
    VALID_OPTION_STATUSES,
    VALID_OPTION_TYPES,
    buildAssignmentActivity,
    computeRollNetCredit,
    type OptionContractRecord,
    type OptionLifecycleAction,
    type OptionSide,
    type OptionStatus,
    type OptionType,
} from '@/lib/options-wheel';

const SUPPORTED_CURRENCY_CODES = new Set(SUPPORTED_CURRENCIES.map((c) => c.code));
const OPTION_WRITE_LOCK_ID = 30103;

function toOptionRecord(row: {
    id: string;
    ownerId: string;
    accountId: string | null;
    underlyingSymbol: string;
    optionType: string;
    side: string;
    strikePrice: number;
    expiryDate: Date;
    contracts: number;
    multiplier: number;
    openPremium: number;
    openFees: number;
    closePremium: number | null;
    closeFees: number | null;
    status: string;
    openedAt: Date;
    closedAt: Date | null;
    linkedActivityId: string | null;
    rolledToId: string | null;
    currency: string;
    notes: string | null;
}): OptionContractRecord {
    const rawType = String(row.optionType || 'PUT').trim().toUpperCase();
    const optionType: OptionType = (VALID_OPTION_TYPES as readonly string[]).includes(rawType)
        ? (rawType as OptionType)
        : 'PUT';
    const rawSide = String(row.side || 'SHORT').trim().toUpperCase();
    const side: OptionSide = (VALID_OPTION_SIDES as readonly string[]).includes(rawSide)
        ? (rawSide as OptionSide)
        : 'SHORT';
    const rawStatus = String(row.status || 'OPEN').trim().toUpperCase();
    const status: OptionStatus = (VALID_OPTION_STATUSES as readonly string[]).includes(rawStatus)
        ? (rawStatus as OptionStatus)
        : 'OPEN';
    return {
        id: row.id,
        ownerId: row.ownerId,
        accountId: row.accountId,
        underlyingSymbol: row.underlyingSymbol.toUpperCase(),
        optionType,
        side,
        strikePrice: row.strikePrice,
        expiryDate: row.expiryDate.toISOString().slice(0, 10),
        contracts: row.contracts,
        multiplier: row.multiplier,
        openPremium: row.openPremium,
        openFees: row.openFees,
        closePremium: row.closePremium,
        closeFees: row.closeFees ?? 0,
        status,
        openedAt: row.openedAt.toISOString().slice(0, 10),
        closedAt: row.closedAt ? row.closedAt.toISOString().slice(0, 10) : null,
        linkedActivityId: row.linkedActivityId,
        rolledToId: row.rolledToId,
        currency: row.currency.toUpperCase(),
        notes: row.notes,
    };
}

function parseUtcDate(raw: unknown): Date | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00.000Z` : trimmed);
    return Number.isNaN(d.getTime()) ? null : d;
}

export async function POST(
    request: Request,
    context: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'options-lifecycle', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await context.params;
        const bounded = await readDemoBoundedJson<{
            action?: unknown;
            dryRun?: unknown;
            closePremium?: unknown;
            closeFees?: unknown;
            closedAt?: unknown;
            accountId?: unknown;
            rollTo?: {
                strikePrice?: unknown;
                expiryDate?: unknown;
                openPremium?: unknown;
                openFees?: unknown;
                contracts?: unknown;
                optionType?: unknown;
                side?: unknown;
                currency?: unknown;
                notes?: unknown;
            };
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;

        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const rawAction = typeof body.action === 'string' ? body.action.trim().toUpperCase() : '';
        if (!(VALID_OPTION_ACTIONS as readonly string[]).includes(rawAction)) {
            return NextResponse.json({ error: 'action must be CLOSE, EXPIRE, ROLL, or ASSIGN.' }, { status: 400 });
        }
        const action = rawAction as OptionLifecycleAction;
        const dryRun = body.dryRun === true;
        const bodyAccountId =
            typeof body.accountId === 'string' && body.accountId.trim().length > 0 ? body.accountId.trim() : undefined;
        const parsedClosedAt = body.closedAt !== undefined && body.closedAt !== '' ? parseUtcDate(body.closedAt) : null;
        if (body.closedAt !== undefined && body.closedAt !== '' && !parsedClosedAt) {
            return NextResponse.json({ error: 'Invalid closedAt date.' }, { status: 400 });
        }

        const closePremium =
            body.closePremium !== undefined && body.closePremium !== null && body.closePremium !== ''
                ? Number(body.closePremium)
                : 0;
        if (!Number.isFinite(closePremium) || closePremium < 0) {
            return NextResponse.json({ error: 'closePremium must be non-negative.' }, { status: 400 });
        }
        const closeFees =
            body.closeFees !== undefined && body.closeFees !== null && body.closeFees !== ''
                ? Number(body.closeFees)
                : 0;
        if (!Number.isFinite(closeFees) || closeFees < 0) {
            return NextResponse.json({ error: 'closeFees must be non-negative.' }, { status: 400 });
        }

        // Dry-run assignment preview (zero DB mutation)
        if (action === 'ASSIGN' && dryRun) {
            const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
            const row = await prisma.optionContract.findUnique({ where: { id } });
            if (!row) {
                return NextResponse.json({ error: 'Option contract not found.' }, { status: 404 });
            }
            if (!assertOwnerAccess(row.ownerId, scope, 'WRITE')) {
                return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
            }
            const targetAccountId = bodyAccountId ?? row.accountId ?? null;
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
            const record = toOptionRecord(row);
            const assignmentPlan = buildAssignmentActivity(record, parsedClosedAt ?? new Date());
            const existingAct = await prisma.activity.findUnique({
                where: { importHash: assignmentPlan.importHash },
                select: { id: true },
            });
            const alreadyPosted = row.status === 'ASSIGNED' || Boolean(row.linkedActivityId) || Boolean(existingAct);
            return NextResponse.json({
                dryRun: true,
                action: 'ASSIGN',
                alreadyPosted,
                assignmentPlan,
            });
        }

        // Validate roll payload before opening transaction
        let rollParams: {
            strikePrice: number;
            expiryDate: Date;
            openPremium: number;
            openFees: number;
            contracts: number;
            optionType?: OptionType;
            side?: OptionSide;
            currency?: string;
            notes: string | null;
        } | null = null;
        if (action === 'ROLL') {
            const rt = body.rollTo && typeof body.rollTo === 'object' ? body.rollTo : null;
            if (!rt) {
                return NextResponse.json({ error: 'rollTo object is required for ROLL action.' }, { status: 400 });
            }
            const strikePrice = Number(rt.strikePrice);
            const expiryDate = parseUtcDate(rt.expiryDate);
            const openPremium = Number(rt.openPremium);
            const openFees =
                rt.openFees !== undefined && rt.openFees !== null && rt.openFees !== '' ? Number(rt.openFees) : 0;
            const contracts =
                rt.contracts !== undefined && rt.contracts !== null && rt.contracts !== '' ? Number(rt.contracts) : 0;
            if (!Number.isFinite(strikePrice) || strikePrice <= 0) {
                return NextResponse.json({ error: 'rollTo.strikePrice must be positive.' }, { status: 400 });
            }
            if (!expiryDate) {
                return NextResponse.json({ error: 'Valid rollTo.expiryDate is required.' }, { status: 400 });
            }
            if (!Number.isFinite(openPremium) || openPremium < 0) {
                return NextResponse.json({ error: 'rollTo.openPremium must be non-negative.' }, { status: 400 });
            }
            if (!Number.isFinite(openFees) || openFees < 0) {
                return NextResponse.json({ error: 'rollTo.openFees must be non-negative.' }, { status: 400 });
            }
            if (rt.contracts !== undefined && rt.contracts !== '' && (!Number.isInteger(contracts) || contracts <= 0)) {
                return NextResponse.json({ error: 'rollTo.contracts must be a positive integer.' }, { status: 400 });
            }
            let optionType: OptionType | undefined;
            if (rt.optionType !== undefined && typeof rt.optionType === 'string' && rt.optionType.trim()) {
                const up = rt.optionType.trim().toUpperCase();
                if (!(VALID_OPTION_TYPES as readonly string[]).includes(up)) {
                    return NextResponse.json({ error: 'rollTo.optionType must be CALL or PUT.' }, { status: 400 });
                }
                optionType = up as OptionType;
            }
            let side: OptionSide | undefined;
            if (rt.side !== undefined && typeof rt.side === 'string' && rt.side.trim()) {
                const up = rt.side.trim().toUpperCase();
                if (!(VALID_OPTION_SIDES as readonly string[]).includes(up)) {
                    return NextResponse.json({ error: 'rollTo.side must be SHORT or LONG.' }, { status: 400 });
                }
                side = up as OptionSide;
            }
            let currency: string | undefined;
            if (rt.currency !== undefined && typeof rt.currency === 'string' && rt.currency.trim()) {
                const up = rt.currency.trim().toUpperCase();
                if (!SUPPORTED_CURRENCY_CODES.has(up)) {
                    return NextResponse.json({ error: 'Unsupported rollTo.currency.' }, { status: 400 });
                }
                currency = up;
            }
            rollParams = {
                strikePrice,
                expiryDate,
                openPremium,
                openFees,
                contracts,
                optionType,
                side,
                currency,
                notes: typeof rt.notes === 'string' && rt.notes.trim() ? rt.notes.trim().slice(0, 500) : null,
            };
        }

        const txResult = await prisma.$transaction(async (tx) => {
            const txScope = await resolveAccessibleOwnerScope(authResult.auth, tx);
            const row = await tx.optionContract.findUnique({ where: { id } });
            if (!row) {
                return { ok: false as const, response: NextResponse.json({ error: 'Option contract not found.' }, { status: 404 }) };
            }
            if (!assertOwnerAccess(row.ownerId, txScope, 'WRITE')) {
                return { ok: false as const, response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
            }
            const record = toOptionRecord(row);

            if (action === 'ASSIGN') {
                const targetAccountId = bodyAccountId ?? record.accountId ?? null;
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

                const assignDate = parsedClosedAt ?? new Date();
                const assignmentPlan = buildAssignmentActivity(record, assignDate);

                const existingAct = await tx.activity.findUnique({
                    where: { importHash: assignmentPlan.importHash },
                    select: { id: true, type: true, date: true, quantity: true, price: true, currency: true, importHash: true },
                });

                if (record.status === 'ASSIGNED' && existingAct) {
                    return {
                        ok: true as const,
                        mutatedPortfolio: false,
                        payload: {
                            dryRun: false,
                            action: 'ASSIGN',
                            alreadyPosted: true,
                            assignmentPlan,
                            activity: { ...existingAct, date: existingAct.date.toISOString().slice(0, 10) },
                            contract: record,
                        },
                    };
                }

                if (record.status !== 'OPEN' && !existingAct) {
                    return {
                        ok: false as const,
                        response: NextResponse.json(
                            { error: `Cannot assign a contract with status '${record.status}'.` },
                            { status: 400 }
                        ),
                    };
                }

                const demo = isDemoMode();
                let activityRow = existingAct;
                if (!activityRow) {
                    if (demo) {
                        const actCount = await tx.activity.count();
                        if (actCount + 1 > DEMO_ENTITY_LIMITS.maxActivities) {
                            return {
                                ok: false as const,
                                response: demoLimitResponse('activities', DEMO_ENTITY_LIMITS.maxActivities),
                            };
                        }
                    }

                    let investment = await tx.investment.findUnique({ where: { symbol: assignmentPlan.symbol } });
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
                            where: { code: assignmentPlan.currency },
                            update: {},
                            create: { code: assignmentPlan.currency, rateToBase: 1 },
                        });
                        investment = await tx.investment.create({
                            data: {
                                symbol: assignmentPlan.symbol,
                                name: assignmentPlan.symbol,
                                type: 'Equity',
                                currencyCode: assignmentPlan.currency,
                            },
                        });
                    }

                    activityRow = await tx.activity.create({
                        data: {
                            investmentId: investment.id,
                            type: assignmentPlan.activityType,
                            date: new Date(`${assignmentPlan.date}T00:00:00.000Z`),
                            quantity: assignmentPlan.quantity,
                            price: assignmentPlan.effectivePricePerShare,
                            fee: 0, // openFees already folded into effectivePricePerShare
                            currency: assignmentPlan.currency,
                            accountId: targetAccountId,
                            platformId,
                            importHash: assignmentPlan.importHash,
                            notes: assignmentPlan.notes,
                            meta: JSON.parse(JSON.stringify(assignmentPlan.meta)),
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
                }

                const updated = await tx.optionContract.update({
                    where: { id: record.id },
                    data: {
                        status: 'ASSIGNED',
                        closedAt: assignDate,
                        linkedActivityId: activityRow.id,
                    },
                    include: {
                        owner: { select: { id: true, name: true, taxJurisdiction: true } },
                        account: { select: { id: true, name: true, type: true, currency: true } },
                    },
                });

                return {
                    ok: true as const,
                    mutatedPortfolio: !existingAct,
                    payload: {
                        dryRun: false,
                        action: 'ASSIGN',
                        alreadyPosted: Boolean(existingAct),
                        assignmentPlan,
                        activity: { ...activityRow, date: activityRow.date.toISOString().slice(0, 10) },
                        contract: {
                            ...toOptionRecord(updated),
                            owner: updated.owner,
                            account: updated.account,
                        },
                    },
                };
            }

            // CLOSE, EXPIRE, ROLL require OPEN status
            if (record.status !== 'OPEN') {
                return {
                    ok: false as const,
                    response: NextResponse.json(
                        { error: `Cannot perform '${action}' on contract with status '${record.status}'.` },
                        { status: 400 }
                    ),
                };
            }

            if (action === 'CLOSE') {
                const updated = await tx.optionContract.update({
                    where: { id: record.id },
                    data: {
                        status: 'CLOSED',
                        closePremium,
                        closeFees,
                        closedAt: parsedClosedAt ?? new Date(),
                    },
                    include: {
                        owner: { select: { id: true, name: true, taxJurisdiction: true } },
                        account: { select: { id: true, name: true, type: true, currency: true } },
                    },
                });
                return {
                    ok: true as const,
                    mutatedPortfolio: false,
                    payload: {
                        action: 'CLOSE',
                        contract: { ...toOptionRecord(updated), owner: updated.owner, account: updated.account },
                    },
                };
            }

            if (action === 'EXPIRE') {
                const updated = await tx.optionContract.update({
                    where: { id: record.id },
                    data: {
                        status: 'EXPIRED',
                        closePremium: 0,
                        closeFees: 0,
                        closedAt: parsedClosedAt ?? row.expiryDate,
                    },
                    include: {
                        owner: { select: { id: true, name: true, taxJurisdiction: true } },
                        account: { select: { id: true, name: true, type: true, currency: true } },
                    },
                });
                return {
                    ok: true as const,
                    mutatedPortfolio: false,
                    payload: {
                        action: 'EXPIRE',
                        contract: { ...toOptionRecord(updated), owner: updated.owner, account: updated.account },
                    },
                };
            }

            // ROLL: atomically close old leg and open new linked contract
            const rp = rollParams!;
            if (isDemoMode()) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${OPTION_WRITE_LOCK_ID})`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
                const count = await tx.optionContract.count();
                if (count >= DEMO_ENTITY_LIMITS.maxOptionContracts) {
                    return {
                        ok: false as const,
                        response: demoLimitResponse('option contracts', DEMO_ENTITY_LIMITS.maxOptionContracts),
                    };
                }
            }

            const newSide = rp.side ?? record.side;
            const newType = rp.optionType ?? record.optionType;
            const newContracts = rp.contracts > 0 ? rp.contracts : record.contracts;
            const newCurrency = rp.currency ?? record.currency;
            const rollOpenedAt = parsedClosedAt ?? new Date();

            const rollCalc = computeRollNetCredit(record, closePremium, closeFees, {
                side: newSide,
                contracts: newContracts,
                multiplier: record.multiplier,
                openPremium: rp.openPremium,
                openFees: rp.openFees,
            });

            const newContract = await tx.optionContract.create({
                data: {
                    ownerId: record.ownerId,
                    accountId: record.accountId,
                    underlyingSymbol: record.underlyingSymbol,
                    optionType: newType,
                    side: newSide,
                    strikePrice: rp.strikePrice,
                    expiryDate: rp.expiryDate,
                    contracts: newContracts,
                    multiplier: record.multiplier,
                    openPremium: rp.openPremium,
                    openFees: rp.openFees,
                    closeFees: 0,
                    status: 'OPEN',
                    openedAt: rollOpenedAt,
                    currency: newCurrency,
                    notes: rp.notes ?? `Rolled from ${record.id}`,
                },
                include: {
                    owner: { select: { id: true, name: true, taxJurisdiction: true } },
                    account: { select: { id: true, name: true, type: true, currency: true } },
                },
            });

            const updatedOld = await tx.optionContract.update({
                where: { id: record.id },
                data: {
                    status: 'ROLLED',
                    closePremium,
                    closeFees,
                    closedAt: rollOpenedAt,
                    rolledToId: newContract.id,
                },
                include: {
                    owner: { select: { id: true, name: true, taxJurisdiction: true } },
                    account: { select: { id: true, name: true, type: true, currency: true } },
                },
            });

            return {
                ok: true as const,
                mutatedPortfolio: false,
                payload: {
                    action: 'ROLL',
                    rollSummary: rollCalc,
                    contract: { ...toOptionRecord(updatedOld), owner: updatedOld.owner, account: updatedOld.account },
                    newContract: {
                        ...toOptionRecord(newContract),
                        owner: newContract.owner,
                        account: newContract.account,
                    },
                },
            };
        });

        if (!txResult.ok) return txResult.response;
        if (txResult.mutatedPortfolio) {
            invalidatePortfolioMutationCaches();
        }
        return NextResponse.json(txResult.payload, { status: 200 });
    } catch (error) {
        const prismaCode = (error as { code?: string } | null)?.code;
        if (prismaCode === 'P2002') {
            return NextResponse.json(
                { error: 'This option assignment has already been posted to the ledger.' },
                { status: 409 }
            );
        }
        console.error('Error executing option lifecycle action:', error);
        return NextResponse.json({ error: 'Failed to execute option lifecycle action.' }, { status: 500 });
    }
}
