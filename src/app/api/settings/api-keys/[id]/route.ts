import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { checkDemoRateLimit } from '@/lib/demo-mode';

export async function DELETE(
    request: Request,
    context: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN'], false);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'api-keys-write', 15, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await context.params;
        const existing = await prisma.apiKey.findUnique({ where: { id }, select: { id: true, revokedAt: true } });
        if (!existing) {
            return NextResponse.json({ error: 'API key not found.' }, { status: 404 });
        }
        const revokedAt = existing.revokedAt ?? new Date();
        await prisma.apiKey.update({
            where: { id },
            data: { revokedAt },
        });
        return NextResponse.json({ success: true, id, revokedAt: revokedAt.toISOString() });
    } catch (error) {
        console.error('Error revoking API key:', error);
        return NextResponse.json({ error: 'Failed to revoke API key.' }, { status: 500 });
    }
}
