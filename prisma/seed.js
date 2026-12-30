"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const client_1 = require("@prisma/client");
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const seed_validation_1 = require("./seed-validation");
const demo_seed_1 = require("./demo-seed");
const prisma = new client_1.PrismaClient();
async function main() {
    if ((process.env.DEMO_MODE || '').trim().toLowerCase() === 'true') {
        console.log('[Seed] DEMO_MODE=true detected; running idempotent demo seed...');
        await (0, demo_seed_1.resetDemoDatabaseCore)(prisma, { onlyIfEmpty: true });
        return;
    }
    const adminUsername = 'admin';
    const adminPassword = process.env.ADMIN_PASSWORD;
    const existingAdmin = await prisma.user.findUnique({
        where: { username: adminUsername },
    });
    if (!existingAdmin) {
        const validatedPassword = (0, seed_validation_1.validateAdminPassword)(adminPassword);
        const hashedPassword = await bcryptjs_1.default.hash(validatedPassword, 10);
        await prisma.user.create({
            data: {
                username: adminUsername,
                password: hashedPassword,
                role: 'ADMIN',
                hasUnrestrictedAccess: true,
            },
        });
        console.log(`Admin user created with username: ${adminUsername}`);
    }
    else {
        console.log('Admin user already exists.');
    }
    await (0, demo_seed_1.seedMasterReferenceData)(prisma, true);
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
