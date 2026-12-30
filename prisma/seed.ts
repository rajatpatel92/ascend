import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { validateAdminPassword } from './seed-validation';
import { resetDemoDatabaseCore, seedMasterReferenceData } from './demo-seed';

const prisma = new PrismaClient();

async function main() {
    if ((process.env.DEMO_MODE || '').trim().toLowerCase() === 'true') {
        console.log('[Seed] DEMO_MODE=true detected; running idempotent demo seed...');
        await resetDemoDatabaseCore(prisma, { onlyIfEmpty: true });
        return;
    }

    const adminUsername = 'admin';
    const adminPassword = process.env.ADMIN_PASSWORD;

    const existingAdmin = await prisma.user.findUnique({
        where: { username: adminUsername },
    });

    if (!existingAdmin) {
        const validatedPassword = validateAdminPassword(adminPassword);
        const hashedPassword = await bcrypt.hash(validatedPassword, 10);
        await prisma.user.create({
            data: {
                username: adminUsername,
                password: hashedPassword,
                role: 'ADMIN',
                hasUnrestrictedAccess: true,
            },
        });
        console.log(`Admin user created with username: ${adminUsername}`);
    } else {
        console.log('Admin user already exists.');
    }

    await seedMasterReferenceData(prisma, true);
    console.log('Master reference data seeded.');
}

main()
    .catch((e) => {
        console.error(e);
        process.exit(1);
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
