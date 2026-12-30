import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { resolveAccessibleOwnerScope } from '@/lib/household-scope';
import {
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    isDemoMode,
    readDemoBoundedJson,
} from '@/lib/demo-mode';

export const dynamic = 'force-dynamic';

const MAX_DEMO_TEMPLATES = 20;

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    try {
        const templates = await prisma.importTemplate.findMany({
            orderBy: { name: 'asc' },
            select: {
                id: true,
                name: true,
                brokerSlug: true,
                mappingConfig: true,
                createdByUserId: true,
                createdAt: true,
                updatedAt: true,
            },
        });
        return NextResponse.json(templates);
    } catch (error) {
        console.error('Error fetching import templates:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'import-templates-write', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{
            name?: unknown;
            brokerSlug?: unknown;
            mappingConfig?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};

        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name || name.length > 80) {
            return NextResponse.json({ error: 'Template name is required (max 80 chars).' }, { status: 400 });
        }
        const mappingConfig = body.mappingConfig;
        if (!mappingConfig || typeof mappingConfig !== 'object' || Array.isArray(mappingConfig)) {
            return NextResponse.json({ error: 'mappingConfig must be an object.' }, { status: 400 });
        }
        const dateCol = (mappingConfig as Record<string, unknown>).dateCol;
        if (typeof dateCol !== 'string' || !dateCol.trim()) {
            return NextResponse.json({ error: 'mappingConfig.dateCol is required.' }, { status: 400 });
        }

        if (isDemoMode()) {
            const count = await prisma.importTemplate.count();
            const existing = await prisma.importTemplate.findUnique({ where: { name }, select: { id: true } });
            if (!existing && count >= MAX_DEMO_TEMPLATES) {
                return NextResponse.json({ error: `Demo mode limits saved import templates to ${MAX_DEMO_TEMPLATES}.` }, { status: 429 });
            }
        }

        const brokerSlug = typeof body.brokerSlug === 'string' && body.brokerSlug.trim()
            ? body.brokerSlug.trim().slice(0, 64)
            : null;

        const saved = await prisma.importTemplate.upsert({
            where: { name },
            create: {
                name,
                brokerSlug,
                mappingConfig: mappingConfig as Prisma.InputJsonValue,
                createdByUserId: authResult.auth.userId ?? null,
            },
            update: {
                brokerSlug,
                mappingConfig: mappingConfig as Prisma.InputJsonValue,
            },
        });

        return NextResponse.json(saved, { status: 201 });
    } catch (error) {
        console.error('Error saving import template:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

export async function DELETE(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    try {
        const { searchParams } = new URL(request.url);
        const id = searchParams.get('id')?.trim();
        if (!id) {
            return NextResponse.json({ error: 'Template id is required.' }, { status: 400 });
        }
        const existing = await prisma.importTemplate.findUnique({ where: { id } });
        if (!existing) {
            return NextResponse.json({ error: 'Import template not found.' }, { status: 404 });
        }
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        if (!scope.unrestricted && existing.createdByUserId !== authResult.auth.userId) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        await prisma.importTemplate.delete({ where: { id } });
        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Error deleting import template:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
