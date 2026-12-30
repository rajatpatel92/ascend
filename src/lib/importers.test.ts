import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptSecret, decryptSecret } from './crypto-secrets.ts';
import { computeActivityImportHash, assignImportHashes } from './importers/fingerprint.ts';
import { parseWealthsimpleCsv } from './importers/wealthsimple.ts';
import { parseQuestradeCsv } from './importers/questrade.ts';
import { parseCanadianBankCsv } from './importers/canadian-banks.ts';
import { parseIbkrCsv, parseIbkrFlexXml } from './importers/ibkr-flex.ts';
import { parseUsBrokerCsv } from './importers/us-brokers.ts';
import { parseZerodhaCsv } from './importers/zerodha.ts';
import { parseIndiaCasCsv } from './importers/india-cas.ts';
import { parseGhostfolioJson, parsePortfolioPerformanceCsv } from './importers/migrations.ts';
import { parseCustomMappedCsv } from './importers/custom-mapper.ts';
import { detectAndParseImport } from './importers/detector.ts';
import { neutralizeCsvFormula } from './importers/utils.ts';
import { validateIbkrFlexRetrievalUrl, syncIbkrFlexConfig } from './ibkr-flex-sync.ts';

test('AES-256-GCM crypto-secrets round-trip, tamper detection, and missing secret guard', () => {
    const secret = 'test-nextauth-secret-at-least-32-chars-long!';
    const enc = encryptSecret('9876543210ABCDEF', secret);
    assert.equal(enc.lastFour, 'CDEF');
    assert.notEqual(enc.encrypted, '9876543210ABCDEF');
    assert.equal(decryptSecret(enc, secret), '9876543210ABCDEF');

    // Tampered auth tag must throw
    const badTag = Buffer.from(enc.authTag, 'base64');
    badTag[0] ^= 0xff;
    assert.throws(() => decryptSecret({ ...enc, authTag: badTag.toString('base64') }, secret));

    // Wrong key must throw
    assert.throws(() => decryptSecret(enc, 'completely-different-secret-32-chars!!'));

    // Too-short secret must fail closed
    assert.throws(() => encryptSecret('token', 'short'));
});

test('SHA-256 fingerprint disambiguates identical intraday partial fills while staying deterministic across re-imports', () => {
    const base = {
        rowNumber: 1,
        date: '2026-04-15',
        type: 'BUY',
        symbol: 'XEQT.TO',
        quantity: 10,
        price: 32.5,
        fee: 0,
        currency: 'CAD',
    };
    const batch1 = assignImportHashes([base, { ...base, rowNumber: 2 }], { targetAccountId: 'acc-1' });
    const batch2 = assignImportHashes([base, { ...base, rowNumber: 2 }], { targetAccountId: 'acc-1' });

    assert.notEqual(batch1[0].importHash, batch1[1].importHash, 'Two partial fills on same day must get distinct hashes');
    assert.equal(batch1[0].importHash, batch2[0].importHash, 'Re-importing identical statement must match hash 0');
    assert.equal(batch1[1].importHash, batch2[1].importHash, 'Re-importing identical statement must match hash 1');

    const withRef = computeActivityImportHash({ ...base, accountId: 'acc-1', externalRef: 'TX-99' });
    const withRefRepeat = computeActivityImportHash({ ...base, accountId: 'acc-1', externalRef: 'TX-99', intraDayOccurrenceIndex: 5 });
    assert.equal(withRef, withRefRepeat, 'externalRef overrides intraDayOccurrenceIndex');
});

test('neutralizeCsvFormula escapes CWE-1236 formula prefixes', () => {
    assert.equal(neutralizeCsvFormula('=SUM(A1:A2)'), "'=SUM(A1:A2)");
    assert.equal(neutralizeCsvFormula('+1+1'), "'+1+1");
    assert.equal(neutralizeCsvFormula('-100'), "'-100");
    assert.equal(neutralizeCsvFormula('@cmd'), "'@cmd");
    assert.equal(neutralizeCsvFormula('XEQT.TO'), 'XEQT.TO');
});

