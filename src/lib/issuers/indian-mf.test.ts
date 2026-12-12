import assert from 'node:assert';
import test from 'node:test';
import {
    buildIndianMfAllocationResult,
    cleanIndianHoldingName,
    extractIndianSchemeAliases,
    inferCountryFromIsin,
    isIgnoredSummaryOrCashRow,
    mapAmfiIndustryToSector,
    matchIndianScheme,
    normalizeIndianSchemeName,
    parseNumericCell,
    type RawIndianMfHolding,
} from './indian-mf.ts';

test('parseNumericCell handles numbers, currencies, percentages, parentheses, and empty/placeholder strings', () => {
    assert.strictEqual(parseNumericCell(11.09), 11.09);
    assert.strictEqual(parseNumericCell(0), 0);
    assert.strictEqual(Object.is(parseNumericCell(-0), 0), true);
    assert.strictEqual(parseNumericCell(NaN), null);
    assert.strictEqual(parseNumericCell(Infinity), null);
    assert.strictEqual(parseNumericCell(null), null);
    assert.strictEqual(parseNumericCell(undefined), null);

    assert.strictEqual(parseNumericCell('1,23,456.78'), 123456.78);
    assert.strictEqual(parseNumericCell('11.09%'), 11.09);
    assert.strictEqual(parseNumericCell('₹42,359.13'), 42359.13);
    assert.strictEqual(parseNumericCell('$0.00%'), 0);
    assert.strictEqual(parseNumericCell('(1.23)'), -1.23);
    assert.strictEqual(parseNumericCell('($1,234.50%)'), -1234.5);
    assert.strictEqual(parseNumericCell('(1.23)%'), -1.23);
    assert.strictEqual(Object.is(parseNumericCell('(0.00%)'), 0), true);
    assert.strictEqual(parseNumericCell('0.05%*'), 0.05);
    assert.strictEqual(parseNumericCell('12.34#*'), 12.34);
    assert.strictEqual(parseNumericCell('(1.25%^)'), -1.25);

    for (const emptyOrPlaceholder of ['', '   ', 'N/A', '-', '--', 'NIL', '$', '%', '*', '#', '^', '(N/A)', 'abc']) {
        assert.strictEqual(parseNumericCell(emptyOrPlaceholder), null, `Expected null for ${JSON.stringify(emptyOrPlaceholder)}`);
    }
});

