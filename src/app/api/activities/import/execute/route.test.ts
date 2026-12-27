import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Import Execute route structural & security verification', async (t) => {
    const filePath = path.resolve('src/app/api/activities/import/execute/route.ts');
    const content = fs.readFileSync(filePath, 'utf8');

    await t.test('Enforces requireAuth with ADMIN/EDITOR roles and household owner scope', () => {
        assert.ok(content.includes("requireAuth(req, ['ADMIN', 'EDITOR'], true)"), 'Should enforce requireAuth');
        assert.ok(content.includes('resolveAccessibleOwnerScope'), 'Should resolve accessible owner scope');
        assert.ok(content.includes("assertAccountAccess(acc, scope, 'WRITE')"), 'Should enforce WRITE check on target accounts');
    });

    await t.test('Uses tx.currency.createMany and tx.investment.createMany inside transaction with skipDuplicates', () => {
        assert.ok(content.includes('tx.currency.createMany'), 'Should bulk insert currencies in transaction');
        assert.ok(content.includes('tx.investment.createMany'), 'Should bulk insert investments in transaction');
        assert.ok(content.includes('tx.activity.createMany'), 'Should bulk insert activities in transaction');
        const skipMatches = content.match(/skipDuplicates:\s*true/g);
        assert.ok(skipMatches && skipMatches.length >= 3, 'All three createMany calls should pass skipDuplicates: true');
    });

    await t.test('Persists Phase 4 idempotency, FX, and pure-cash fields', () => {
        assert.ok(content.includes('importHash:'), 'Should persist importHash');
        assert.ok(content.includes('fxRateToUsd'), 'Should persist fxRateToUsd');
        assert.ok(content.includes('externalRef:'), 'Should persist externalRef');
        assert.ok(content.includes('PURE_CASH_ACTIVITY_TYPES'), 'Should handle pure cash entries with nullable investmentId');
    });

    await t.test('Does not call individual prisma.investment.create in a loop', () => {
        assert.ok(!content.includes('prisma.investment.create({'), 'Should not call individual prisma.investment.create');
    });
});
