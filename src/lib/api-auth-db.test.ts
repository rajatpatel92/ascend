import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register("data:text/javascript," + encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "@/auth") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const auth = () => Promise.resolve(null);")
    };
  }
  if (specifier === "@/lib/prisma") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const prisma = globalThis.__apiKeyPrismaMock;")
    };
  }
  if (specifier === "next/server") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export class NextResponse extends Response { static json(data, init) { return new Response(JSON.stringify(data), { ...init, headers: { 'content-type': 'application/json', ...(init?.headers || {}) } }); } }")
    };
  }
  if (specifier.startsWith("@/")) {
    const relativePath = specifier.replace("@/", "./src/");
    return nextResolve(new URL(relativePath, "file://" + process.cwd() + "/").href, context);
  }
  return nextResolve(specifier, context);
}
`));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const globalThis: any;

const { generateScopedApiKey, requireAuth } = await import('./api-auth.ts');

test('api-auth DB-backed scoped ApiKey tests', async (t) => {
    const records = new Map<string, Record<string, unknown>>();
    let updatedLastUsedId: string | null = null;

    globalThis.__apiKeyPrismaMock = {
        apiKey: {
            findUnique: async ({ where }: { where: { tokenHash: string } }) => records.get(where.tokenHash) ?? null,
            update: async ({ where }: { where: { id: string } }) => {
                updatedLastUsedId = where.id;
                return {};
            },
        },
    };

    t.beforeEach(() => {
        records.clear();
        updatedLastUsedId = null;
        delete process.env.DEMO_MODE;
    });

    await t.test('accepts valid DB-backed READ key with owner restriction on GET and blocks POST', async () => {
        const key = generateScopedApiKey('READ');
        records.set(key.tokenHash, {
            id: 'k-read',
            name: 'Claude Read Key',
            tokenHash: key.tokenHash,
            scope: 'READ',
            allowedOwnerIds: ['owner-1'],
            lastUsedAt: null,
            expiresAt: null,
            revokedAt: null,
        });

        const getReq = new Request('http://localhost/api/instruments/equity-comp', {
            method: 'GET',
            headers: { authorization: `Bearer ${key.token}` },
        });
        const getRes = await requireAuth(getReq, { allowApiKey: true });
        assert.equal(getRes.authorized, true);
        if (getRes.authorized) {
            assert.equal(getRes.auth.apiKeyId, 'k-read');
            assert.equal(getRes.auth.apiKeyScope, 'READ');
            assert.deepEqual(getRes.auth.apiKeyOwnerIds, ['owner-1']);
        }
        assert.equal(updatedLastUsedId, 'k-read');

        const postReq = new Request('http://localhost/api/instruments/equity-comp', {
            method: 'POST',
            headers: { 'x-api-key': key.token },
        });
        const postRes = await requireAuth(postReq, { allowApiKey: true });
        assert.equal(postRes.authorized, false);
        if (!postRes.authorized) assert.equal(postRes.response.status, 403);
    });

    await t.test('rejects revoked, expired, and DEMO_MODE DB API keys', async () => {
        const revoked = generateScopedApiKey('WRITE');
        records.set(revoked.tokenHash, {
            id: 'k-rev',
            name: 'Revoked',
            tokenHash: revoked.tokenHash,
            scope: 'WRITE',
            allowedOwnerIds: null,
            revokedAt: new Date(),
            expiresAt: null,
        });
        const revRes = await requireAuth(
            new Request('http://localhost/api/x', { headers: { 'x-api-key': revoked.token } }),
            { allowApiKey: true }
        );
        assert.equal(revRes.authorized, false);

        const expired = generateScopedApiKey('WRITE');
        records.set(expired.tokenHash, {
            id: 'k-exp',
            name: 'Expired',
            tokenHash: expired.tokenHash,
            scope: 'WRITE',
            allowedOwnerIds: null,
            revokedAt: null,
            expiresAt: new Date(Date.now() - 10_000),
        });
        const expRes = await requireAuth(
            new Request('http://localhost/api/x', { headers: { 'x-api-key': expired.token } }),
            { allowApiKey: true }
        );
        assert.equal(expRes.authorized, false);

        const valid = generateScopedApiKey('WRITE');
        records.set(valid.tokenHash, {
            id: 'k-ok',
            name: 'Valid',
            tokenHash: valid.tokenHash,
            scope: 'WRITE',
            allowedOwnerIds: null,
            revokedAt: null,
            expiresAt: new Date(Date.now() + 60_000),
        });
        process.env.DEMO_MODE = 'true';
        const demoRes = await requireAuth(
            new Request('http://localhost/api/x', { headers: { 'x-api-key': valid.token } }),
            { allowApiKey: true }
        );
        assert.equal(demoRes.authorized, false);
    });

    await t.test('fails closed to empty owner array when allowedOwnerIds JSON is malformed', async () => {
        const key = generateScopedApiKey('READ');
        records.set(key.tokenHash, {
            id: 'k-bad',
            name: 'Malformed',
            tokenHash: key.tokenHash,
            scope: 'READ',
            allowedOwnerIds: 'not-an-array',
            lastUsedAt: new Date(),
            revokedAt: null,
            expiresAt: null,
        });
        const res = await requireAuth(
            new Request('http://localhost/api/x', { method: 'GET', headers: { 'x-api-key': key.token } }),
            { allowApiKey: true }
        );
        assert.equal(res.authorized, true);
        if (res.authorized) {
            assert.deepEqual(res.auth.apiKeyOwnerIds, []);
        }
    });
});