test('mapAmfiIndustryToSector maps all AMFI/SEBI industries and rejects bond ratings and unmapped strings', () => {
    const expectedMappings: Array<[string, string]> = [
        ['Banks', 'Financial Services'],
        ['Finance', 'Financial Services'],
        ['Insurance', 'Financial Services'],
        ['Capital Markets', 'Financial Services'],
        ['Financial Technology (Fintech)', 'Financial Services'],
        ['Fintech', 'Financial Services'],
        ['Diversified Financial Services', 'Financial Services'],

        ['IT - Software', 'Technology'],
        ['IT - Services', 'Technology'],
        ['IT - Hardware', 'Technology'],
        ['Computers - Software', 'Technology'],
        ['Software', 'Technology'],
        ['Information Technology', 'Technology'],

        ['Petroleum Products', 'Energy'],
        ['Oil', 'Energy'],
        ['Gas', 'Energy'],
        ['Consumable Fuels', 'Energy'],
        ['Oil & Gas', 'Energy'],
        ['Oil, Gas & Consumable Fuels', 'Energy'],

        ['Pharmaceuticals & Biotechnology', 'Healthcare'],
        ['Healthcare Services', 'Healthcare'],
        ['Healthcare Equipment & Supplies', 'Healthcare'],
        ['Hospitals', 'Healthcare'],

        ['Automobiles', 'Consumer Cyclical'],
        ['Auto Components', 'Consumer Cyclical'],
        ['Retailing', 'Consumer Cyclical'],
        ['Consumer Durables', 'Consumer Cyclical'],
        ['Leisure Services', 'Consumer Cyclical'],
        ['Textiles & Apparels', 'Consumer Cyclical'],
        ['Textiles', 'Consumer Cyclical'],
        ['Hotels', 'Consumer Cyclical'],
        ['Printing & Publication', 'Consumer Cyclical'],
        ['Consumer Discretionary', 'Consumer Cyclical'],

        ['Diversified FMCG', 'Consumer Defensive'],
        ['Food Products', 'Consumer Defensive'],
        ['Beverages', 'Consumer Defensive'],
        ['Agricultural Food & other Products', 'Consumer Defensive'],
        ['Personal Products', 'Consumer Defensive'],
        ['Cigarettes & Tobacco Products', 'Consumer Defensive'],
        ['Household Products', 'Consumer Defensive'],
        ['FMCG', 'Consumer Defensive'],
        ['Consumer Staples', 'Consumer Defensive'],

        ['Telecom - Services', 'Communication Services'],
        ['Telecom - Equipment & Accessories', 'Communication Services'],
        ['Entertainment', 'Communication Services'],
        ['Media', 'Communication Services'],
        ['Telecommunications', 'Communication Services'],

        ['Construction', 'Industrials'],
        ['Industrial Products', 'Industrials'],
        ['Industrial Manufacturing', 'Industrials'],
        ['Electrical Equipment', 'Industrials'],
        ['Aerospace & Defense', 'Industrials'],
        ['Transport Services', 'Industrials'],
        ['Transport Infrastructure', 'Industrials'],
        ['Commercial Services & Supplies', 'Industrials'],
        ['Engineering Services', 'Industrials'],
        ['Diversified', 'Industrials'],
        ['Agricultural, Commercial & Construction Vehicles', 'Industrials'],
        ['InvITs', 'Industrials'],
        ['Infrastructure Investment Trusts', 'Industrials'],
        ['Infrastructure Investment Trusts (InvITs)', 'Industrials'],

        ['Ferrous Metals', 'Basic Materials'],
        ['Non - Ferrous Metals', 'Basic Materials'],
        ['Non-Ferrous Metals', 'Basic Materials'],
        ['Metals & Minerals Trading', 'Basic Materials'],
        ['Minerals & Mining', 'Basic Materials'],
        ['Cement & Cement Products', 'Basic Materials'],
        ['Chemicals & Petrochemicals', 'Basic Materials'],
        ['Fertilizers & Agrochemicals', 'Basic Materials'],
        ['Paper, Forest & Jute Products', 'Basic Materials'],
        ['Other Construction Materials', 'Basic Materials'],
        ['Materials', 'Basic Materials'],

        ['Power', 'Utilities'],
        ['Utilities', 'Utilities'],
        ['Gas Transmission/Marketing', 'Utilities'],

        ['Realty', 'Real Estate'],
        ['Real Estate', 'Real Estate'],
        ['REIT', 'Real Estate'],
        ['Real Estate Investment Trust', 'Real Estate'],
    ];

    for (const [rawIndustry, canonicalSector] of expectedMappings) {
        assert.strictEqual(
            mapAmfiIndustryToSector(rawIndustry),
            canonicalSector,
            `Failed mapping "${rawIndustry}"`
        );
        assert.strictEqual(
            mapAmfiIndustryToSector(`  ${rawIndustry.toLowerCase()} * `),
            canonicalSector,
            `Failed case-insensitive/footnote mapping for "${rawIndustry}"`
        );
    }

    const rejectedRatingsAndUnknowns = [
        null,
        undefined,
        '',
        '   ',
        '-',
        'N/A',
        'Other',
        'Unclassified',
        'Cash & Cash Equivalents',
        'CRISIL',
        'CRISIL AAA',
        'CRISIL A1+',
        'CRISIL AAA(CE)',
        'ICRA',
        '[ICRA]AA+',
        'CARE',
        'CARE AA-',
        'IND',
        'IND AAA',
        'IND A1+',
        'FITCH',
        'FITCH AAA',
        'BRICKWORK',
        'BWR',
        'BWR AA+',
        'ACUITE',
        'SOV',
        'SOVEREIGN',
        'AAA',
        'AA+',
        'AA',
        'AA-',
        'A+',
        'A',
        'A-',
        'A1+',
        'BBB',
        'UNRATED',
        'F1+',
    ];

    for (const raw of rejectedRatingsAndUnknowns) {
        assert.strictEqual(
            mapAmfiIndustryToSector(raw),
            undefined,
            `Expected undefined for ${JSON.stringify(raw)}`
        );
    }
});

