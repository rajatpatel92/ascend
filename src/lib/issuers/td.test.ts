import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert';
import { resetHostCircuitBreakersForTests } from './http.ts';
import { resetTdCachesForTests, parseTdFundCardHtml, resolveTdTickerCandidates, tdAdapter } from './td.ts';

describe('TD Asset Management Canada direct-issuer adapter', () => {
    beforeEach(() => {
        resetHostCircuitBreakersForTests();
        resetTdCachesForTests();
    });

    test('canHandle filters out TD Bank common stock, QUU.TO, and non-CA symbols', () => {
        assert.deepStrictEqual(resolveTdTickerCandidates('TEC.TO'), ['TEC']);
        assert.deepStrictEqual(resolveTdTickerCandidates('TEC.U.TO'), ['TEC.U', 'TEC']);
        assert.strictEqual(resolveTdTickerCandidates('AAPL'), null);

        assert.strictEqual(
            tdAdapter.canHandle({
                symbol: 'TEC.TO',
                quoteType: 'ETF',
                fundName: 'TD Global Technology Leaders Index ETF',
            }),
            true
        );
        assert.strictEqual(
            tdAdapter.canHandle({
                symbol: 'TD.TO',
                quoteType: 'EQUITY',
                fundName: 'The Toronto-Dominion Bank',
            }),
            false
        );
        assert.strictEqual(
            tdAdapter.canHandle({
                symbol: 'QUU.TO',
                quoteType: 'ETF',
                fundName: 'Mackenzie US Large Cap Equity Index ETF',
            }),
            false
        );
        assert.strictEqual(
            tdAdapter.canHandle({
                symbol: 'TEQT.TO',
                quoteType: 'ETF',
            }),
            true
        );
    });

    test('parses SSR Fund Geography and Sector Mix HTML from TEC.TO fundcard', async () => {
        const tecHtml = `
            <html>
                <body>
                    <div class="td-section">
                        <h3>Sector Mix</h3>
                        <p>As of October 31, 2026</p>
                        <ul>
                            <li><span>Technology</span><span>76.80%</span></li>
                            <li><span>Consumer Services</span><span>8.60%</span></li>
                            <li><span>Consumer Goods</span><span>4.40%</span></li>
                            <li><span>Financial Services</span><span>4.10%</span></li>
                            <li><span>Industrial Goods</span><span>2.30%</span></li>
                            <li><span>Industrial Services</span><span>1.60%</span></li>
                            <li><span>Healthcare</span><span>0.80%</span></li>
                            <li><span>Telecommunications</span><span>0.80%</span></li>
                            <li><span>Real Estate</span><span>0.50%</span></li>
                            <li><span>Cash and Cash Equivalent</span><span>0.10%</span></li>
                        </ul>
                    </div>
                    <div class="td-section">
                        <h3>Fund Geography</h3>
                        <div>United States</div><div>89.50%</div>
                        <div>European Union</div><div>5.00%</div>
                        <div>Japan</div><div>3.80%</div>
                        <div>Canada</div><div>0.80%</div>
                        <div>Asia/Pacific Rim</div><div>0.30%</div>
                        <div>Other European</div><div>0.20%</div>
                        <div>Africa and Middle East</div><div>0.20%</div>
                        <div>Latin America</div><div>0.20%</div>
                        <div>Other Asian</div><div>0.10%</div>
                    </div>
                </body>
            </html>
        `;

        const mockFetch: typeof fetch = async (input) => {
            assert.strictEqual(
                String(input),
                'https://www.td.com/ca/en/asset-management/funds/solutions/etfs/fundcard?fundId=7113'
            );
            return new Response(tecHtml, { status: 200, headers: { 'content-type': 'text/html' } });
        };

        const res = await tdAdapter.fetchAllocations({
            symbol: 'TEC.TO',
            quoteType: 'ETF',
            fundName: 'TD Global Technology Leaders Index ETF',
            fetchFn: mockFetch,
        });

        assert.ok(res);
        assert.strictEqual(res.providerId, 'td');
        assert.strictEqual(res.productId, '7113');
        assert.strictEqual(res.asOfDate, 'October 31, 2026');

        const countryMap = Object.assign({}, ...res.countryAllocations);
        assert.ok(Math.abs(countryMap['United States'] - 89.5 / 100.1) < 1e-4);
        assert.strictEqual(countryMap['European Union'] > 0, true);
        assert.strictEqual(countryMap['Japan'] > 0, true);
        assert.strictEqual(countryMap['Canada'] > 0, true);

        const sectorMap = Object.assign({}, ...(res.sectorAllocations ?? []));
        // Industrial Goods (2.3) + Industrial Services (1.6) = Industrials (3.9%)
        assert.ok(Math.abs(sectorMap['Technology'] - 76.8 / 99.9) < 1e-4);
        assert.ok(Math.abs(sectorMap['Industrials'] - 3.9 / 99.9) < 1e-4);
        assert.ok(Math.abs(sectorMap['Consumer Cyclical'] - 8.6 / 99.9) < 1e-4);
        assert.ok(Math.abs(sectorMap['Consumer Defensive'] - 4.4 / 99.9) < 1e-4);
        assert.ok(Math.abs(sectorMap['Communication Services'] - 0.8 / 99.9) < 1e-4);
    });

    test('supports data-* attributes, omits sectors on bond funds, and discovers unmapped fundIds dynamically', async () => {
        const attrHtml = `
            <div
                data-fund-geography='[{"label":"Canada","value":"92.5"},{"label":"United States","value":"7.5"}]'
                data-sector-mix='[{"label":"Government","value":"75.0"},{"label":"Corporate","value":"25.0"}]'
            ></div>
        `;
        const parsedAttr = parseTdFundCardHtml(attrHtml);
        assert.deepStrictEqual(parsedAttr.countryAllocations, [
            { Canada: 0.925 },
            { 'United States': 0.075 },
        ]);
        assert.deepStrictEqual(parsedAttr.sectorAllocations, []);

        const mockFetch: typeof fetch = async (input) => {
            const url = String(input);
            if (url.includes('/bin/fund-filter-data')) {
                return new Response(
                    JSON.stringify({
                        etfs: [{ fundCode: 'TNEW', fundId: '7999' }],
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }
            if (url.includes('fundId=7999')) {
                return new Response(attrHtml, { status: 200 });
            }
            return new Response('Not Found', { status: 404 });
        };

        const dynamicRes = await tdAdapter.fetchAllocations({
            symbol: 'TNEW.TO',
            quoteType: 'ETF',
            fundName: 'TD New Canadian Bond ETF',
            fetchFn: mockFetch,
        });

        assert.ok(dynamicRes);
        assert.strictEqual(dynamicRes.productId, '7999');
        assert.strictEqual(dynamicRes.sectorAllocations, undefined);
    });

    test('parses Full List of Holdings while keeping dual-class shares separate and excluding currencies', () => {
        const htmlWithFullHoldings = `
            <html><body>
                <h3>Fund Geography</h3>
                <div>United States</div><div>100.00%</div>
                <h3>Top Ten Holdings</h3>
                <div>Apple Inc - Common</div><div>10.00%</div>
                <h3>Full List of Holdings (4)</h3>
                <div>Holding Name</div><div>Percentage of Holdings</div>
                <div>Apple Inc - Common</div><div>13.73%</div>
                <div>Alphabet Inc - Common Cl A</div><div>4.43%</div>
                <div>Alphabet Inc - Common Cl C</div><div>3.88%</div>
                <div>USD Currency</div><div>0.12%</div>
                <h3>Documents</h3>
                <div>Some legal disclaimer text</div>
            </body></html>
        `;

        const parsed = parseTdFundCardHtml(htmlWithFullHoldings);
        assert.strictEqual(parsed.topHoldings.length, 3);
        assert.deepStrictEqual(
            parsed.topHoldings.map((h) => ({ name: h.name, weight: h.weight, assetClass: h.assetClass })),
            [
                { name: 'Apple Inc', weight: 0.1373, assetClass: 'EQUITY' },
                { name: 'Alphabet Inc Cl A', weight: 0.0443, assetClass: 'EQUITY' },
                { name: 'Alphabet Inc Cl C', weight: 0.0388, assetClass: 'EQUITY' },
            ]
        );
    });

    test('fails soft on HTTP errors or missing Fund Geography table', async () => {
        const diag: string[] = [];
        const res = await tdAdapter.fetchAllocations({
            symbol: 'TEC.TO',
            quoteType: 'ETF',
            fundName: 'TD Global Technology Leaders Index ETF',
            fetchFn: async () => new Response('<html>Maintenance</html>', { status: 503 }),
            onDiagnostic: (m) => diag.push(m),
        });
        assert.strictEqual(res, null);
        assert.ok(diag.some((m) => m.includes('FundCard HTTP 503')));
    });

    test('rejects All Solutions redirects and ticker mismatches, and infers single-country geography when Fund Geography is omitted', async () => {
        const redirectHtml = '<html><head><title>All Solutions</title></head><body>Directory</body></html>';
        const redirectRes = await tdAdapter.fetchAllocations({
            symbol: 'TPU.TO',
            quoteType: 'ETF',
            fundName: 'TD U.S. Equity Index ETF',
            fetchFn: async () => new Response(redirectHtml, { status: 200 }),
        });
        assert.strictEqual(redirectRes, null);

        const wrongFundHtml = `
            <html>
                <head><title>TD Q Canadian Dividend ETF (TQCD) | TDAM</title></head>
                <body><h3>Fund Geography</h3><div>Canada</div><div>100.00%</div></body>
            </html>
        `;
        const mismatchRes = await tdAdapter.fetchAllocations({
            symbol: 'TPU.TO',
            quoteType: 'ETF',
            fundName: 'TD U.S. Equity Index ETF',
            fetchFn: async () => new Response(wrongFundHtml, { status: 200 }),
        });
        assert.strictEqual(mismatchRes, null);

        const singleCountryNoGeoHtml = `
            <html>
                <head><title>TD U.S. Equity Index ETF (TPU) | TDAM</title></head>
                <body>
                    <h3>Sector Mix</h3>
                    <div>Technology</div><div>32.00%</div>
                    <div>Financial Services</div><div>14.00%</div>
                    <h3>Top Ten Holdings</h3>
                    <div>Apple Inc</div><div>7.50%</div>
                </body>
            </html>
        `;
        const inferredRes = await tdAdapter.fetchAllocations({
            symbol: 'TPU.TO',
            quoteType: 'ETF',
            fundName: 'TD U.S. Equity Index ETF',
            fetchFn: async () => new Response(singleCountryNoGeoHtml, { status: 200 }),
        });
        assert.ok(inferredRes);
        assert.deepStrictEqual(inferredRes.countryAllocations, [{ 'United States': 1 }]);
        assert.ok(inferredRes.sectorAllocations && inferredRes.sectorAllocations.length === 2);
        assert.strictEqual(inferredRes.topHoldings?.length, 1);
    });

    test('drills down TD fund-of-funds (TEQT.TO) into underlying child TD ETF stocks', async () => {
        const teqtHtml = `
            <html>
                <head><title>TD All-Equity ETF Portfolio (TEQT) | TDAM</title></head>
                <body>
                    <h3>Fund Geography</h3>
                    <div>United States</div><div>60.00%</div>
                    <div>Canada</div><div>40.00%</div>
                    <h3>Top Ten Holdings</h3>
                    <div>TD U.S. Equity Index ETF (TPU)</div><div>60.00%</div>
                    <div>TD Canadian Equity Index ETF (TTP)</div><div>40.00%</div>
                </body>
            </html>
        `;
        const tpuHtml = `
            <html>
                <head><title>TD U.S. Equity Index ETF (TPU) | TDAM</title></head>
                <body>
                    <h3>Fund Geography</h3>
                    <div>United States</div><div>100.00%</div>
                    <h3>Top Ten Holdings</h3>
                    <div>Apple Inc</div><div>10.00%</div>
                    <div>Microsoft Corp</div><div>8.00%</div>
                </body>
            </html>
        `;
        const ttpHtml = `
            <html>
                <head><title>TD Canadian Equity Index ETF (TTP) | TDAM</title></head>
                <body>
                    <h3>Fund Geography</h3>
                    <div>Canada</div><div>100.00%</div>
                    <h3>Top Ten Holdings</h3>
                    <div>Royal Bank of Canada</div><div>7.50%</div>
                </body>
            </html>
        `;

        const mockFetch: typeof fetch = async (input) => {
            const url = String(input);
            if (url.includes('fundId=7418')) return new Response(teqtHtml, { status: 200 });
            if (url.includes('fundId=6902')) return new Response(tpuHtml, { status: 200 });
            if (url.includes('fundId=6901')) return new Response(ttpHtml, { status: 200 });
            return new Response('Not Found', { status: 404 });
        };

        const res = await tdAdapter.fetchAllocations({
            symbol: 'TEQT.TO',
            quoteType: 'ETF',
            fundName: 'TD All-Equity ETF Portfolio',
            fetchFn: mockFetch,
        });

        assert.ok(res);
        assert.ok(res.topHoldings && res.topHoldings.length === 3);
        const byName = new Map(res.topHoldings.map((h) => [h.name, h.weight]));
        assert.ok(Math.abs((byName.get('Apple Inc') ?? 0) - 0.06) < 1e-6);
        assert.ok(Math.abs((byName.get('Microsoft Corp') ?? 0) - 0.048) < 1e-6);
        assert.ok(Math.abs((byName.get('Royal Bank of Canada') ?? 0) - 0.03) < 1e-6);
    });

    test('handles TD FOF self-cycles, child HTTP errors with diagnostics, balanced bond-child filtering, and lowercase suffixes', async () => {
        const tgroHtml = `
            <html>
                <head><title>TD Growth ETF Portfolio (TGRO) | TDAM</title></head>
                <body>
                    <h3>Fund Geography</h3>
                    <div>United States</div><div>50.00%</div>
                    <div>Canada</div><div>50.00%</div>
                    <h3>Sector Mix</h3>
                    <div>Technology</div><div>25.00%</div>
                    <div>Financial Services</div><div>25.00%</div>
                    <h3>Top Ten Holdings</h3>
                    <div>TD Growth ETF Portfolio (TGRO)</div><div>5.00%</div>
                    <div>TD U.S. Equity Index ETF (tpu.to)</div><div>50.00%</div>
                    <div>TD Canadian Aggregate Bond Index ETF (TDB)</div><div>30.00%</div>
                    <div>TD Canadian Equity Index ETF (TTP)</div><div>15.00%</div>
                </body>
            </html>
        `;
        const tpuHtml = `
            <html>
                <head><title>TD U.S. Equity Index ETF (TPU) | TDAM</title></head>
                <body>
                    <h3>Top Ten Holdings</h3>
                    <div>NVIDIA Corp</div><div>10.00%</div>
                </body>
            </html>
        `;
        const tdbHtml = `
            <html>
                <head><title>TD Canadian Aggregate Bond Index ETF (TDB) | TDAM</title></head>
                <body>
                    <h3>Sector Mix</h3>
                    <div>Government</div><div>80.00%</div>
                    <div>Corporate</div><div>20.00%</div>
                    <h3>Top Ten Holdings</h3>
                    <div>Canada Govt 3.5%</div><div>10.00%</div>
                </body>
            </html>
        `;

        const diags: string[] = [];
        const mockFetch: typeof fetch = async (input) => {
            const url = String(input);
            if (url.includes('fundId=7151')) return new Response(tgroHtml, { status: 200 });
            if (url.includes('fundId=6902')) return new Response(tpuHtml, { status: 200 });
            if (url.includes('fundId=6900')) return new Response(tdbHtml, { status: 200 });
            if (url.includes('fundId=6901')) return new Response('Server Error', { status: 500 });
            return new Response('Not Found', { status: 404 });
        };

        const res = await tdAdapter.fetchAllocations({
            symbol: 'TGRO.TO',
            quoteType: 'ETF',
            fundName: 'TD Growth ETF Portfolio',
            fetchFn: mockFetch,
            onDiagnostic: (m) => diags.push(m),
        });

        assert.ok(res);
        assert.ok(diags.some((d) => d.includes('FundCard HTTP 500 for TTP')));
        const names = (res.topHoldings ?? []).map((h) => h.name);
        assert.ok(names.includes('NVIDIA Corp'), 'Case-insensitive (tpu.to) child should expand');
        assert.ok(
            names.includes('TD Canadian Equity Index ETF (TTP)'),
            'Failed child TTP should remain unexpanded wrapper row'
        );
        assert.ok(
            !names.includes('Canada Govt 3.5%'),
            'Balanced equity FOF should not mix child bond holdings into equity topHoldings'
        );
    });
});
