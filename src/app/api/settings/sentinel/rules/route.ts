import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { DEMO_MAX_BODY_BYTES, checkDemoRateLimit, readDemoBoundedJson } from '@/lib/demo-mode';
import {
    DEFAULT_SENTINEL_RULES,
    VALID_SENTINEL_RULE_TYPES,
    ensureDefaultSentinelRules,
} from '@/lib/sentinel-engine';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN'], false);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'sentinel-rules-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        await ensureDefaultSentinelRules(prisma);
        const rows = await prisma.sentinelRule.findMany({
            include: { owner: { select: { id: true, name: true } } },
            orderBy: { createdAt: 'asc' },
        });
        const defMap = new Map(DEFAULT_SENTINEL_RULES.map((d) => [d.ruleType, d]));
        const rules = rows.map((r) => {
            const def = defMap.get(r.ruleType as (typeof VALID_SENTINEL_RULE_TYPES)[number]);
            return {
                id: r.id,
                ruleType: r.ruleType,
                label: def?.label ?? r.ruleType,
                description: def?.description ?? '',
                isEnabled: r.isEnabled,
                ownerId: r.ownerId,
                owner: r.owner,
                paramsJson: r.paramsJson,
                lastEvaluatedAt: r.lastEvaluatedAt ? r.lastEvaluatedAt.toISOString() : null,
                updatedAt: r.updatedAt.toISOString(),
            };
        });
        return NextResponse.json({ rules });
    } catch (error) {
        console.error('Error loading sentinel rules:', error);
        return NextResponse.json({ error: 'Failed to load sentinel rules.' }, { status: 500 });
    }
}

async function handleRuleUpdate(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN'], false);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'sentinel-rules-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{
            id?: unknown;
            isEnabled?: unknown;
            paramsJson?: unknown;
            ownerId?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;

        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!id) {
            return NextResponse.json({ error: 'Rule id is required.' }, { status: 400 });
        }

        const existing = await prisma.sentinelRule.findUnique({ where: { id } });
        if (!existing) {
            return NextResponse.json({ error: 'Sentinel rule not found.' }, { status: 404 });
        }

        const data: Record<string, unknown> = {};
        if (body.isEnabled !== undefined) data.isEnabled = Boolean(body.isEnabled);
        if (body.ownerId !== undefined) {
            data.ownerId = typeof body.ownerId === 'string' && body.ownerId.trim() ? body.ownerId.trim() : null;
        }
        if (body.paramsJson && typeof body.paramsJson === 'object' && !Array.isArray(body.paramsJson)) {
            const cleaned: Record<string, number | string | boolean> = {};
            for (const [k, v] of Object.entries(body.paramsJson as Record<string, unknown>).slice(0, 12)) {
                if (typeof v === 'number' && Number.isFinite(v)) {
                    cleaned[k] = Math.max(0, Math.min(365, v));
                } else if (typeof v === 'boolean') {
                    cleaned[k] = v;
                } else if (typeof v === 'string') {
                    cleaned[k] = v.trim().slice(0, 60);
                }
            }
            data.paramsJson = JSON.parse(JSON.stringify(cleaned));
        }

        const updated = await prisma.sentinelRule.update({
            where: { id },
            data,
            include: { owner: { select: { id: true, name: true } } },
        });
        const def = DEFAULT_SENTINEL_RULES.find((d) => d.ruleType === updated.ruleType);
        return NextResponse.json({
            id: updated.id,
            ruleType: updated.ruleType,
            label: def?.label ?? updated.ruleType,
            description: def?.description ?? '',
            isEnabled: updated.isEnabled,
            ownerId: updated.ownerId,
            owner: updated.owner,
            paramsJson: updated.paramsJson,
            lastEvaluatedAt: updated.lastEvaluatedAt ? updated.lastEvaluatedAt.toISOString() : null,
            updatedAt: updated.updatedAt.toISOString(),
        });
    } catch (error) {
        console.error('Error updating sentinel rule:', error);
        return NextResponse.json({ error: 'Failed to update sentinel rule.' }, { status: 500 });
    }
}

export async function PUT(request: Request) {
    return handleRuleUpdate(request);
}

export async function PATCH(request: Request) {
    return handleRuleUpdate(request);
}