test('extractIndianSchemeAliases and normalizeIndianSchemeName handle plan/option tokens and aliases', () => {
    assert.deepStrictEqual(
        extractIndianSchemeAliases(
            "ADITYA BIRLA SUN LIFE AGGRESSIVE HYBRID FUND (FORMERLY KNOWN AS ADITYA BIRLA SUN LIFE EQUITY HYBRID '95 FUND)"
        ),
        [
            'ADITYA BIRLA SUN LIFE AGGRESSIVE HYBRID FUND',
            "ADITYA BIRLA SUN LIFE EQUITY HYBRID '95 FUND",
        ]
    );

    assert.deepStrictEqual(
        extractIndianSchemeAliases(
            'Aditya Birla Sun Life Equity Advantage Fund (Erstwhile Birla Sun Life Advantage Fund) - Direct Plan - Growth'
        ),
        [
            'Aditya Birla Sun Life Equity Advantage Fund - Direct Plan - Growth',
            'Birla Sun Life Advantage Fund',
        ]
    );

    assert.strictEqual(
        normalizeIndianSchemeName('UTI - Nifty 50 Index Fund - Direct Plan - Growth'),
        'uti nifty 50 index fund'
    );
    assert.strictEqual(
        normalizeIndianSchemeName('ABSL Flexi Cap Fund - Regular Plan - IDCW Option'),
        'aditya birla sun life flexi cap fund'
    );
    assert.strictEqual(
        normalizeIndianSchemeName('Birla Sun Life Flexi Cap Fund - Institutional Plan - Bonus'),
        'aditya birla sun life flexi cap fund'
    );
    assert.strictEqual(
        normalizeIndianSchemeName('Aditya Birla Sun Life Liquid Fund - Direct - Daily IDCW Re-investment'),
        'aditya birla sun life liquid fund'
    );
    assert.strictEqual(
        normalizeIndianSchemeName('UTI Arbitrage Fund - Retail Plan - Half-Yearly Flexi IDCW Payout'),
        'uti arbitrage fund'
    );
    assert.strictEqual(
        normalizeIndianSchemeName('UTI Dividend Yield Fund - Direct Plan - Dividend Payout'),
        'uti dividend yield fund'
    );
    assert.strictEqual(
        normalizeIndianSchemeName('UTI Nifty 50 Index Fund - Direct Plan - Growth'),
        'uti nifty 50 index fund'
    );
    assert.strictEqual(
        normalizeIndianSchemeName('ABSL Flexi Cap Fund - Direct Plan - GROWTH'),
        'aditya birla sun life flexi cap fund'
    );
    assert.strictEqual(
        normalizeIndianSchemeName('ABSL Regular Savings Fund - Direct Plan - Growth'),
        'aditya birla sun life regular savings fund'
    );
    assert.strictEqual(
        normalizeIndianSchemeName('ABSL Savings Fund - Regular Plan - Growth'),
        'aditya birla sun life savings fund'
    );
    assert.strictEqual(
        normalizeIndianSchemeName('UTI Quarterly Interval Fund - Direct Plan - Growth'),
        'uti quarterly interval fund'
    );
    assert.strictEqual(
        normalizeIndianSchemeName('UTI Monthly Income Plan - Direct Plan - Growth'),
        normalizeIndianSchemeName('UTI Monthly Income Plan')
    );
    assert.strictEqual(
        normalizeIndianSchemeName('Aditya Birla Sunlife Flexi Cap Fund - Direct Plan - Growth'),
        'aditya birla sun life flexi cap fund'
    );
    assert.strictEqual(
        normalizeIndianSchemeName('Birla Sunlife Flexi Cap Fund - Regular Plan - IDCW Option'),
        'aditya birla sun life flexi cap fund'
    );
});

