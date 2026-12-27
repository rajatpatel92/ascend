/* eslint-disable @typescript-eslint/no-explicit-any */
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { invalidatePortfolioMutationCaches } from "@/lib/cache-invalidation";
import { resolveAccessibleOwnerScope } from "@/lib/household-scope";
import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import {
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoForbiddenResponse,
    isDemoMode,
    readDemoBoundedJson,
} from "@/lib/demo-mode";

const VALID_ACCESS_LEVELS = new Set(['VIEW', 'MANAGE']);
const VALID_ROLES = new Set(['ADMIN', 'EDITOR', 'VIEWER']);

export async function GET(req: Request) {
    const session = await auth();
    if (!session) {
        return new NextResponse("Unauthorized", { status: 401 });
    }

    const rateLimited = checkDemoRateLimit(req, 'users-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    const userRole = (session.user as any).role;
    const userId = session.user?.id;

    try {
        const scope = await resolveAccessibleOwnerScope(
            { userId: userId ?? null, role: userRole, isApiKey: false },
            prisma
        );
        const canListAll = userRole === 'ADMIN' || (userRole === 'EDITOR' && scope.unrestricted);
        const whereClause: any = canListAll ? {} : { id: userId };

        const users = await prisma.user.findMany({
            where: whereClause,
            select: {
                id: true,
                username: true,
                name: true,
                role: true,
                hasUnrestrictedAccess: true,
                ownerAccess: {
                    select: {
                        ownerId: true,
                        accessLevel: true,
                        owner: {
                            select: { id: true, name: true, slug: true },
                        },
                    },
                },
                createdAt: true,
            },
            orderBy: { createdAt: 'desc' }
        });
        return NextResponse.json(users);
    } catch (error) {
        console.error("Error fetching users:", error);
        return new NextResponse("Internal Server Error", { status: 500 });
    }
}

export async function POST(req: Request) {
    if (isDemoMode()) {
        return demoForbiddenResponse("Creating users is disabled in demo mode.");
    }
    const session = await auth();
    if (!session || (session.user as any).role !== 'ADMIN') {
        return new NextResponse("Unauthorized", { status: 401 });
    }

    try {
        const bounded = await readDemoBoundedJson<{
            username?: unknown;
            password?: unknown;
            role?: unknown;
            name?: unknown;
            hasUnrestrictedAccess?: unknown;
            ownerAccess?: unknown;
        }>(req, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const { username, password, role, name, hasUnrestrictedAccess, ownerAccess } = body;

        const cleanUsername = typeof username === 'string' ? username.trim() : '';
        if (!cleanUsername || typeof password !== 'string' || !password || typeof role !== 'string') {
            return new NextResponse("Missing required fields", { status: 400 });
        }

        const normalizedRole = role.trim().toUpperCase();
        if (!VALID_ROLES.has(normalizedRole)) {
            return NextResponse.json({ error: 'Invalid role.' }, { status: 400 });
        }

        const existingUser = await prisma.user.findUnique({
            where: { username: cleanUsername }
        });

        if (existingUser) {
            return new NextResponse("Username already exists", { status: 400 });
        }

        const validatedOwnerAccess: Array<{ ownerId: string; accessLevel: string }> = [];
        if (ownerAccess !== undefined) {
            if (!Array.isArray(ownerAccess)) {
                return NextResponse.json({ error: 'ownerAccess must be an array.' }, { status: 400 });
            }
            const seenOwnerIds = new Set<string>();
            for (const entry of ownerAccess) {
                const ownerId = typeof entry?.ownerId === 'string' ? entry.ownerId.trim() : '';
                const level = typeof entry?.accessLevel === 'string' ? entry.accessLevel.trim().toUpperCase() : 'VIEW';
                if (!ownerId || seenOwnerIds.has(ownerId) || !VALID_ACCESS_LEVELS.has(level)) {
                    return NextResponse.json({ error: 'Invalid ownerAccess entry.' }, { status: 400 });
                }
                seenOwnerIds.add(ownerId);
                validatedOwnerAccess.push({ ownerId, accessLevel: level });
            }
            if (validatedOwnerAccess.length > 0) {
                const existingOwners = await prisma.owner.findMany({
                    where: { id: { in: validatedOwnerAccess.map((e) => e.ownerId) } },
                    select: { id: true },
                });
                if (existingOwners.length !== validatedOwnerAccess.length) {
                    return NextResponse.json({ error: 'One or more specified owners do not exist.' }, { status: 400 });
                }
            }
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        const unrestricted = normalizedRole === 'ADMIN'
            ? true
            : typeof hasUnrestrictedAccess === 'boolean'
              ? hasUnrestrictedAccess
              : false;

        const user = await prisma.user.create({
            data: {
                username: cleanUsername,
                password: hashedPassword,
                role: normalizedRole,
                name: typeof name === 'string' ? name.trim() || null : null,
                hasUnrestrictedAccess: unrestricted,
                ...(validatedOwnerAccess.length > 0
                    ? {
                          ownerAccess: {
                              create: validatedOwnerAccess,
                          },
                      }
                    : {}),
            }
        });
        invalidatePortfolioMutationCaches();

        return NextResponse.json({
            id: user.id,
            username: user.username,
            role: user.role,
            hasUnrestrictedAccess: user.hasUnrestrictedAccess,
        });
    } catch (error) {
        console.error("Error creating user:", error);
        return new NextResponse("Internal Server Error", { status: 500 });
    }
}