test('Wealthsimple, Questrade, and Canadian Big-4 bank CSV parsers handle trades, ROC, DRIP, and cash flows', () => {
    const wsCsv = `date,transaction,description,amount,balance,currency
2026-01-10,CONT,Electronic funds transfer deposit,5000,5000,CAD
2026-01-11,BUY,XEQT.TO - Bought 100 shares at $32.10,-3210,1790,CAD
2026-02-01,DIV,XEQT.TO - Return of capital distribution,25.50,1815.50,CAD`;
    const ws = parseWealthsimpleCsv(wsCsv);
    assert.equal(ws.drafts.length, 3);
    assert.equal(ws.drafts[0].type, 'DEPOSIT');
    assert.equal(ws.drafts[0].isCashEntry, true);
    assert.equal(ws.drafts[1].symbol, 'XEQT.TO');
    assert.equal(ws.drafts[1].quantity, 100);
    assert.equal(ws.drafts[2].type, 'RETURN_OF_CAPITAL');

    const qtCsv = `Transaction Date,Settlement Date,Action,Symbol,Description,Quantity,Price,Gross Amount,Commission,Net Amount,Currency,Account #,Account Type
2026-03-01,2026-03-02,Buy,VFV.TO,Vanguard S&P 500,10,130.00,-1300.00,-0.04,-1300.04,CAD,12345,TFSA
2026-03-10,2026-03-10,CON,,Contribution,0,0,1000,0,1000,CAD,12345,TFSA`;
    const qt = parseQuestradeCsv(qtCsv);
    assert.equal(qt.drafts.length, 2);
    assert.equal(qt.drafts[0].symbol, 'VFV.TO');
    assert.equal(qt.drafts[0].fee, 0.04);
    assert.equal(qt.drafts[1].type, 'DEPOSIT');

    const tdCsv = `Account #,123-456
Trade Date,Action,Symbol,Description,Quantity,Price,Commission,Net Amount,Currency,Market
2026-04-01,ROC,ZEB,BMO Equal Weight Banks,0,0,0,42.00,CAD,TSX`;
    const td = parseCanadianBankCsv(tdCsv, 'TD_CSV');
    assert.equal(td.drafts.length, 1);
    assert.equal(td.drafts[0].type, 'RETURN_OF_CAPITAL');
    assert.equal(td.drafts[0].symbol, 'ZEB.TO');
});

