import { describe, test } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { createIssuerRequester, fetchViaNodeHttp, resetHostCircuitBreakersForTests } from './http.ts';

async function withLocalServer(
    handler: http.RequestListener,
    fn: (baseUrl: string) => Promise<void>
): Promise<void> {
    const server = http.createServer(handler);
    await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    try {
        await fn(`http://127.0.0.1:${port}`);
    } finally {
        await new Promise<void>((resolve, reject) => {
            server.close((err) => (err ? reject(err) : resolve()));
        });
    }
}

describe('fetchViaNodeHttp', () => {
    test('sets Content-Length: 0 on empty POST requests and strips it plus Authorization on cross-origin 302 POST->GET redirects', async () => {
        const requests: Array<{
            target: string;
            url: string;
            method?: string;
            headers: http.IncomingHttpHeaders;
        }> = [];

        await withLocalServer(
            (req, res) => {
                requests.push({ target: 'second', url: req.url || '', method: req.method, headers: req.headers });
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ ok: true }));
            },
            async (secondBaseUrl) => {
                await withLocalServer(
                    (req, res) => {
                        requests.push({ target: 'first', url: req.url || '', method: req.method, headers: req.headers });
                        if (req.url === '/token') {
                            res.writeHead(200, { 'content-type': 'application/json' });
                            res.end(JSON.stringify({ access_token: 'tok' }));
                            return;
                        }
                        if (req.url === '/redirect-302') {
                            res.writeHead(302, {
                                location: `${secondBaseUrl}/final`,
                                'set-cookie': 'session=secret; Path=/',
                            });
                            res.end();
                            return;
                        }
                        res.writeHead(404);
                        res.end();
                    },
                    async (firstBaseUrl) => {
                        const tokenRes = await fetchViaNodeHttp(`${firstBaseUrl}/token`, {
                            method: 'POST',
                            timeoutMs: 3_000,
                        });
                        assert.strictEqual(tokenRes.status, 200);
                        assert.strictEqual(requests[0].method, 'POST');
                        assert.strictEqual(requests[0].headers['content-length'], '0');

                        const redirRes = await fetchViaNodeHttp(`${firstBaseUrl}/redirect-302`, {
                            method: 'POST',
                            body: 'hello=1',
                            headers: {
                                Authorization: 'Bearer secret-token',
                                Cookie: 'session=secret',
                                'Content-Type': 'application/x-www-form-urlencoded',
                            },
                            timeoutMs: 3_000,
                        });
                        assert.strictEqual(redirRes.status, 200);
                        const hop2 = requests.find((r) => r.target === 'second');
                        assert.ok(hop2);
                        assert.strictEqual(hop2.method, 'GET');
                        assert.strictEqual(hop2.headers['content-length'], undefined);
                        assert.strictEqual(hop2.headers['content-type'], undefined);
                        assert.strictEqual(hop2.headers.authorization, undefined);
                        assert.strictEqual(hop2.headers.cookie, undefined);
                    }
                );
            }
        );
    });

    test('enforces maxResponseBytes on both raw streams and gzip-compressed payloads', async () => {
        const compressibleBomb = gzipSync(Buffer.alloc(64 * 1024, 'A'));

        await withLocalServer(
            (req, res) => {
                if (req.url === '/large-raw') {
                    res.writeHead(200, { 'content-type': 'text/plain' });
                    res.end(Buffer.alloc(4096, 'X'));
                    return;
                }
                if (req.url === '/gzip-bomb') {
                    res.writeHead(200, {
                        'content-type': 'text/plain',
                        'content-encoding': 'gzip',
                    });
                    res.end(compressibleBomb);
                    return;
                }
                res.writeHead(404);
                res.end();
            },
            async (baseUrl) => {
                await assert.rejects(
                    () =>
                        fetchViaNodeHttp(`${baseUrl}/large-raw`, {
                            maxResponseBytes: 1024,
                            timeoutMs: 3_000,
                        }),
                    /exceeded maximum limit/i
                );

                await assert.rejects(
                    () =>
                        fetchViaNodeHttp(`${baseUrl}/gzip-bomb`, {
                            maxResponseBytes: 2048,
                            timeoutMs: 3_000,
                        })
                );
            }
        );
    });

    test('blocks disallowed redirect targets in both fetchViaNodeHttp and createIssuerRequester', async () => {
        resetHostCircuitBreakersForTests();
        const blockedCalls: string[] = [];

        await withLocalServer(
            (req, res) => {
                if (req.url === '/redirect-ssrf') {
                    res.writeHead(302, {
                        location: 'http://169.254.169.254/latest/meta-data/',
                    });
                    res.end();
                    return;
                }
                res.writeHead(200);
                res.end('ok');
            },
            async (baseUrl) => {
                await assert.rejects(
                    () =>
                        fetchViaNodeHttp(`${baseUrl}/redirect-ssrf`, {
                            timeoutMs: 3_000,
                            validateRedirectUrl: (target) => target.startsWith(baseUrl),
                        }),
                    /disallowed redirect target/i
                );

                const requester = createIssuerRequester('test', {
                    symbol: 'TEST',
                    fetchFn: async (input) => {
                        const url = String(input);
                        if (url === 'https://www.utimf.com/start') {
                            return new Response(null, {
                                status: 302,
                                headers: { location: 'http://169.254.169.254/latest/meta-data/' },
                            });
                        }
                        blockedCalls.push(url);
                        return new Response('should never be fetched', { status: 200 });
                    },
                });
                assert.ok(requester);

                await assert.rejects(
                    () =>
                        requester('https://www.utimf.com/start', {
                            validateRedirectUrl: (target) => target.startsWith('https://www.utimf.com/'),
                        }),
                    /disallowed redirect target/i
                );
                assert.deepStrictEqual(blockedCalls, []);
            }
        );
    });
});
