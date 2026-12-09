/* eslint-disable @typescript-eslint/no-explicit-any */
import test from 'node:test';
import assert from 'node:assert';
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
            const status = init?.status ?? 200;
            return new Response(JSON.stringify(body), {
              status,
              headers: { 'content-type': 'application/json', ...(init?.headers || {}) }
            });
          }
        }
      \`)
    };
  }
  if (specifier === "@/auth") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const auth = (...args) => globalThis.__mockMarketLogsAuth(...args);")
    };
  }
  if (specifier.startsWith("@/")) {
    let relativePath = specifier.replace("@/", "./src/");
    if (!relativePath.endsWith(".ts") && !relativePath.endsWith(".js") && !relativePath.endsWith(".json")) {
      relativePath += ".ts";
    }
    return nextResolve(new URL(relativePath, "file://" + process.cwd() + "/").href, context);
  }
  return nextResolve(specifier, context);
}
`)
);

(globalThis as any).__mockMarketLogsAuth = async () => null;

const { GET, dynamic } = await import('./route.ts');
const {
    appendFullSyncRunLogLine,
    beginFullSyncRunLog,
    finishFullSyncRunLog,
    resetSyncStateForTests,
} = await import('@/lib/sync-state');

test('/api/market-data/logs GET route', async (t) => {
    const savedEnv = { ...process.env };

    t.beforeEach(() => {
        resetSyncStateForTests();
        (globalThis as any).__mockMarketLogsAuth = async () => null;
        delete process.env.MCP_API_KEY;
    });

    t.afterEach(() => {
        for (const k of Object.keys(process.env)) {
            if (!(k in savedEnv)) delete process.env[k];
        }
        Object.assign(process.env, savedEnv);
        resetSyncStateForTests();
    });

    await t.test('exports force-dynamic', () => {
        assert.strictEqual(dynamic, 'force-dynamic');
    });

    await t.test('enforces ADMIN session or MCP_API_KEY authorization (401/403)', async () => {
        const unauthRes = await GET(new Request('http://localhost/api/market-data/logs'));
        assert.strictEqual(unauthRes.status, 401);

        (globalThis as any).__mockMarketLogsAuth = async () => ({ user: { role: 'VIEWER' } });
        const viewerRes = await GET(new Request('http://localhost/api/market-data/logs'));
        assert.strictEqual(viewerRes.status, 403);

        (globalThis as any).__mockMarketLogsAuth = async () => ({ user: { role: 'EDITOR' } });
        const editorRes = await GET(new Request('http://localhost/api/market-data/logs'));
        assert.strictEqual(editorRes.status, 403);
    });

    await t.test('returns 404 with Cache-Control: no-store when no run log exists', async () => {
        (globalThis as any).__mockMarketLogsAuth = async () => ({ user: { role: 'ADMIN' } });
        const res = await GET(new Request('http://localhost/api/market-data/logs'));
        assert.strictEqual(res.status, 404);
        assert.strictEqual(res.headers.get('cache-control'), 'no-store');
        const body = await res.json();
        assert.match(body.error, /No market sync run log/i);
    });

    await t.test('returns formatted .txt log attachment for ADMIN session or valid MCP_API_KEY', async () => {
        const run = beginFullSyncRunLog(new Date('2026-12-09T17:00:00.000Z'));
        appendFullSyncRunLogLine(run, '[Cron] Starting Market Data Refresh...', new Date('2026-12-09T17:00:01.000Z'));
        appendFullSyncRunLogLine(run, 'Line\nwith\rnewlines', new Date('2026-12-09T17:00:02.000Z'));
        finishFullSyncRunLog(run, {
            status: 'completed',
            stats: { total: 10, success: 10, failed: 0, skipped: 0 },
            finishedAt: new Date('2026-12-09T17:01:05.000Z'),
        });

        (globalThis as any).__mockMarketLogsAuth = async () => ({ user: { role: 'ADMIN' } });
        const adminRes = await GET(new Request('http://localhost/api/market-data/logs'));
        assert.strictEqual(adminRes.status, 200);
        assert.strictEqual(adminRes.headers.get('content-type'), 'text/plain; charset=utf-8');
        assert.strictEqual(
            adminRes.headers.get('content-disposition'),
            'attachment; filename="ascend-market-sync-log-20261209-170105.txt"'
        );
        assert.strictEqual(adminRes.headers.get('cache-control'), 'no-store');
        assert.strictEqual(adminRes.headers.get('x-content-type-options'), 'nosniff');

        const text = await adminRes.text();
        assert.ok(text.includes('=== Ascend Market Data Sync Log ==='));
        assert.ok(text.includes('Summary: total=10, success=10, failed=0, skipped=0'));
        assert.ok(text.includes('[Cron] Starting Market Data Refresh...'));
        assert.ok(text.includes('Line with newlines'));

        // Also allow MCP_API_KEY access
        (globalThis as any).__mockMarketLogsAuth = async () => null;
        process.env.MCP_API_KEY = 'secret-mcp-key';
        const apiKeyRes = await GET(
            new Request('http://localhost/api/market-data/logs', {
                headers: { 'x-api-key': 'secret-mcp-key' },
            })
        );
        assert.strictEqual(apiKeyRes.status, 200);
    });
});