test('IBKR Flex XML parses Trade/CashTransaction/CorporateAction and strictly rejects XXE DOCTYPE/ENTITY', () => {
    const xxePayload = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><FlexQueryResponse>&xxe;</FlexQueryResponse>`;
    assert.throws(() => parseIbkrFlexXml(xxePayload), /DOCTYPE|ENTITY/i);

    const validXml = `<FlexQueryResponse>
      <FlexStatements>
        <FlexStatement>
          <Trades>
            <Trade tradeID="1001" assetCategory="STK" symbol="VOO" listingExchange="ARCA" tradeDate="20260410" buySell="BUY" quantity="5" tradePrice="510.25" ibCommission="-1.00" currency="USD" fxRateToBase="1.38" />
          </Trades>
          <CashTransactions>
            <CashTransaction transactionID="2001" type="Withholding Tax" symbol="VOO" dateTime="20260415;090000" amount="-4.50" currency="USD" />
            <CashTransaction transactionID="2002" type="Dividends" symbol="VOO" dateTime="20260415" amount="30.00" currency="USD" />
          </CashTransactions>
          <CorporateActions>
            <CorporateAction actionID="3001" type="FS" symbol="NVDA" dateTime="20260610" description="NVDA SPLIT 10 FOR 1" currency="USD" />
          </CorporateActions>
        </FlexStatement>
      </FlexStatements>
    </FlexQueryResponse>`;
    const parsed = parseIbkrFlexXml(validXml);
    assert.equal(parsed.drafts.length, 4);
    assert.equal(parsed.drafts[0].externalRef, '1001');
    assert.equal(parsed.drafts[0].fxRateToAccount, 1.38);
    assert.equal(parsed.drafts[1].type, 'TAX_WITHHELD');
    assert.equal(parsed.drafts[2].type, 'DIVIDEND');
    assert.equal(parsed.drafts[3].type, 'STOCK_SPLIT');
    assert.equal(parsed.drafts[3].quantity, 10);

    const ibkrCsv = `Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,Comm/Fee
Trades,Data,Order,Stocks,USD,MSFT,"2026-04-01, 10:00:00",10,420.50,-1.05`;
    const parsedCsv = parseIbkrCsv(ibkrCsv);
    assert.equal(parsedCsv.drafts.length, 1);
    assert.equal(parsedCsv.drafts[0].symbol, 'MSFT');
});

test('US brokers, Zerodha, India CAMS CAS (.AMFI ISIN), Ghostfolio, Portfolio Performance, and Custom Mapper work cleanly', () => {
    const schwab = parseUsBrokerCsv(
        `Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount\n04/12/2026,Reinvest Shares,SCHD,Schwab US Div ETF,2,$28.50,$0.00,($57.00)`,
        'SCHWAB_CSV'
    );
    assert.equal(schwab.drafts.length, 1);
    assert.equal(schwab.drafts[0].type, 'DRIP');
    assert.equal(schwab.drafts[0].price, 28.5);

    const zerodha = parseZerodhaCsv(
        `trade_date,symbol,exchange,trade_type,quantity,price,trade_id\n2026-04-15,RELIANCE,NSE,buy,5,2950.50,Z-888`
    );
    assert.equal(zerodha.drafts[0].symbol, 'RELIANCE.NS');
    assert.equal(zerodha.drafts[0].externalRef, 'Z-888');

    const amfiByIsin = new Map([
        ['INF846K01EW2', { symbol: '120503.AMFI', displayName: 'Axis ELSS Direct Growth' }],
    ]);
    const cas = parseIndiaCasCsv(
        `Date,ISIN,Scheme,Transaction Type,Units,NAV,Amount,Stamp Duty,Folio\n15/04/2026,INF846K01EW2,Axis ELSS,SIP Purchase,10,98.50,985.00,0.05,12345`,
        amfiByIsin
    );
    assert.equal(cas.drafts[0].symbol, '120503.AMFI');
    assert.equal(cas.drafts[0].fee, 0.05);

    const ghost = parseGhostfolioJson(JSON.stringify({
        activities: [{ date: '2026-01-05', symbol: 'VTI', type: 'BUY', quantity: 3, unitPrice: 280, fee: 0, currency: 'USD' }],
    }));
    assert.equal(ghost.drafts[0].symbol, 'VTI');

    const pp = parsePortfolioPerformanceCsv(
        `Date;Type;Value;Transaction Currency;Fees;Taxes;Shares;Ticker Symbol;Security Name\n2026-02-01;Buy;1.234,56;EUR;4,56;0,00;10;VWCE.DE;Vanguard FTSE All-World`
    );
    assert.equal(pp.drafts[0].symbol, 'VWCE.DE');
    assert.equal(pp.drafts[0].currency, 'EUR');
    assert.equal(pp.drafts[0].fee, 4.56);

    const custom = parseCustomMappedCsv(`Dt,Act,Sym,Qty,Tot\n2026-05-01,BUY,AAPL,4,800`, {
        dateCol: 'Dt',
        typeCol: 'Act',
        symbolCol: 'Sym',
        qtyCol: 'Qty',
        totalAmountCol: 'Tot',
        defaultCurrency: 'USD',
    });
    assert.equal(custom.drafts[0].price, 200);

    const unknown = detectAndParseImport({ content: 'ColA,ColB,ColC\n1,2,3', fileName: 'mystery.csv' });
    assert.equal(unknown.format, 'UNKNOWN_CSV');
    assert.deepEqual(unknown.headers, ['ColA', 'ColB', 'ColC']);
});

test('IBKR Flex sync SSRF host allowlist and hard DEMO_MODE refusal', async () => {
    assert.equal(
        validateIbkrFlexRetrievalUrl('https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement'),
        'https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement'
    );
    assert.throws(() => validateIbkrFlexRetrievalUrl('http://gdcdyn.interactivebrokers.com/test'), /HTTPS/);
    assert.throws(() => validateIbkrFlexRetrievalUrl('https://evil.example.com/steal'), /untrusted/);
    assert.throws(() => validateIbkrFlexRetrievalUrl('https://169.254.169.254/latest/meta-data'), /untrusted/);
    assert.throws(() => validateIbkrFlexRetrievalUrl('https://gdcdyn.interactivebrokers.com:8443/test'), /443/);

    const origDemo = process.env.DEMO_MODE;
    process.env.DEMO_MODE = 'true';
    try {
        let calledFetch = false;
        await assert.rejects(
            () =>
                syncIbkrFlexConfig('cfg-1', {
                    prisma: {},
                    fetchFn: (async () => {
                        calledFetch = true;
                        throw new Error('must not call fetch');
                    }) as typeof fetch,
                }),
            /DEMO_MODE/
        );
        assert.equal(calledFetch, false);
    } finally {
        if (origDemo === undefined) delete process.env.DEMO_MODE;
        else process.env.DEMO_MODE = origDemo;
    }
});
