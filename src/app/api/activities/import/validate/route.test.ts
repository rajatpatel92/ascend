import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Activity Import Validate API Route - Structural and Security Verification', async (t) => {
    const filePath = path.resolve('src/app/api/activities/import/validate/route.ts');
    const content = fs.readFileSync(filePath, 'utf8');

    await t.test('Enforces requireAuth with ADMIN/EDITOR roles and household owner scope', () => {
        assert.ok(content.includes("requireAuth(req, ['ADMIN', 'EDITOR'], true)"), 'Should enforce requireAuth');
        assert.ok(content.includes('resolveAccessibleOwnerScope'), 'Should resolve accessible owner scope');
        assert.ok(content.includes('buildAccountOwnerWhere'), 'Should scope account lookups');
    });

    await t.test('Parallelizes account and platform DB fetches using Promise.all', () => {
        assert.ok(content.includes('Promise.all(['), 'Should use Promise.all');
        assert.ok(content.includes('prisma.account.findMany'), 'Should query accounts inside Promise.all');
        assert.ok(content.includes('prisma.platform.findMany()'), 'Should query platforms inside Promise.all');
    });

    await t.test('Supports universal format detection, importHash dedup, and papaparse', () => {
        assert.ok(content.includes('Papa.parse'), 'Should use Papa.parse');
        assert.ok(content.includes('detectAndParseImport'), 'Should call universal format detector');
        assert.ok(content.includes('assignImportHashes'), 'Should assign SHA-256 importHash fingerprints');
        assert.ok(content.includes("detectedFormat: 'UNKNOWN_CSV'"), 'Should return UNKNOWN_CSV for visual column mapper');
    });
});