test('matchIndianScheme matches exact aliases and enforces strict Jaccard guardrails', () => {
    const utiCandidates = [
        { name: 'UTI Nifty Next 50 Index Fund', value: 'NEXT50' },
        { name: 'UTI Nifty 50 Index Fund', value: 'NIFTY50' },
        { name: 'UTI Nifty 50 ETF', value: 'NIFTY50_ETF' },
        { name: 'UTI Nifty Midcap 150 Quality 50 Index Fund', value: 'MID150_QUAL' },
        { name: 'UTI Nifty Midcap 150 Momentum 50 Index Fund', value: 'MID150_MOM' },
        { name: 'UTI Nifty200 Momentum 30 Index Fund', value: 'NIFTY200_MOM' },
        { name: 'UTI Large Cap Fund', value: 'LARGE_CAP' },
        { name: 'UTI Large & Mid Cap Fund', value: 'LARGE_MID' },
        { name: 'UTI Short Duration Fund', value: 'SHORT_DUR' },
        { name: 'UTI Ultra Short Duration Fund', value: 'ULTRA_SHORT' },
        { name: 'UTI Credit Risk Fund (Segregated Portfolio 1)', value: 'CREDIT_SEG1' },
    ];

    assert.strictEqual(
        matchIndianScheme('UTI Nifty 50 Index Fund - Direct Plan - Growth', utiCandidates),
        'NIFTY50'
    );

    // Guardrail: Nifty 50 Index must NOT match Nifty Next 50 or Nifty 50 ETF
    assert.strictEqual(
        matchIndianScheme('UTI Nifty 50 Index Fund - Direct Plan - Growth', [
            { name: 'UTI Nifty Next 50 Index Fund', value: 'NEXT50' },
            { name: 'UTI Nifty 50 ETF', value: 'NIFTY50_ETF' },
        ]),
        null
    );

    // Guardrail: Quality vs Momentum, 200 vs 500, Midcap 150 vs Smallcap 250, Short vs Ultra Short
    assert.strictEqual(
        matchIndianScheme('UTI Nifty Midcap 150 Quality 50 Index Fund - Direct Plan - Growth', [
            { name: 'UTI Nifty Midcap 150 Momentum 50 Index Fund', value: 'MID150_MOM' },
        ]),
        null
    );
    assert.strictEqual(
        matchIndianScheme('UTI Nifty 200 Momentum 30 Index Fund - Direct Plan - Growth', [
            { name: 'UTI Nifty 500 Momentum 50 Index Fund', value: 'NIFTY500_MOM' },
        ]),
        null
    );
    assert.strictEqual(
        matchIndianScheme('UTI Large Cap Fund - Direct Plan - Growth', [
            { name: 'UTI Large & Mid Cap Fund', value: 'LARGE_MID' },
        ]),
        null
    );
    assert.strictEqual(
        matchIndianScheme('UTI Short Duration Fund - Direct Plan - Growth', [
            { name: 'UTI Ultra Short Duration Fund', value: 'ULTRA_SHORT' },
        ]),
        null
    );
    assert.strictEqual(
        matchIndianScheme('UTI Credit Risk Fund - Direct Plan - Growth', [
            { name: 'UTI Credit Risk Fund (Segregated Portfolio 1)', value: 'CREDIT_SEG1' },
        ]),
        null
    );

    // Pass 2 fuzzy match: spacing / stop-word variation ("Nifty 200" vs "Nifty200", "Scheme" vs "Fund")
    assert.strictEqual(
        matchIndianScheme('UTI Nifty 200 Momentum 30 Index Scheme - Direct Plan - Growth', utiCandidates),
        'NIFTY200_MOM'
    );
    assert.strictEqual(
        matchIndianScheme('UTI Mid Cap Fund - Direct Plan - Growth', [
            { name: 'UTI Midcap Fund', value: 'MIDCAP' },
        ]),
        'MIDCAP'
    );

    // ABSL former-name alias & numeric year guardrail + 4-word brand non-inflation
    const abslCandidates = [
        {
            name: "ADITYA BIRLA SUN LIFE AGGRESSIVE HYBRID FUND (FORMERLY KNOWN AS ADITYA BIRLA SUN LIFE EQUITY HYBRID '95 FUND)",
            value: 'BSL95F',
        },
        { name: 'ADITYA BIRLA SUN LIFE FLEXI CAP FUND', value: 'BSLEQTY' },
        { name: 'ADITYA BIRLA SUN LIFE CRISIL IBX GILT APR 2027 INDEX FUND', value: 'GILT2027' },
        { name: 'ADITYA BIRLA SUN LIFE BALANCED FUND', value: 'BAL' },
    ];

    assert.strictEqual(
        matchIndianScheme("Birla Sun Life Equity Hybrid '95 Fund - Direct Plan - Growth", abslCandidates),
        'BSL95F'
    );
    assert.strictEqual(
        matchIndianScheme('ABSL Flexi Cap Fund - Direct Plan - GROWTH', abslCandidates),
        'BSLEQTY'
    );
    assert.strictEqual(
        matchIndianScheme('Aditya Birla Sun Life CRISIL IBX Gilt Apr 2033 Index Fund - Direct - Growth', abslCandidates),
        null
    );
    assert.strictEqual(
        matchIndianScheme('Aditya Birla Sun Life Balanced Advantage Fund - Direct Plan - Growth', abslCandidates),
        null
    );

    // Strategy-word & target-maturity differentiator guardrails
    assert.strictEqual(
        matchIndianScheme('ABSL Regular Savings Fund - Direct Plan - Growth', [
            { name: 'ADITYA BIRLA SUN LIFE SAVINGS FUND', value: 'SAV' },
        ]),
        null
    );
    assert.strictEqual(
        matchIndianScheme('ABSL Regular Savings Fund - Direct Plan - Growth', [
            { name: 'ADITYA BIRLA SUN LIFE SAVINGS FUND', value: 'SAV' },
            { name: 'ADITYA BIRLA SUN LIFE REGULAR SAVINGS FUND', value: 'REG_SAV' },
        ]),
        'REG_SAV'
    );
    assert.strictEqual(
        matchIndianScheme('ABSL Savings Fund - Regular Plan - Growth', [
            { name: 'ADITYA BIRLA SUN LIFE SAVINGS FUND', value: 'SAV' },
            { name: 'ADITYA BIRLA SUN LIFE REGULAR SAVINGS FUND', value: 'REG_SAV' },
        ]),
        'SAV'
    );
    assert.strictEqual(
        matchIndianScheme('Aditya Birla Sun Life CRISIL IBX Gilt Apr 2028 Index Fund - Direct - Growth', [
            { name: 'ADITYA BIRLA SUN LIFE CRISIL IBX GILT SEP 2028 INDEX FUND', value: 'SEP2028' },
        ]),
        null
    );
    assert.strictEqual(
        matchIndianScheme('UTI Nifty 50 Equal Weight Index Fund - Direct Plan - Growth', [
            { name: 'UTI Nifty 50 Index Fund', value: 'NIFTY50' },
        ]),
        null
    );
    assert.strictEqual(
        matchIndianScheme('ABSL Fixed Term Plan - Series I - Direct Plan - Growth', [
            { name: 'ADITYA BIRLA SUN LIFE FIXED TERM PLAN - SERIES II', value: 'SER2' },
        ]),
        null
    );
});

