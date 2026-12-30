/* eslint-disable @typescript-eslint/no-explicit-any */
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { invalidatePortfolioMutationCaches } from "@/lib/cache-invalidation";
import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import {
    DEMO_MAX_BODY_BYTES,
    demoForbiddenResponse,
    isDemoMode,
    readDemoBoundedJson,
} from "@/lib/demo-mode";

const VALID_ACCESS_LEVELS = new Set(['VIEW', 'MANAGE']);
const VALID_ROLES = new Set(['ADMIN', 'EDITOR', 'VIEWER']);

export async function DELETE(
    req: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    if (isDemoMode()) {
        return demoForbiddenResponse("Deleting users is disabled in demo mode.");
    }
    const session = await auth();
    if (!session || (session.user as any).role !== 'ADMIN') {
        return new NextResponse("Unauthorized", { status: 401 });
    }

    const { id } = await params;

    try {
        if (session.user?.id === id) {
            return new NextResponse("Cannot delete yourself", { status: 400 });
        }

        await prisma.user.delete({
            where: { id }
        });
        invalidatePortfolioMutationCaches();

        return new NextResponse(null, { status: 204 });
    } catch (error) {
        console.error("Error deleting user:", error);
        return new NextResponse("Internal Server Error", { status: 500 });
    }
}

export async function PUT(
    req: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    if (isDemoMode()) {
        return demoForbiddenResponse("Modifying users or passwords is disabled in demo mode.");
    }
    const session = await auth();
    const { id } = await params;

    if (!session || ((session.user as any).role !== 'ADMIN' && session.user?.id !== id)) {
        return new NextResponse("Unauthorized", { status: 401 });
    }

    const isAdmin = (session.user as any).role === 'ADMIN';

    try {
        const bounded = await readDemoBoundedJson<{
            name?: unknown;
            password?: unknown;
            role?: unknown;
            hasUnrestrictedAccess?: unknown;
            ownerAccess?: unknown;
        }>(req, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const { name, password, role, hasUnrestrictedAccess, ownerAccess } = body;

        const existingUser = await prisma.user.findUnique({
            where: { id },
            select: { id: true, role: true },
        });
        if (!existingUser) {
            return NextResponse.json({ error: 'User not found.' }, { status: 404 });
        }

        const updateData: any = {};
        if (name !== undefined) {
            if (name !== null && typeof name !== 'string') {
                return NextResponse.json({ error: 'Invalid name.' }, { status: 400 });
            }
            updateData.name = typeof name === 'string' ? name.trim() || null : null;
        }

        if (role !== undefined && role !== null && role !== '') {
            if (typeof role !== 'string') {
                return NextResponse.json({ error: 'Invalid role.' }, { status: 400 });
            }
            const normalizedRole = role.trim().toUpperCase();
            if (!VALID_ROLES.has(normalizedRole)) {
                return NextResponse.json({ error: 'Invalid role.' }, { status: 400 });
            }
            if (normalizedRole !== existingUser.role) {
                if (!isAdmin) {
                    return new NextResponse("Unauthorized to change role", { status: 403 });
                }
                updateData.role = normalizedRole;
                if (normalizedRole === 'ADMIN') {
                    updateData.hasUnrestrictedAccess = true;
                }
            }
        }

        if (hasUnrestrictedAccess !== undefined) {
            if (!isAdmin) {
                return NextResponse.json({ error: "Only admins can modify access scope." }, { status: 403 });
            }
            if (typeof hasUnrestrictedAccess !== 'boolean') {
                return NextResponse.json({ error: "hasUnrestrictedAccess must be a boolean." }, { status: 400 });
            }
            const effectiveRole = updateData.role || existingUser.role;
            updateData.hasUnrestrictedAccess = effectiveRole === 'ADMIN' ? true : hasUnrestrictedAccess;
        }

        let validatedOwnerAccess: Array<{ ownerId: string; accessLevel: string }> | null = null;
        if (ownerAccess !== undefined) {
            if (!isAdmin) {
                return NextResponse.json({ error: "Only admins can modify owner assignments." }, { status: 403 });
            }
            if (!Array.isArray(ownerAccess)) {
                return NextResponse.json({ error: "ownerAccess must be an array." }, { status: 400 });
            }
            const seen = new Set<string>();
            validatedOwnerAccess = [];
            for (const entry of ownerAccess) {
                const ownerId = typeof entry?.ownerId === 'string' ? entry.ownerId.trim() : '';
                const level = typeof entry?.accessLevel === 'string' ? entry.accessLevel.trim().toUpperCase() : 'VIEW';
                if (!ownerId || seen.has(ownerId) || !VALID_ACCESS_LEVELS.has(level)) {
                    return NextResponse.json({ error: 'Invalid ownerAccess entry.' }, { status: 400 });
                }
                seen.add(ownerId);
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

        if (password !== undefined && password !== null && password !== '') {
            if (typeof password !== 'string') {
                return NextResponse.json({ error: 'Invalid password.' }, { status: 400 });
            }
            updateData.password = await bcrypt.hash(password, 10);
        }

        await prisma.$transaction(async (tx) => {
            if (validatedOwnerAccess !== null) {
                await tx.userOwnerAccess.deleteMany({ where: { userId: id } });
                if (validatedOwnerAccess.length > 0) {
                    await tx.userOwnerAccess.createMany({
                        data: validatedOwnerAccess.map((entry) => ({
                            userId: id,
                            ownerId: entry.ownerId,
                            accessLevel: entry.accessLevel,
                        })),
                    });
                }
            }
            await tx.user.update({
                where: { id },
                data: updateData
            });
        });
        invalidatePortfolioMutationCaches();

        return new NextResponse(null, { status: 200 });
    } catch (error) {
        console.error("Error updating user:", error);
        return new NextResponse("Internal Server Error", { status: 500 });
    }
}
