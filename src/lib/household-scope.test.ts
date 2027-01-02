import test from 'node:test';
import assert from 'node:assert/strict';
import {
    assertAccountAccess,
    assertOwnerAccess,
    filterActivitiesByOwnerScope,
    pickOwnerIdParam,
    resolveAccessibleOwnerScope,
    resolveProfileScopeKey,
} from './household-scope.ts';

test('resolveAccessibleOwnerScope grants unrestricted access to ADMIN, API keys, and unrestricted users', async () => {
    const mockPrisma = {
        user: {
            findUnique: async () => ({
                hasUnrestrictedAccess: true,
                ownerAccess: [],
            }),
        },
    };

    const adminScope = await resolveAccessibleOwnerScope({ userId: 'u1', role: 'ADMIN', isApiKey: false }, mockPrisma);
    assert.equal(adminScope.unrestricted, true);
    assert.equal(adminScope.scopeKey, 'ALL');

    const apiScope = await resolveAccessibleOwnerScope({ userId: null, role: 'EDITOR', isApiKey: true }, mockPrisma);
    assert.equal(apiScope.unrestricted, true);

    const unrestrictedUser = await resolveAccessibleOwnerScope({ userId: 'u2', role: 'VIEWER', isApiKey: false }, mockPrisma);
    assert.equal(unrestrictedUser.unrestricted, true);
});

test('resolveAccessibleOwnerScope fails closed and enforces READ vs WRITE on Joint accounts', async () => {
    const restrictedPrisma = {
        user: {
            findUnique: async () => ({
                hasUnrestrictedAccess: false,
                ownerAccess: [
                    { ownerId: 'alex', accessLevel: 'MANAGE' },
                    { ownerId: 'kid', accessLevel: 'VIEW' },
                ],
            }),
        },
    };

    const scope = await resolveAccessibleOwnerScope({ userId: 'u-alex', role: 'EDITOR', isApiKey: false }, restrictedPrisma);
    assert.equal(scope.unrestricted, false);
    assert.equal(assertOwnerAccess('alex', scope, 'WRITE'), true);
    assert.equal(assertOwnerAccess('kid', scope, 'READ'), true);
    assert.equal(assertOwnerAccess('kid', scope, 'WRITE'), false);
    assert.equal(assertOwnerAccess('jordan', scope, 'READ'), false);

    // Joint account owned by alex (MANAGE) + jordan (no access): readable by alex, NOT writable by alex
    const jointAcc = {
        id: 'acc-joint',
        ownerships: [
            { ownerId: 'alex', ownershipPercent: 50 },
            { ownerId: 'jordan', ownershipPercent: 50 },
        ],
    };
    assert.equal(assertAccountAccess(jointAcc, scope, 'READ'), true);
    assert.equal(assertAccountAccess(jointAcc, scope, 'WRITE'), false);

    // 0% ownership rows must be ignored for both READ and WRITE access
    const zeroPctJoint = {
        id: 'acc-zero',
        ownerships: [
            { ownerId: 'alex', ownershipPercent: 100 },
            { ownerId: 'jordan', ownershipPercent: 0 },
        ],
    };
    assert.equal(assertAccountAccess(zeroPctJoint, scope, 'WRITE'), true);
    assert.equal(
        assertAccountAccess(
            { id: 'acc-zero-read', ownerships: [{ ownerId: 'alex', ownershipPercent: 0 }] },
            scope,
            'READ'
        ),
        false
    );

    // Unowned legacy account denied for restricted user
    assert.equal(assertAccountAccess({ id: 'legacy', ownerships: [] }, scope, 'READ'), false);

    const filtered = filterActivitiesByOwnerScope(
        [
            { accountId: 'acc-alex', account: { id: 'acc-alex', ownerships: [{ ownerId: 'alex' }] } },
            { accountId: 'acc-jordan', account: { id: 'acc-jordan', ownerships: [{ ownerId: 'jordan' }] } },
            { accountId: null, account: null },
        ],
        scope
    );
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].accountId, 'acc-alex');

    // Profile scopeKey validation blocks BOTH global READ and global WRITE for restricted users (H2)
    const globalWrite = resolveProfileScopeKey('global', scope, 'WRITE');
    assert.equal(globalWrite.ok, false);
    if (!globalWrite.ok) assert.equal(globalWrite.status, 403);
    const globalRead = resolveProfileScopeKey(null, scope, 'READ');
    assert.equal(globalRead.ok, false);
    if (!globalRead.ok) assert.equal(globalRead.status, 403);
    assert.equal(resolveProfileScopeKey('jordan', scope, 'READ').ok, false);
    const validOwner = resolveProfileScopeKey('alex', scope, 'WRITE');
    assert.equal(validOwner.ok, true);
    if (validOwner.ok) assert.equal(validOwner.scopeKey, 'owner:alex');

    // pickOwnerIdParam ignores empty body string and falls back to query param
    assert.equal(pickOwnerIdParam('', 'alex'), 'alex');
    assert.equal(pickOwnerIdParam('  ', 'kid'), 'kid');
    assert.equal(pickOwnerIdParam('alex', 'kid'), 'alex');

    // Missing user row fails closed
    const missingPrisma = { user: { findUnique: async () => null } };
    const missingScope = await resolveAccessibleOwnerScope({ userId: 'ghost', role: 'VIEWER', isApiKey: false }, missingPrisma);
    assert.equal(missingScope.unrestricted, false);
    assert.equal(missingScope.allowedOwnerIds?.size, 0);

    // Missing prisma.user.findUnique fails closed (M4)
    const brokenClientScope = await resolveAccessibleOwnerScope({ userId: 'u-alex', role: 'EDITOR', isApiKey: false }, {});
    assert.equal(brokenClientScope.unrestricted, false);
    assert.equal(brokenClientScope.allowedOwnerIds?.size, 0);
    assert.equal(brokenClientScope.scopeKey, 'OWNER:NONE');
});