test('cleanIndianHoldingName, isIgnoredSummaryOrCashRow, and inferCountryFromIsin clean Indian rows accurately', () => {
    assert.strictEqual(cleanIndianHoldingName('EQ - HDFC BANK LIMITED'), 'HDFC BANK LIMITED');
    assert.strictEqual(cleanIndianHoldingName('REIT - Embassy Office Parks REIT **'), 'Embassy Office Parks REIT');
    assert.strictEqual(cleanIndianHoldingName('INVIT - IndiGrid Trust ^'), 'IndiGrid Trust');
    assert.strictEqual(cleanIndianHoldingName('G-SEC - 7.18% GOI 2033 $'), '7.18% GOI 2033');
    assert.strictEqual(cleanIndianHoldingName('NCD - 8.50% Bajaj Finance Ltd. #'), '8.50% Bajaj Finance Ltd.');
    assert.strictEqual(cleanIndianHoldingName('Equitas Small Finance Bank Ltd.'), 'Equitas Small Finance Bank Ltd.');

    assert.strictEqual(isIgnoredSummaryOrCashRow(''), true);
    assert.strictEqual(isIgnoredSummaryOrCashRow('Sub Total'), true);
    assert.strictEqual(isIgnoredSummaryOrCashRow('GRAND TOTAL (AUM)'), true);
    assert.strictEqual(isIgnoredSummaryOrCashRow('Net Current Assets'), true);
    assert.strictEqual(isIgnoredSummaryOrCashRow('Net Receivable / (Payable)'), true);
    assert.strictEqual(isIgnoredSummaryOrCashRow('TREPS'), true);
    assert.strictEqual(isIgnoredSummaryOrCashRow('Tri-Party Repo'), true);
    assert.strictEqual(isIgnoredSummaryOrCashRow('Reverse Repo'), true);
    assert.strictEqual(isIgnoredSummaryOrCashRow('Cash & Cash Equivalents'), true);
    assert.strictEqual(isIgnoredSummaryOrCashRow('Margin Amount'), true);
    assert.strictEqual(isIgnoredSummaryOrCashRow('Derivatives'), true);
    assert.strictEqual(isIgnoredSummaryOrCashRow('Futures'), true);
    assert.strictEqual(isIgnoredSummaryOrCashRow('Options'), true);
    assert.strictEqual(isIgnoredSummaryOrCashRow('Nil'), true);
    assert.strictEqual(isIgnoredSummaryOrCashRow('Less than 0.01%'), true);
    assert.strictEqual(isIgnoredSummaryOrCashRow('HDFC Bank Ltd.'), false);
    assert.strictEqual(isIgnoredSummaryOrCashRow('TotalEnergies SE'), false);

    assert.strictEqual(inferCountryFromIsin('INE040A01034'), 'India');
    assert.strictEqual(inferCountryFromIsin('IN0020200070'), 'India');
    assert.strictEqual(inferCountryFromIsin('US0378331005'), 'United States');
    assert.strictEqual(inferCountryFromIsin('IE00B4L5Y983'), 'Ireland');
    assert.strictEqual(inferCountryFromIsin('XS1234567890'), 'India');
    assert.strictEqual(inferCountryFromIsin(undefined), 'India');
});

