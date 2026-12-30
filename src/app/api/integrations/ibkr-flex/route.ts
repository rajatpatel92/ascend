import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { encryptSecret } from '@/lib/crypto-secrets';
import { assertAccountAccess, buildAccountOwnerWhere, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import {
    DEMO_MAX_BODY_BYTES,
    demoForbiddenResponse,
    isDemoMode,
    readDemoBoundedJson,
} from '@/lib/demo-mode';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    if (isDemoMode()) {
        return demoForbiddenResponse('IBKR Flex integration is disabled in demo mode.');
    }
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    try {
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const accountWhere = buildAccountOwnerWhere(scope);
        const configs = await prisma.ibkrFlexConfig.findMany({
            where: scope.unrestricted
                ? {}
                : { account: accountWhere as never },
            select: {
                id: true,
                name: true,
                accountId: true,
                queryId: true,
                tokenLastFour: true,
                autoSyncEnabled: true,
                lastSyncAt: true,
                lastSyncStatus: true,
                lastSyncError: true,
                createdAt: true,
                updatedAt: true,
                account: {
                    select: { id: true, name: true, displayName: true, type: true, currency: true },
                },
            },
            orderBy: { createdAt: 'desc' },
        });
        return NextResponse.json(configs);
    } catch (error) {
        console.error('Error listing IBKR Flex configs:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    if (isDemoMode()) {
        return demoForbiddenResponse('IBKR Flex integration is disabled in demo mode.');
    }
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    try {
        const bounded = await readDemoBoundedJson<{
            id?: unknown;
            name?: unknown;
            accountId?: unknown;
            queryId?: unknown;
            token?: unknown;
            autoSyncEnabled?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const queryId = typeof body.queryId === 'string' ? body.queryId.trim() : '';
        const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
        const accountId = typeof body.accountId === 'string' && body.accountId.trim() ? body.accountId.trim() : null;
        const autoSyncEnabled = body.autoSyncEnabled === true;

        if (!name || name.length > 100) {
            return NextResponse.json({ error: 'Configuration name is required (max 100 chars).' }, { status: 400 });
        }
        if (!/^\d{4,20}$/.test(queryId)) {
            return NextResponse.json({ error: 'queryId must be a 4-20 digit numeric IBKR Flex Query ID.' }, { status: 400 });
        }
        if (!scope.unrestricted && !accountId) {
            return NextResponse.json({ error: 'Restricted users must bind IBKR Flex configs to a permitted account.' }, { status: 403 });
        }

        if (accountId) {
            const acc = await prisma.account.findUnique({
                where: { id: accountId },
                select: {
                    id: true,
                    ownerships: { select: { ownerId: true, ownershipPercent: true } },
                },
            });
            if (!acc) {
                return NextResponse.json({ error: 'Selected account does not exist.' }, { status: 400 });
            }
            if (!assertAccountAccess(acc, scope, 'WRITE')) {
                return NextResponse.json({ error: 'Forbidden: you do not have manage access to this account.' }, { status: 403 });
            }
        }

        const existingId = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : null;
        if (existingId) {
            const existing = await prisma.ibkrFlexConfig.findUnique({
                where: { id: existingId },
                include: {
                    account: {
                        select: {
                            id: true,
                            ownerships: { select: { ownerId: true, ownershipPercent: true } },
                        },
                    },
                },
            });
            if (!existing) {
                return NextResponse.json({ error: 'IBKR Flex configuration not found.' }, { status: 404 });
            }
            if (!scope.unrestricted && !assertAccountAccess(existing.account, scope, 'WRITE')) {
                return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
            }

            const tokenUpdate = rawToken
                ? (() => {
                      const enc = encryptSecret(rawToken);
                      return {
                          encryptedToken: enc.encrypted,
                          tokenIv: enc.iv,
                          tokenAuthTag: enc.authTag,
                          tokenLastFour: enc.lastFour,
                      };
                  })()
                : {};

            const updated = await prisma.ibkrFlexConfig.update({
                where: { id: existingId },
                data: { name, queryId, accountId, autoSyncEnabled, ...tokenUpdate },
                select: {
                    id: true,
                    name: true,
                    accountId: true,
                    queryId: true,
                    tokenLastFour: true,
                    autoSyncEnabled: true,
                    lastSyncAt: true,
                    lastSyncStatus: true,
                    lastSyncError: true,
                },
            });
            return NextResponse.json(updated);
        }

        if (!rawToken || rawToken.length < 8) {
            return NextResponse.json({ error: 'A valid IBKR Flex token is required.' }, { status: 400 });
        }

        const encrypted = encryptSecret(rawToken);
        const created = await prisma.ibkrFlexConfig.create({
            data: {
                name,
                accountId,
                queryId,
                encryptedToken: encrypted.encrypted,
                tokenIv: encrypted.iv,
                tokenAuthTag: encrypted.authTag,
                tokenLastFour: encrypted.lastFour,
                autoSyncEnabled,
            },
            select: {
                id: true,
                name: true,
                accountId: true,
                queryId: true,
                tokenLastFour: true,
                autoSyncEnabled: true,
                lastSyncAt: true,
                lastSyncStatus: true,
                lastSyncError: true,
            },
        });

        return NextResponse.json(created, { status: 201 });
    } catch (error) {
        const msg = error instanceof Error ? error.message : 'Internal Server Error';
        if (msg.includes('NEXTAUTH_SECRET')) {
            return NextResponse.json({ error: msg }, { status: 500 });
        }
        console.error('Error saving IBKR Flex config:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