test('resolveAccessibleOwnerScope enforces apiKeyOwnerIds fail-closed and blocks writes for READ keys', async () => {
    const mockPrisma = {};

    const scopedRead = await resolveAccessibleOwnerScope(
        { isApiKey: true, apiKeyScope: 'READ', apiKeyOwnerIds: ['alex'] },
        mockPrisma
    );
    assert.equal(scopedRead.unrestricted, false);
    assert.equal(assertOwnerAccess('alex', scopedRead, 'READ'), true);
    assert.equal(assertOwnerAccess('alex', scopedRead, 'WRITE'), false);
    assert.equal(assertOwnerAccess('jordan', scopedRead, 'READ'), false);
    assert.equal(resolveProfileScopeKey('global', scopedRead, 'READ').ok, false);

    const scopedWrite = await resolveAccessibleOwnerScope(
        { isApiKey: true, apiKeyScope: 'WRITE', apiKeyOwnerIds: ['alex'] },
        mockPrisma
    );
    assert.equal(scopedWrite.unrestricted, false);
    assert.equal(assertOwnerAccess('alex', scopedWrite, 'WRITE'), true);
    assert.equal(assertOwnerAccess('jordan', scopedWrite, 'WRITE'), false);

    const emptyOwnerKey = await resolveAccessibleOwnerScope(
        { isApiKey: true, apiKeyScope: 'WRITE', apiKeyOwnerIds: [] },
        mockPrisma
    );
    assert.equal(emptyOwnerKey.unrestricted, false);
    assert.equal(emptyOwnerKey.allowedOwnerIds?.size, 0);
    assert.equal(emptyOwnerKey.scopeKey, 'OWNER:NONE');
    assert.equal(assertOwnerAccess('alex', emptyOwnerKey, 'READ'), false);

    const unrestrictedRead = await resolveAccessibleOwnerScope(
        { isApiKey: true, apiKeyScope: 'READ', apiKeyOwnerIds: null },
        mockPrisma
    );
    assert.equal(unrestrictedRead.unrestricted, true);
    assert.equal(assertOwnerAccess('alex', unrestrictedRead, 'READ'), true);
    assert.equal(assertOwnerAccess('alex', unrestrictedRead, 'WRITE'), false);
    assert.equal(
        assertAccountAccess({ id: 'acc-1', ownerships: [{ ownerId: 'alex', ownershipPercent: 100 }] }, unrestrictedRead, 'WRITE'),
        false
    );
    assert.equal(resolveProfileScopeKey('global', unrestrictedRead, 'WRITE').ok, false);
});

