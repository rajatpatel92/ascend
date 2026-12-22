import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Security Check: account-types and yearly limits routes enforce ADMIN requireAuth and validation', () => {
    const routes = [
        'src/app/api/settings/account-types/route.ts',
        'src/app/api/settings/account-types/[id]/route.ts',
        'src/app/api/settings/account-types/[id]/limits/route.ts',
        'src/app/api/settings/account-types/[id]/limits/[limitId]/route.ts'
    ];

    for (const relPath of routes) {
        const content = fs.readFileSync(path.resolve(relPath), 'utf8');
        assert.ok(
            content.includes("requireAuth(request, ['ADMIN'], true)"),
            `${relPath} must enforce ADMIN auth on mutating handlers`
        );
        assert.ok(
            content.includes('invalidatePortfolioMutationCaches()'),
            `${relPath} must invalidate portfolio caches after mutations`
        );
    }

    const baseRoute = fs.readFileSync(path.resolve('src/app/api/settings/account-types/route.ts'), 'utf8');
    assert.ok(baseRoute.includes('isValidTaxStatus'), 'POST account-types must validate taxStatus');

    const limitRoute = fs.readFileSync(path.resolve('src/app/api/settings/account-types/[id]/limits/route.ts'), 'utf8');
    assert.ok(limitRoute.includes('validateContributionLimitPayload'), 'POST limits must validate payload');
});
