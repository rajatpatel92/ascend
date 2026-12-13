import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(
    'data:text/javascript,' +
        encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "next/server") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent(\`
        export class NextResponse extends Response {
          static json(body, init) {
            return Response.json(body, init);
          }
        }
      \`)
    };
  }
  if (specifier === "@/lib/prisma") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const prisma = globalThis.__userThemePrismaMock;")
    };
  }
  if (specifier === "@/auth") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const auth = () => Promise.resolve(globalThis.__userThemeSession);")
    };
  }
  if (specifier.startsWith("@/")) {
    let relativePath = specifier.replace("@/", "./src/");
    if (!relativePath.endsWith('.ts') && !relativePath.endsWith('.js') && !relativePath.endsWith('.json')) {
      relativePath += '.ts';
    }
    return nextResolve(new URL(relativePath, "file://" + process.cwd() + "/").href, context);
  }
  return nextResolve(specifier, context);
}
`),
);

const store = new Map<string, string>();

const prismaMock = {
    systemSetting: {
        findUnique: async (args: { where: { key: string } }) => {
            const val = store.get(args.where.key);
            return val !== undefined ? { key: args.where.key, value: val } : null;
        },
        upsert: async (args: {
            where: { key: string };
            create: { key: string; value: string };
            update: { value: string };
        }) => {
            const val = store.has(args.where.key) ? args.update.value : args.create.value;
            store.set(args.where.key, val);
            return { key: args.where.key, value: val };
        },
    },
};

(globalThis as Record<string, unknown>).__userThemePrismaMock = prismaMock;
(globalThis as Record<string, unknown>).__userThemeSession = {
    user: { id: 'viewer-1', role: 'VIEWER' },
};

const { GET, PUT } = await import('./route.ts');

test('/api/user/theme returns 401 when unauthenticated or missing userId', async () => {
    (globalThis as Record<string, unknown>).__userThemeSession = null;
    const unauthRes = await GET(new Request('http://localhost/api/user/theme'));
    assert.equal(unauthRes.status, 401);

    (globalThis as Record<string, unknown>).__userThemeSession = { user: { role: 'VIEWER' } };
    const noIdRes = await PUT(
        new Request('http://localhost/api/user/theme', {
            method: 'PUT',
            body: JSON.stringify({ mode: 'dark' }),
        }),
    );
    assert.equal(noIdRes.status, 401);
});

test('/api/user/theme allows VIEWER to read, sanitize, and persist per-user theme', async () => {
    store.clear();
    (globalThis as Record<string, unknown>).__userThemeSession = {
        user: { id: 'viewer-42', role: 'VIEWER' },
    };

    const emptyRes = await GET(new Request('http://localhost/api/user/theme'));
    assert.equal(emptyRes.status, 200);
    const emptyBody = await emptyRes.json();
    assert.equal(emptyBody.preference, null);

    const putRes = await PUT(
        new Request('http://localhost/api/user/theme', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                mode: 'dark',
                activeThemeId: 'bloomberg-amber',
                darkPresetId: 'bloomberg-amber',
                font: 'mono',
                density: 'compact',
                motion: 'reduced',
                customThemes: [
                    {
                        id: 'amber-pro',
                        name: 'Amber Pro',
                        polarity: 'dark',
                        colors: {
                            primary: 'red; url(evil)', // should be sanitized out!
                            background: '#0a0a0c',
                            cardBg: '#141418',
                            sidebarBg: '#070709',
                            heroEnd: '#451a03',
                        },
                    },
                ],
                updatedAt: 99999,
            }),
        }),
    );
    assert.equal(putRes.status, 200);
    const putBody = await putRes.json();
    assert.equal(putBody.success, true);
    assert.equal(putBody.preference.activeThemeId, 'bloomberg-amber');
    assert.equal(putBody.preference.font, 'mono');
    assert.equal(putBody.preference.density, 'compact');
    assert.equal(putBody.preference.motion, 'reduced');
    assert.match(putBody.preference.customThemes[0].colors.primary, /^#[0-9a-f]{6}$/);
    assert.ok(store.has('user_theme_v1:viewer-42'));

    const getRes = await GET(new Request('http://localhost/api/user/theme'));
    assert.equal(getRes.status, 200);
    const getBody = await getRes.json();
    assert.equal(getBody.preference.activeThemeId, 'bloomberg-amber');
    assert.equal(getBody.preference.motion, 'reduced');
    assert.equal(getBody.preference.updatedAt, 99999);

    const badMotionRes = await PUT(
        new Request('http://localhost/api/user/theme', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'dark', motion: 'invalid-value' }),
        }),
    );
    assert.equal(badMotionRes.status, 200);
    const badMotionBody = await badMotionRes.json();
    assert.equal(badMotionBody.preference.motion, 'system');
});

test('/api/user/theme rejects oversized (>32KB) and invalid JSON payloads with 400', async () => {
    (globalThis as Record<string, unknown>).__userThemeSession = {
        user: { id: 'admin-1', role: 'ADMIN' },
    };

    const bigPayload = JSON.stringify({ pad: 'x'.repeat(34_000) });
    const bigRes = await PUT(
        new Request('http://localhost/api/user/theme', {
            method: 'PUT',
            body: bigPayload,
        }),
    );
    assert.equal(bigRes.status, 400);

    const invalidRes = await PUT(
        new Request('http://localhost/api/user/theme', {
            method: 'PUT',
            body: '{bad-json',
        }),
    );
    assert.equal(invalidRes.status, 400);
});
