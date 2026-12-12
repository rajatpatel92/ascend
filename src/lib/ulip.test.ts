import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    ABSLI_GROUP_FUNDS_URL,
    ABSLI_INDIVIDUAL_FUNDS_URL,
    LIC_LIST_OF_FUND_NAVS_URL,
    buildUlipYahooSearchAliases,
    extractUlipSfinCode,
    findUlipBySfinOrSymbol,
    findUlipByYahooSymbol,
    formatUlipSymbol,
    hasUlipQueryHint,
    inferDefaultIndianFundCountry,
    isKnownUlipYahooSymbol,
    isUlipSymbol,
    isUnambiguousUlipQuery,
    resetUlipCacheForTests,
    resolveUlipFundInfo,
    searchUlipFunds,
} from './ulip.ts';

describe('ulip', () => {
    beforeEach(() => {
        resetUlipCacheForTests();
    });

    afterEach(() => {
        resetUlipCacheForTests();
    });

    test('validates, extracts, and normalizes URL-safe SFIN symbols cleanly', () => {
        assert.equal(isUlipSymbol('ULIF029071011BSLIVALUEM109.ULIP'), true);
        assert.equal(isUlipSymbol(' ulif029071011bslivaluem109.ulip '), true);
        assert.equal(isUlipSymbol('ULGF001120601BSLGGROWTH109.ULIP'), true);
        assert.equal(isUlipSymbol('ULIF02907/10/11BSLIVALUEM109'), false);
        assert.equal(isUlipSymbol('120716.AMFI'), false);
        assert.equal(isUlipSymbol('0P0000WDT0.BO'), false);
        assert.equal(isUlipSymbol('AAPL'), false);
        assert.equal(isUlipSymbol(null), false);

        assert.equal(extractUlipSfinCode('ULIF02907/10/11BSLIVALUEM109'), 'ULIF029071011BSLIVALUEM109');
        assert.equal(extractUlipSfinCode(' ulif029071011bslivaluem109.ulip '), 'ULIF029071011BSLIVALUEM109');
        assert.equal(extractUlipSfinCode('ULIF001040305LICFUT+BND512'), 'ULIF001040305LICFUTBND512');
        assert.equal(extractUlipSfinCode('ULIF001100105EQUITY-FND111'), 'ULIF001100105EQUITY-FND111');
        assert.equal(extractUlipSfinCode('ULIF03910/11/23ABSLSMALCP109   '), 'ULIF039101123ABSLSMALCP109');
        assert.equal(extractUlipSfinCode('120716.AMFI'), null);
        assert.equal(extractUlipSfinCode('MSFT'), null);

        const formatted = formatUlipSymbol('ULIF02907/10/11BSLIVALUEM109');
        assert.equal(formatted, 'ULIF029071011BSLIVALUEM109.ULIP');
        assert.equal(formatted.includes('/'), false);
    });

    test('resolves all three target ABSLI ULIPs via name, raw SFIN, canonical symbol, and Yahoo ticker', () => {
        const valueMomentum = searchUlipFunds('Aditya Birla Sun Life Individual Value Momentum');
        assert.equal(valueMomentum[0]?.symbol, 'ULIF029071011BSLIVALUEM109.ULIP');
        assert.equal(valueMomentum[0]?.yahooSymbol, '0P0000WDT0.BO');
        assert.equal(valueMomentum[0]?.exchange, 'ULIP');

        const multiplier = searchUlipFunds('Individual Multiplier Fund');
        assert.equal(multiplier[0]?.symbol, 'ULIF012171007BSLINMULTI109.ULIP');
        assert.equal(multiplier[0]?.yahooSymbol, '0P0000NNDL.BO');

        const pureEquity = searchUlipFunds('Individual Pure Equity');
        assert.equal(pureEquity[0]?.symbol, 'ULIF027071011BSLIPUREEQ109.ULIP');
        assert.equal(pureEquity[0]?.yahooSymbol, '0P0000WDSZ.BO');

        // Raw SFIN & reverse Yahoo lookups
        assert.equal(
            searchUlipFunds('ULIF02907/10/11BSLIVALUEM109')[0]?.symbol,
            'ULIF029071011BSLIVALUEM109.ULIP'
        );
        assert.equal(
            searchUlipFunds('0P0000NNDL.BO')[0]?.symbol,
            'ULIF012171007BSLINMULTI109.ULIP'
        );

        assert.equal(isKnownUlipYahooSymbol('0P0000WDT0.BO'), true);
        assert.equal(isKnownUlipYahooSymbol('0P00005WL6.BO'), false);
        assert.equal(findUlipByYahooSymbol('0p0000wdsz.bo')?.symbol, 'ULIF027071011BSLIPUREEQ109.ULIP');
        assert.equal(findUlipBySfinOrSymbol('ULIF01217/10/07BSLINMULTI109')?.yahooSymbol, '0P0000NNDL.BO');
    });

    test('builds Yahoo insurer search aliases only when relevant and infers domestic country safely', () => {
        assert.deepStrictEqual(
            buildUlipYahooSearchAliases('Aditya Birla Sun Life Individual Value Momentum'),
            ['Aditya BSL-Indiv Value Momentum']
        );
        assert.deepStrictEqual(
            buildUlipYahooSearchAliases('ICICI Prudential Life Maximiser V'),
            ['ICICI Pru Life-Maximiser V']
        );
        assert.deepStrictEqual(buildUlipYahooSearchAliases('UTI Nifty 50'), []);
        assert.deepStrictEqual(buildUlipYahooSearchAliases('AAPL'), []);

        assert.equal(isUnambiguousUlipQuery('ULIF02907/10/11BSLIVALUEM109'), true);
        assert.equal(isUnambiguousUlipQuery('Value Momentum'), false);
        assert.equal(hasUlipQueryHint('Aditya Birla Sun Life Individual Value Momentum'), true);
        assert.equal(hasUlipQueryHint('UTI Nifty 50'), false);

        assert.equal(inferDefaultIndianFundCountry('Aditya Birla Sun Life Individual Value Momentum Fund'), 'India');
        assert.equal(inferDefaultIndianFundCountry('Global Equity ULIP Fund'), undefined);
    });

    test('resolveUlipFundInfo fast-paths static Yahoo crosswalk and falls back to ABSLI JSON or Life Insurance Council for unmapped SFINs', async () => {
        let fetchCount = 0;
        const neverCalledFetch = (async () => {
            fetchCount++;
            return new Response('', { status: 500 });
        }) as typeof fetch;

        const fast = await resolveUlipFundInfo('ULIF029071011BSLIVALUEM109.ULIP', {
            fetchFn: neverCalledFetch,
        });
        assert.equal(fetchCount, 0);
        assert.equal(fast?.yahooSymbol, '0P0000WDT0.BO');

        // Unmapped newer ABSLI fund resolves live NAV + optional Yahoo match via mocked ABSLI JSON
        const mockAbsliFetch = (async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url === ABSLI_INDIVIDUAL_FUNDS_URL) {
                return new Response(
                    JSON.stringify({
                        status: 10,
                        FundNames: [
                            {
                                SFIN: 'ULIF04312/02/26ABSLFLXCAP109',
                                FundName: 'ABSLI Flexicap Fund',
                                CurrentValue: 11.3885,
                                PrevValue: '11.3100',
                                StartDate: '11122026',
                            },
                        ],
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }
            if (url === ABSLI_GROUP_FUNDS_URL) {
                return new Response(JSON.stringify({ status: 10, FundNames: [] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            }
            return new Response('Not Found', { status: 404 });
        }) as typeof fetch;

        const flexicap = await resolveUlipFundInfo('ULIF043120226ABSLFLXCAP109.ULIP', {
            fetchFn: mockAbsliFetch,
        });
        assert.ok(flexicap);
        assert.equal(flexicap.symbol, 'ULIF043120226ABSLFLXCAP109.ULIP');
        assert.equal(flexicap.name, 'Aditya Birla Sun Life Individual Flexicap Fund');
        assert.equal(flexicap.nav, 11.3885);
        assert.equal(flexicap.prevNav, 11.31);
        assert.equal(flexicap.navDate, '2026-12-11');

        // Non-ABSLI insurer SFIN (HDFC 101) resolves via mocked Life Insurance Council postbacks
        let licStep = 0;
        const mockLicFetch = (async (input: RequestInfo | URL) => {
            assert.equal(String(input), LIC_LIST_OF_FUND_NAVS_URL);
            licStep++;
            if (licStep === 1) {
                return new Response(
                    '<input name="__VIEWSTATE" value="vs0" /><input name="__EVENTVALIDATION" value="ev0" />',
                    { status: 200, headers: { 'set-cookie': 'ASP.NET_SessionId=abc123; path=/' } }
                );
            }
            if (licStep === 2) {
                return new Response(
                    '<input name="__VIEWSTATE" value="vs1" /><a href="javascript:__doPostBack(\'ctl00$MainContent$CALnavdate\',\'9841\')" style="color:#009D8B" title="11 December">11</a>',
                    { status: 200 }
                );
            }
            if (licStep === 3) {
                return new Response(
                    '<input name="__VIEWSTATE" value="vs2" /><input id="MainContent_txtdateselect" value="11-Dec-26" />',
                    { status: 200 }
                );
            }
            return new Response(
                '<table><tr><th>Sr.no.</th><th>SFIN</th><th>Name</th><th>Date</th><th>NAV</th></tr>' +
                    '<tr><td>1</td><td>ULIF09417/11/26T500MValFd101</td><td>Top 500 Momentum Value 50 Fund</td><td>11-12-2026</td><td>9.8907</td></tr></table>',
                { status: 200 }
            );
        }) as typeof fetch;

        const hdfc = await resolveUlipFundInfo('ULIF09417/11/26T500MValFd101', {
            fetchFn: mockLicFetch,
            yahooSearchFn: async () => [
                {
                    symbol: '0P00036XYZ.BO',
                    name: 'HDFC Life Top 500 Momentum Value 50',
                    quoteType: 'MUTUALFUND',
                },
            ],
        });
        assert.ok(hdfc);
        assert.equal(hdfc.symbol, 'ULIF094171126T500MVALFD101.ULIP');
        assert.equal(hdfc.nav, 9.8907);
        assert.equal(hdfc.yahooSymbol, '0P00036XYZ.BO');
    });
});