test('buildIndianMfAllocationResult handles UTI percentage weights, ABSL decimal weights, foreign ISINs, and debt-only funds', () => {
    // 1. UTI percentage-scaled mixed equity + foreign equity + debt + ignored summary/cash rows
    const utiRaw: RawIndianMfHolding[] = [
        {
            name: 'EQ - HDFC BANK LIMITED',
            isin: 'INE040A01034',
            industryOrRating: 'Banks',
            rawWeight: 11.09,
            assetClass: 'EQUITY',
        },
        {
            name: 'EQ - INFOSYS LTD.',
            isin: 'INE009A01021',
            industryOrRating: 'IT - Software',
            rawWeight: 8.91,
            assetClass: 'EQUITY',
        },
        {
            name: 'EQ - MICROSOFT CORP **',
            isin: 'US5949181045',
            industryOrRating: 'IT - Software',
            rawWeight: 5.0,
            assetClass: 'EQUITY',
        },
        {
            name: '7.18% GOI 2033',
            isin: 'IN0020230085',
            industryOrRating: 'SOV',
            rawWeight: 15.0,
            assetClass: 'BOND',
        },
        {
            name: 'TREPS',
            rawWeight: 5.0,
            assetClass: 'BOND',
        },
        {
            name: 'TOTAL:',
            rawWeight: 45.0,
            assetClass: 'EQUITY',
        },
        {
            name: 'EQ - ZERO WEIGHT CO',
            isin: 'INE000A01000',
            industryOrRating: 'Banks',
            rawWeight: 0,
            assetClass: 'EQUITY',
        },
    ];

    const utiRes = buildIndianMfAllocationResult({
        providerId: 'uti',
        productId: '128',
        asOfDate: '2026-11-30',
        rawHoldings: utiRaw,
    });

    assert.ok(utiRes);
    assert.strictEqual(utiRes.providerId, 'uti');
    assert.strictEqual(utiRes.productId, '128');
    assert.strictEqual(utiRes.asOfDate, '2026-11-30');
    assert.strictEqual(utiRes.holdingsCount, 4);

    assert.strictEqual(utiRes.topHoldings?.[0].name, '7.18% GOI 2033');
    assert.strictEqual(utiRes.topHoldings?.[0].weight, 0.15);
    assert.strictEqual(utiRes.topHoldings?.[0].sector, undefined);
    assert.strictEqual(utiRes.topHoldings?.[1].name, 'HDFC BANK LIMITED');
    assert.strictEqual(utiRes.topHoldings?.[1].weight, 0.1109);
    assert.strictEqual(utiRes.topHoldings?.[1].sector, 'Financial Services');
    assert.strictEqual(utiRes.topHoldings?.[3].name, 'MICROSOFT CORP');
    assert.strictEqual(utiRes.topHoldings?.[3].country, 'United States');

    const countryMap = Object.assign({}, ...utiRes.countryAllocations);
    assert.strictEqual(countryMap.India, 0.875);
    assert.strictEqual(countryMap['United States'], 0.125);

    const sectorMap = Object.assign({}, ...(utiRes.sectorAllocations ?? []));
    // Classified equity sum = 11.09 + 8.91 + 5.00 = 25.00
    // Technology = 13.91 / 25 = 0.5564, Financial Services = 11.09 / 25 = 0.4436
    assert.strictEqual(sectorMap.Technology, 0.5564);
    assert.strictEqual(sectorMap['Financial Services'], 0.4436);

    // 2. ABSL fractional weights (must NOT divide by 100!)
    const abslRes = buildIndianMfAllocationResult({
        providerId: 'absl',
        productId: 'BSL95F',
        asOfDate: '2026-11-30',
        declaredTotalWeight: 1,
        rawHoldings: [
            {
                name: 'ICICI Bank Ltd.',
                isin: 'INE090A01021',
                industryOrRating: 'Banks',
                rawWeight: 0.0574,
                assetClass: 'EQUITY',
            },
            {
                name: 'Larsen & Toubro Ltd.',
                isin: 'INE018A01030',
                industryOrRating: 'Construction',
                rawWeight: 0.0426,
                assetClass: 'EQUITY',
            },
        ],
    });

    assert.ok(abslRes);
    assert.strictEqual(abslRes.topHoldings?.[0].weight, 0.0574);
    assert.strictEqual(abslRes.topHoldings?.[1].weight, 0.0426);
    assert.deepStrictEqual(abslRes.countryAllocations, [{ India: 1 }]);
    assert.deepStrictEqual(abslRes.sectorAllocations, [
        { 'Financial Services': 0.574 },
        { Industrials: 0.426 },
    ]);

    // 3. Debt-only fund omits sectorAllocations and falls back country to India
    const debtRes = buildIndianMfAllocationResult({
        providerId: 'uti',
        rawHoldings: [
            {
                name: '8.10% NABARD NCD',
                isin: 'INE261F08DS1',
                industryOrRating: 'CRISIL AAA',
                rawWeight: 55.5,
                assetClass: 'BOND',
            },
        ],
    });

    assert.ok(debtRes);
    assert.strictEqual(debtRes.sectorAllocations, undefined);
    assert.deepStrictEqual(debtRes.countryAllocations, [{ India: 1 }]);
    assert.strictEqual(debtRes.topHoldings?.[0].weight, 0.555);

    // 4. Empty / all-ignored input returns null
    assert.strictEqual(
        buildIndianMfAllocationResult({
            providerId: 'uti',
            rawHoldings: [
                { name: 'TREPS', rawWeight: 10, assetClass: 'BOND' },
                { name: 'Grand Total', rawWeight: 100, assetClass: 'EQUITY' },
            ],
        }),
        null
    );

    // 5. Explicit weightScale: 'percent' prevents 100x inflation when remaining holdings sum <= 1.5%
    const lowEquityPercentRes = buildIndianMfAllocationResult({
        providerId: 'uti',
        weightScale: 'percent',
        rawHoldings: [
            {
                name: 'EQ - HDFC BANK LIMITED',
                isin: 'INE040A01034',
                industryOrRating: 'Banks',
                rawWeight: 1.0,
                assetClass: 'EQUITY',
            },
        ],
    });
    assert.ok(lowEquityPercentRes);
    assert.strictEqual(lowEquityPercentRes.topHoldings?.[0].weight, 0.01);

    const explicitFractionRes = buildIndianMfAllocationResult({
        providerId: 'absl',
        weightScale: 'fraction',
        rawHoldings: [
            {
                name: 'ICICI Bank Ltd.',
                isin: 'INE090A01021',
                industryOrRating: 'Banks',
                rawWeight: 0.25,
                assetClass: 'EQUITY',
            },
        ],
    });
    assert.ok(explicitFractionRes);
    assert.strictEqual(explicitFractionRes.topHoldings?.[0].weight, 0.25);
});
