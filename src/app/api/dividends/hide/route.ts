import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { auth } from "@/auth";
import {
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
    validateMaxStringLength,
} from '@/lib/demo-mode';

const MAX_DEMO_HIDDEN_DIVIDENDS = 100;

export async function POST(request: Request) {
    const session = await auth();
    if (!session) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const userRole = (session.user as any)?.role;
    if (userRole !== 'ADMIN' && userRole !== 'EDITOR') {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const rateLimited = checkDemoRateLimit(request, 'dividends-hide', 30, 60_000);
    if (rateLimited) return rateLimited;
    try {
        const bounded = await readDemoBoundedJson<{
            symbol?: unknown;
            date?: string | number | Date;
            amount?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const { symbol, date, amount } = body;

        if (!symbol || !date) {
            return NextResponse.json({ error: 'Missing symbol or date' }, { status: 400 });
        }

        if (isDemoMode()) {
            if (typeof symbol !== 'string' || !symbol.trim() || !validateMaxStringLength(symbol, 32)) {
                return NextResponse.json({ error: 'Invalid symbol' }, { status: 400 });
            }
        }

        const safeSymbol = typeof symbol === 'string' ? symbol.trim().toUpperCase() : '';
        if (!safeSymbol) {
            return NextResponse.json({ error: 'Invalid symbol' }, { status: 400 });
        }

        const d = new Date(date);
        if (Number.isNaN(d.getTime())) {
            return NextResponse.json({ error: 'Invalid date' }, { status: 400 });
        }

        let parsedAmount: number | undefined;
        if (amount !== undefined && amount !== null && amount !== '') {
            const num = Number(amount);
            if (!Number.isFinite(num) || num < 0) {
                return NextResponse.json({ error: 'Invalid amount' }, { status: 400 });
            }
            parsedAmount = num;
        }

        const txRes = await prisma.$transaction(async (tx) => {
            if (isDemoMode()) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(72839111)`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
                const existingCount = await tx.hiddenDividend.count();
                if (existingCount >= MAX_DEMO_HIDDEN_DIVIDENDS) {
                    const existing = await tx.hiddenDividend.findUnique({
                        where: { symbol_date: { symbol: safeSymbol, date: d } },
                        select: { id: true },
                    });
                    if (!existing) {
                        return { ok: false as const, response: demoLimitResponse('hidden dividends', MAX_DEMO_HIDDEN_DIVIDENDS) };
                    }
                }
            }

            const hiddenDividend = await tx.hiddenDividend.upsert({
                where: {
                    symbol_date: {
                        symbol: safeSymbol,
                        date: d
                    }
                },
                update: {
                    amount: parsedAmount
                },
                create: {
                    symbol: safeSymbol,
                    date: d,
                    amount: parsedAmount ?? null
                }
            });
            return { ok: true as const, hiddenDividend };
        });

        if (!txRes.ok) return txRes.response;
        return NextResponse.json(txRes.hiddenDividend);
    } catch (error) {
        console.error('Error hiding dividend:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

export async function DELETE(request: Request) {
    const session = await auth();
    if (!session) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const userRole = (session.user as any)?.role;
    if (userRole !== 'ADMIN' && userRole !== 'EDITOR') {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const rateLimited = checkDemoRateLimit(request, 'dividends-hide', 30, 60_000);
    if (rateLimited) return rateLimited;
    try {
        const bounded = await readDemoBoundedJson<{
            symbol?: unknown;
            date?: string | number | Date;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const { symbol, date } = body;

        if (typeof symbol !== 'string' || !symbol.trim() || !date) {
            return NextResponse.json({ error: 'Missing symbol or date' }, { status: 400 });
        }

        const d = new Date(date);
        if (Number.isNaN(d.getTime())) {
            return NextResponse.json({ error: 'Invalid date' }, { status: 400 });
        }

        await prisma.hiddenDividend.deleteMany({
            where: {
                symbol: symbol.trim().toUpperCase(),
                date: d
            }
        });

        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Error unhiding dividend:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
