import { lookup as dnsLookup } from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import { encryptSecret, decryptSecret } from './crypto-secrets.ts';
import { isDemoMode } from './demo-mode.ts';

export const VALID_SENTINEL_CHANNEL_TYPES = ['NTFY', 'TELEGRAM', 'DISCORD', 'SLACK', 'SMTP'] as const;
export type SentinelChannelType = (typeof VALID_SENTINEL_CHANNEL_TYPES)[number];

export const VALID_SENTINEL_RULE_TYPES = [
    'DRIFT_BREACH',
    'WASH_CLEARED',
    'CONTRIBUTION_DEADLINE',
    'EX_DIVIDEND',
    'MATURITY',
    'OPTION_EXPIRY',
    'RSU_VEST',
    'WEEKLY_DIGEST',
] as const;
export type SentinelRuleType = (typeof VALID_SENTINEL_RULE_TYPES)[number];

export interface DefaultSentinelRuleDef {
    ruleType: SentinelRuleType;
    label: string;
    description: string;
    paramsJson: Record<string, number | string | boolean>;
    isEnabled: boolean;
}

export const DEFAULT_SENTINEL_RULES: readonly DefaultSentinelRuleDef[] = [
    {
        ruleType: 'DRIFT_BREACH',
        label: 'Rebalance Drift Breach',
        description: 'Alerts when any holding or target drifts beyond the configured % threshold.',
        paramsJson: { thresholdPct: 5, cooldownDays: 7 },
        isEnabled: true,
    },
    {
        ruleType: 'WASH_CLEARED',
        label: 'Wash / Superficial Loss Cooldown Cleared',
        description: 'Alerts when a 30-day re-buy lockout expires so funds can be rotated cleanly.',
        paramsJson: { leadDays: 1, cooldownDays: 30 },
        isEnabled: true,
    },
    {
        ruleType: 'CONTRIBUTION_DEADLINE',
        label: 'Registered Contribution Deadline',
        description: 'Reminds ahead of RRSP (Mar 1), FHSA/TFSA (Dec 31), and IRA (Apr 15) windows.',
        paramsJson: { leadDays: 30, cooldownDays: 14 },
        isEnabled: true,
    },
    {
        ruleType: 'EX_DIVIDEND',
        label: 'Upcoming Ex-Dividend Date',
        description: 'Notifies before held securities go ex-dividend.',
        paramsJson: { leadDays: 7, cooldownDays: 14 },
        isEnabled: false,
    },
    {
        ruleType: 'MATURITY',
        label: 'Fixed-Income Maturity Approaching',
        description: 'Alerts when a GIC, FD, T-Bill, or Bond matures within the lead window.',
        paramsJson: { leadDays: 30, cooldownDays: 14 },
        isEnabled: true,
    },
    {
        ruleType: 'OPTION_EXPIRY',
        label: 'Option Expiry / Assignment Watch',
        description: 'Alerts ahead of open option contract expirations (especially ITM short legs).',
        paramsJson: { leadDays: 14, cooldownDays: 7 },
        isEnabled: true,
    },
    {
        ruleType: 'RSU_VEST',
        label: 'RSU / ESPP Vesting Approaching',
        description: 'Alerts ahead of scheduled employer equity vest or ESPP purchase dates.',
        paramsJson: { leadDays: 14, cooldownDays: 7 },
        isEnabled: true,
    },
    {
        ruleType: 'WEEKLY_DIGEST',
        label: 'Weekly Executive Digest',
        description: 'Sunday summary of upcoming vests, maturities, expiries, and drift status.',
        paramsJson: { dayOfWeek: 0, cooldownDays: 6 },
        isEnabled: true,
    },
];

export interface SentinelChannelConfig {
    // NTFY
    serverUrl?: string;
    topic?: string;
    authToken?: string;
    // TELEGRAM
    botToken?: string;
    chatId?: string;
    // DISCORD / SLACK
    webhookUrl?: string;
    // SMTP
    host?: string;
    port?: number;
    secure?: boolean;
    username?: string;
    password?: string;
    from?: string;
    to?: string;
}

export interface MaskedChannelSummary {
    endpointHint: string;
    lastFour: string | null;
    topic?: string;
    host?: string;
    port?: number;
    from?: string;
    to?: string;
    hasAuthToken?: boolean;
}

export interface SentinelMessage {
    ruleType: SentinelRuleType;
    dedupeKey: string;
    title: string;
    summary: string;
}

export interface SentinelDispatchResult {
    status: 'SENT' | 'FAILED' | 'SKIPPED_DEMO';
    errorMessage: string | null;
}

export interface SentinelDigestSnapshot {
    currency: string;
    asOfDate: string;
    upcomingVests: Array<{ symbol: string; grantName: string; vestDate: string; shares: number }>;
    upcomingMaturities: Array<{ name: string; issuer: string; maturityDate: string; daysLeft: number; amount: number; currency: string }>;
    expiringOptions: Array<{ symbol: string; optionType: string; side: string; strikePrice: number; expiryDate: string; dte: number }>;
    contributionDeadlines: Array<{ label: string; deadlineDate: string; daysLeft: number }>;
    driftBreaches?: Array<{ symbol: string; currentPct: number; targetPct: number; driftPct: number }>;
    clearedCooldowns?: Array<{ symbol: string; lossSaleDate: string; clearedDate: string }>;
    upcomingExDividends?: Array<{ symbol: string; exDividendDate: string; daysLeft: number }>;
    openGrantCount: number;
    activeFixedIncomeCount: number;
    openOptionCount: number;
}

const DISPATCH_TIMEOUT_MS = 5000;

function allowPrivateSentinelUrls(): boolean {
    return process.env.SENTINEL_ALLOW_PRIVATE_URLS?.trim().toLowerCase() === 'true';
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
    const parts = ip.split('.');
    if (parts.length !== 4) return null;
    const nums: number[] = [];
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) return null;
        const n = Number(part);
        if (!Number.isInteger(n) || n < 0 || n > 255) return null;
        nums.push(n);
    }
    return [nums[0], nums[1], nums[2], nums[3]];
}

function extractMappedIpv4FromIpv6(rawIp: string): [number, number, number, number] | null {
    const lower = rawIp.toLowerCase();
    // Dotted form: ::ffff:127.0.0.1 or 0:0:0:0:0:ffff:169.254.169.254
    const dottedMatch = /(?:^|:)ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(lower);
    if (dottedMatch) return parseIpv4Octets(dottedMatch[1]);
    // Hex form: ::ffff:7f00:1 or 0:0:0:0:0:ffff:7f00:0001
    const hexMatch = /^(?:0{0,4}:){0,5}ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
    if (hexMatch) {
        const hi = parseInt(hexMatch[1], 16);
        const lo = parseInt(hexMatch[2], 16);
        return [(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255];
    }
    return null;
}

function classifyIpBlock(rawIp: string, allowPrivate: boolean): string | null {
    const ip = rawIp.replace(/^\[|\]$/g, '').trim().toLowerCase();
    const mappedV4 = extractMappedIpv4FromIpv6(ip);
    const v4 = mappedV4 ?? parseIpv4Octets(ip);

    if (v4) {
        const [a, b] = v4;
        // ALWAYS blocked: cloud metadata / link-local (169.254.0.0/16) & unspecified (0.0.0.0/8)
        if (a === 169 && b === 254) return 'Link-local / cloud metadata addresses (169.254.0.0/16) are blocked.';
        if (a === 0) return 'Unspecified addresses (0.0.0.0/8) are blocked.';

        if (!allowPrivate) {
            if (a === 127) return 'Loopback addresses (127.0.0.0/8) are blocked unless SENTINEL_ALLOW_PRIVATE_URLS=true.';
            if (a === 10) return 'Private RFC-1918 addresses (10.0.0.0/8) are blocked unless SENTINEL_ALLOW_PRIVATE_URLS=true.';
            if (a === 172 && b >= 16 && b <= 31) return 'Private RFC-1918 addresses (172.16.0.0/12) are blocked unless SENTINEL_ALLOW_PRIVATE_URLS=true.';
            if (a === 192 && b === 168) return 'Private RFC-1918 addresses (192.168.0.0/16) are blocked unless SENTINEL_ALLOW_PRIVATE_URLS=true.';
            if (a === 100 && b >= 64 && b <= 127) return 'Carrier-grade NAT addresses (100.64.0.0/10) are blocked unless SENTINEL_ALLOW_PRIVATE_URLS=true.';
        }
        return null;
    }

    if (net.isIPv6(ip)) {
        if (ip === '::' || /^(?:0{1,4}:){7}0{1,4}$/.test(ip)) {
            return 'Unspecified IPv6 address (::) is blocked.';
        }
        if (/^fe[89ab][0-9a-f]?:/i.test(ip) || ip.startsWith('fe80:')) {
            return 'Link-local IPv6 addresses (fe80::/10) are blocked.';
        }
        if (!allowPrivate) {
            if (ip === '::1' || /^(?:0{1,4}:){7}0{0,3}1$/.test(ip)) {
                return 'Loopback IPv6 address (::1) is blocked unless SENTINEL_ALLOW_PRIVATE_URLS=true.';
            }
            if (/^f[cd][0-9a-f]{2}:/i.test(ip)) {
                return 'Private IPv6 unique-local addresses (fc00::/7) are blocked unless SENTINEL_ALLOW_PRIVATE_URLS=true.';
            }
        }
    }

    return null;
}

/**
 * Validates a Sentinel webhook/ntfy URL against SSRF, embedded credentials, non-HTTP schemes,
 * cloud metadata IPs (ALWAYS blocked), and private/loopback ranges (blocked unless SENTINEL_ALLOW_PRIVATE_URLS=true).
 */
export function validateSentinelUrl(
    rawUrl: string,
    options?: { allowPrivate?: boolean }
): { ok: true; url: URL } | { ok: false; error: string } {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
        return { ok: false, error: 'URL is required.' };
    }
    let parsed: URL;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        return { ok: false, error: 'Invalid URL syntax.' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, error: 'Only http:// and https:// URLs are permitted.' };
    }
    if (parsed.username || parsed.password) {
        return { ok: false, error: 'URLs with embedded credentials are not allowed.' };
    }
    const allowPrivate = options?.allowPrivate ?? allowPrivateSentinelUrls();
    const host = parsed.hostname.replace(/^\[|\]$/g, '').trim().toLowerCase();
    if (!host) {
        return { ok: false, error: 'URL hostname is required.' };
    }
    if (host === 'metadata.google.internal' || host === 'metadata' || host === 'metadata.goog') {
        return { ok: false, error: 'Cloud metadata hostnames are blocked.' };
    }
    if (!allowPrivate && (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal'))) {
        return { ok: false, error: 'Local/internal hostnames are blocked unless SENTINEL_ALLOW_PRIVATE_URLS=true.' };
    }
    const ipErr = classifyIpBlock(host, allowPrivate);
    if (ipErr) {
        return { ok: false, error: ipErr };
    }
    return { ok: true, url: parsed };
}

/**
 * Validates an SMTP hostname against SSRF/metadata/private IP restrictions.
 */
export function validateSmtpHost(
    rawHost: string,
    options?: { allowPrivate?: boolean }
): { ok: true; host: string } | { ok: false; error: string } {
    const host = typeof rawHost === 'string' ? rawHost.replace(/^\[|\]$/g, '').trim().toLowerCase() : '';
    if (!host || /[\r\n\s/@:?#]/.test(host)) {
        return { ok: false, error: 'Valid SMTP host is required.' };
    }
    const res = validateSentinelUrl(`https://${host}`, options);
    if (!res.ok) return res;
    return { ok: true, host };
}

/**
 * Resolves a hostname via DNS and verifies none of its resolved IPs hit blocked metadata/private ranges.
 */
export async function assertSafeHostnameResolution(hostname: string, allowPrivate: boolean = allowPrivateSentinelUrls()): Promise<void> {
    const clean = hostname.replace(/^\[|\]$/g, '').trim();
    const literalErr = classifyIpBlock(clean, allowPrivate);
    if (literalErr) throw new Error(literalErr);
    if (net.isIP(clean)) return;

    const results = await dnsLookup(clean, { all: true });
    if (!results || results.length === 0) {
        throw new Error(`DNS resolution failed for ${clean}.`);
    }
    for (const entry of results) {
        const err = classifyIpBlock(entry.address, allowPrivate);
        if (err) {
            throw new Error(`Resolved address blocked for ${clean}: ${err}`);
        }
    }
}

function lastFourOf(value: string | undefined): string | null {
    if (!value || !value.trim()) return null;
    const clean = value.trim();
    return clean.length >= 4 ? clean.slice(-4) : clean;
}

/**
 * Encrypts a SentinelChannelConfig JSON payload using AES-256-GCM via `src/lib/crypto-secrets.ts`.
 */
export function encryptChannelConfig(config: SentinelChannelConfig): {
    encryptedConfig: string;
    configIv: string;
    configAuthTag: string;
} {
    const envelope = encryptSecret(JSON.stringify(config));
    return {
        encryptedConfig: envelope.encrypted,
        configIv: envelope.iv,
        configAuthTag: envelope.authTag,
    };
}

/**
 * Decrypts a stored SentinelChannelConfig envelope.
 */
export function decryptChannelConfig(row: {
    encryptedConfig: string;
    configIv: string;
    configAuthTag: string;
}): SentinelChannelConfig {
    const raw = decryptSecret({
        encrypted: row.encryptedConfig,
        iv: row.configIv,
        authTag: row.configAuthTag,
    });
    return JSON.parse(raw) as SentinelChannelConfig;
}

/**
 * Produces a secret-free masked summary suitable for API responses and Settings UI.
 */
export function maskChannelConfig(
    channelType: SentinelChannelType,
    config: SentinelChannelConfig
): MaskedChannelSummary {
    if (channelType === 'NTFY') {
        let hostHint = 'ntfy';
        try {
            if (config.serverUrl) hostHint = new URL(config.serverUrl).host;
        } catch {
            // keep default
        }
        return {
            endpointHint: `${hostHint}/${config.topic ? '***' : ''}`,
            lastFour: lastFourOf(config.topic),
            topic: config.topic ? `***${lastFourOf(config.topic) || ''}` : undefined,
            hasAuthToken: Boolean(config.authToken),
        };
    }
    if (channelType === 'TELEGRAM') {
        return {
            endpointHint: 'api.telegram.org',
            lastFour: lastFourOf(config.botToken),
            hasAuthToken: Boolean(config.botToken),
        };
    }
    if (channelType === 'SMTP') {
        return {
            endpointHint: config.host ? `${config.host}:${config.port || (config.secure ? 465 : 587)}` : 'smtp',
            lastFour: lastFourOf(config.password),
            host: config.host,
            port: config.port,
            from: config.from,
            to: config.to,
            hasAuthToken: Boolean(config.password),
        };
    }
    // DISCORD / SLACK
    let hostHint = channelType.toLowerCase();
    try {
        if (config.webhookUrl) hostHint = new URL(config.webhookUrl).host;
    } catch {
        // keep default
    }
    return {
        endpointHint: `${hostHint}/***${lastFourOf(config.webhookUrl) || ''}`,
        lastFour: lastFourOf(config.webhookUrl),
        hasAuthToken: true,
    };
}

/**
 * Sanitizes header values against CRLF injection for SMTP messages.
 */
function sanitizeSmtpHeader(value: string): string {
    return value.replace(/[\r\n]+/g, ' ').trim();
}

/**
 * Pure timeout-bounded Node `net`/`tls` SMTP sender (zero external npm dependencies).
 */
async function sendSmtpMessage(config: SentinelChannelConfig, title: string, summary: string): Promise<void> {
    const hostCheck = validateSmtpHost(config.host || '');
    if (!hostCheck.ok) throw new Error(hostCheck.error);
    const host = hostCheck.host;
    await assertSafeHostnameResolution(host);

    const port = Number.isInteger(config.port) && (config.port as number) > 0 && (config.port as number) <= 65535
        ? (config.port as number)
        : config.secure
          ? 465
          : 587;
    const from = sanitizeSmtpHeader(config.from || '');
    const to = sanitizeSmtpHeader(config.to || '');
    if (!from || !to) throw new Error('SMTP from and to addresses are required.');

    const useImplicitTls = config.secure === true || port === 465;

    const connectSocket = (): Promise<net.Socket | tls.TLSSocket> =>
        new Promise((resolve, reject) => {
            const sock = useImplicitTls
                ? tls.connect({ host, port, servername: host, timeout: DISPATCH_TIMEOUT_MS })
                : net.createConnection({ host, port, timeout: DISPATCH_TIMEOUT_MS });
            const onErr = (err: Error) => reject(err);
            sock.once('error', onErr);
            sock.once('timeout', () => {
                sock.destroy();
                reject(new Error('SMTP connection timed out.'));
            });
            sock.once(useImplicitTls ? 'secureConnect' : 'connect', () => {
                sock.removeListener('error', onErr);
                resolve(sock);
            });
        });

    const readResponse = (sock: net.Socket | tls.TLSSocket): Promise<string> =>
        new Promise((resolve, reject) => {
            let buffer = '';
            const timer = setTimeout(() => {
                cleanup();
                reject(new Error('SMTP read timed out.'));
            }, DISPATCH_TIMEOUT_MS);
            const onData = (chunk: Buffer) => {
                buffer += chunk.toString('utf8');
                const lines = buffer.split(/\r?\n/).filter(Boolean);
                const last = lines[lines.length - 1];
                if (last && /^\d{3} /.test(last)) {
                    cleanup();
                    resolve(buffer);
                }
            };
            const onErr = (err: Error) => {
                cleanup();
                reject(err);
            };
            const cleanup = () => {
                clearTimeout(timer);
                sock.removeListener('data', onData);
                sock.removeListener('error', onErr);
            };
            sock.on('data', onData);
            sock.once('error', onErr);
        });

    const sendCmd = async (sock: net.Socket | tls.TLSSocket, cmd: string, expectedPrefix: string) => {
        sock.write(`${cmd}\r\n`);
        const resp = await readResponse(sock);
        if (!resp.split(/\r?\n/).some((l) => l.startsWith(expectedPrefix))) {
            throw new Error(`SMTP error for ${cmd.split(' ')[0]}: unexpected server response.`);
        }
        return resp;
    };

    let sock = await connectSocket();
    try {
        await readResponse(sock); // Greeting 220
        await sendCmd(sock, 'EHLO ascend.local', '250');

        if (!useImplicitTls && port === 587) {
            await sendCmd(sock, 'STARTTLS', '220');
            sock = await new Promise<tls.TLSSocket>((resolve, reject) => {
                const upgraded = tls.connect({ socket: sock, servername: host, timeout: DISPATCH_TIMEOUT_MS });
                upgraded.once('secureConnect', () => resolve(upgraded));
                upgraded.once('error', reject);
            });
            await sendCmd(sock, 'EHLO ascend.local', '250');
        }

        if (config.username && config.password) {
            await sendCmd(sock, 'AUTH LOGIN', '334');
            await sendCmd(sock, Buffer.from(config.username, 'utf8').toString('base64'), '334');
            await sendCmd(sock, Buffer.from(config.password, 'utf8').toString('base64'), '235');
        }

        await sendCmd(sock, `MAIL FROM:<${from}>`, '250');
        await sendCmd(sock, `RCPT TO:<${to}>`, '250');
        await sendCmd(sock, 'DATA', '354');

        const safeSubject = sanitizeSmtpHeader(title);
        const bodyLines = [
            `From: <${from}>`,
            `To: <${to}>`,
            `Subject: ${safeSubject}`,
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=utf-8',
            '',
            summary.replace(/(^|\r?\n)\./g, '$1..'),
            '.',
        ];
        sock.write(`${bodyLines.join('\r\n')}\r\n`);
        const dataResp = await readResponse(sock);
        if (!dataResp.split(/\r?\n/).some((l) => l.startsWith('250'))) {
            throw new Error('SMTP server rejected message payload.');
        }
        sock.write('QUIT\r\n');
    } finally {
        sock.end();
        sock.destroy();
    }
}

/**
 * Dispatches a Sentinel alert to a single channel with strict SSRF checks, redirect:'error',
 * 5-second timeout, and zero-egress guarantee in DEMO_MODE (`SKIPPED_DEMO`).
 */
export async function dispatchSentinelMessage(
    channelType: SentinelChannelType,
    config: SentinelChannelConfig,
    message: Pick<SentinelMessage, 'title' | 'summary'>
): Promise<SentinelDispatchResult> {
    // Hard zero-egress guard in DEMO_MODE
    if (isDemoMode()) {
        return { status: 'SKIPPED_DEMO', errorMessage: null };
    }

    try {
        if (channelType === 'SMTP') {
            await sendSmtpMessage(config, message.title, message.summary);
            return { status: 'SENT', errorMessage: null };
        }

        if (channelType === 'NTFY') {
            const base = (config.serverUrl || '').trim().replace(/\/+$/, '');
            const topic = (config.topic || '').trim().replace(/^\/+/, '');
            const check = validateSentinelUrl(`${base}/${encodeURIComponent(topic)}`);
            if (!check.ok) return { status: 'FAILED', errorMessage: check.error };
            await assertSafeHostnameResolution(check.url.hostname);
            const headers: Record<string, string> = {
                Title: message.title.replace(/[\r\n]+/g, ' ').slice(0, 120),
                'Content-Type': 'text/plain; charset=utf-8',
            };
            if (config.authToken) {
                headers.Authorization = `Bearer ${config.authToken.trim()}`;
            }
            const res = await fetch(check.url.toString(), {
                method: 'POST',
                headers,
                body: message.summary,
                redirect: 'error',
                signal: AbortSignal.timeout(DISPATCH_TIMEOUT_MS),
            });
            if (!res.ok) return { status: 'FAILED', errorMessage: `ntfy returned HTTP ${res.status}.` };
            return { status: 'SENT', errorMessage: null };
        }

        if (channelType === 'TELEGRAM') {
            const botToken = (config.botToken || '').trim();
            const chatId = (config.chatId || '').trim();
            if (!botToken || !chatId) {
                return { status: 'FAILED', errorMessage: 'Telegram botToken and chatId are required.' };
            }
            const endpoint = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`;
            const res = await fetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    chat_id: chatId,
                    text: `${message.title}\n\n${message.summary}`.slice(0, 4000),
                }),
                redirect: 'error',
                signal: AbortSignal.timeout(DISPATCH_TIMEOUT_MS),
            });
            if (!res.ok) return { status: 'FAILED', errorMessage: `Telegram returned HTTP ${res.status}.` };
            return { status: 'SENT', errorMessage: null };
        }

        // DISCORD / SLACK webhook
        const check = validateSentinelUrl(config.webhookUrl || '');
        if (!check.ok) return { status: 'FAILED', errorMessage: check.error };
        await assertSafeHostnameResolution(check.url.hostname);
        const payload =
            channelType === 'DISCORD'
                ? { content: `**${message.title}**\n${message.summary}`.slice(0, 1950) }
                : { text: `*${message.title}*\n${message.summary}`.slice(0, 3500) };

        const res = await fetch(check.url.toString(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            redirect: 'error',
            signal: AbortSignal.timeout(DISPATCH_TIMEOUT_MS),
        });
        if (!res.ok) return { status: 'FAILED', errorMessage: `${channelType} returned HTTP ${res.status}.` };
        return { status: 'SENT', errorMessage: null };
    } catch (err) {
        return {
            status: 'FAILED',
            errorMessage: err instanceof Error ? err.message.slice(0, 240) : 'Dispatch failed.',
        };
    }
}

export function buildIsoWeekKey(date: Date = new Date()): string {
    const tmp = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    const dayNum = tmp.getUTCDay() || 7;
    tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
    return `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function buildWeeklyDigestSummary(snapshot: SentinelDigestSnapshot): {
    title: string;
    summary: string;
    dedupeKey: string;
} {
    const weekKey = buildIsoWeekKey(new Date(`${snapshot.asOfDate}T00:00:00.000Z`));
    const lines: string[] = [
        `Ascend Weekly Portfolio Digest (${snapshot.asOfDate})`,
        `Active tracked: ${snapshot.openGrantCount} equity grants · ${snapshot.activeFixedIncomeCount} fixed-income · ${snapshot.openOptionCount} open options`,
    ];

    if (snapshot.upcomingVests.length > 0) {
        lines.push('', 'Upcoming Equity Vests:');
        for (const v of snapshot.upcomingVests.slice(0, 5)) {
            lines.push(`• ${v.vestDate}: ${v.symbol} (${v.grantName}) — ${v.shares} sh`);
        }
    }
    if (snapshot.upcomingMaturities.length > 0) {
        lines.push('', 'Upcoming Fixed-Income Maturities:');
        for (const m of snapshot.upcomingMaturities.slice(0, 5)) {
            lines.push(`• ${m.maturityDate} (${m.daysLeft}d): ${m.name} (${m.issuer}) — ${m.currency} ${Math.round(m.amount).toLocaleString()}`);
        }
    }
    if (snapshot.expiringOptions.length > 0) {
        lines.push('', 'Expiring Option Contracts:');
        for (const o of snapshot.expiringOptions.slice(0, 5)) {
            lines.push(`• ${o.expiryDate} (${o.dte} DTE): ${o.side} ${o.symbol} ${o.strikePrice} ${o.optionType}`);
        }
    }
    if (snapshot.contributionDeadlines.length > 0) {
        lines.push('', 'Contribution Deadlines:');
        for (const d of snapshot.contributionDeadlines.slice(0, 4)) {
            lines.push(`• ${d.deadlineDate} (${d.daysLeft}d): ${d.label}`);
        }
    }
    if (
        snapshot.upcomingVests.length === 0 &&
        snapshot.upcomingMaturities.length === 0 &&
        snapshot.expiringOptions.length === 0
    ) {
        lines.push('', 'No urgent vests, maturities, or option expiries in the current lead window.');
    }

    return {
        title: `Ascend Weekly Digest — ${weekKey}`,
        summary: lines.join('\n'),
        dedupeKey: `WEEKLY_DIGEST:global:${weekKey}`,
    };
}

export function getUpcomingContributionDeadlines(asOfDate: Date = new Date()): Array<{
    label: string;
    deadlineDate: string;
    daysLeft: number;
}> {
    const asOf = new Date(Date.UTC(asOfDate.getUTCFullYear(), asOfDate.getUTCMonth(), asOfDate.getUTCDate()));
    const y = asOf.getUTCFullYear();
    const candidates = [
        { label: 'Canada RRSP First-60-Day Contribution Deadline', date: new Date(Date.UTC(y, 2, 1)) },
        { label: 'US IRA Prior-Year Contribution Deadline', date: new Date(Date.UTC(y, 3, 15)) },
        { label: 'Canada TFSA / FHSA Calendar-Year Deadline', date: new Date(Date.UTC(y, 11, 31)) },
        { label: 'Canada RRSP First-60-Day Contribution Deadline', date: new Date(Date.UTC(y + 1, 2, 1)) },
    ];
    return candidates
        .map((c) => ({
            label: c.label,
            deadlineDate: c.date.toISOString().slice(0, 10),
            daysLeft: Math.round((c.date.getTime() - asOf.getTime()) / 86_400_000),
        }))
        .filter((c) => c.daysLeft >= 0 && c.daysLeft <= 60);
}

/**
 * Pure rule evaluator turning a digest snapshot and rule params into deduplicatable Sentinel messages.
 */
export function evaluateSentinelRules(
    snapshot: SentinelDigestSnapshot,
    rules: Array<{ ruleType: SentinelRuleType; isEnabled: boolean; paramsJson: Record<string, unknown> }>
): SentinelMessage[] {
    const messages: SentinelMessage[] = [];
    for (const rule of rules) {
        if (!rule.isEnabled) continue;
        const leadDays = Math.max(1, Number(rule.paramsJson?.leadDays ?? 14));

        if (rule.ruleType === 'RSU_VEST') {
            for (const v of snapshot.upcomingVests) {
                const days = Math.round(
                    (Date.parse(`${v.vestDate}T00:00:00.000Z`) - Date.parse(`${snapshot.asOfDate}T00:00:00.000Z`)) / 86_400_000
                );
                if (days >= 0 && days <= leadDays) {
                    messages.push({
                        ruleType: 'RSU_VEST',
                        dedupeKey: `RSU_VEST:${v.symbol}:${v.vestDate}`,
                        title: `RSU Vest in ${days}d: ${v.symbol}`,
                        summary: `${v.grantName} vests ${v.shares} shares on ${v.vestDate}. Review Sell-to-Cover withholding in /instruments?tab=equity-comp.`,
                    });
                }
            }
        } else if (rule.ruleType === 'MATURITY') {
            for (const m of snapshot.upcomingMaturities) {
                if (m.daysLeft >= 0 && m.daysLeft <= leadDays) {
                    messages.push({
                        ruleType: 'MATURITY',
                        dedupeKey: `MATURITY:${m.name}:${m.maturityDate}`,
                        title: `Fixed-Income Maturing in ${m.daysLeft}d: ${m.name}`,
                        summary: `${m.issuer} instrument (${m.currency} ${Math.round(m.amount).toLocaleString()}) matures on ${m.maturityDate}. Plan rollover in /instruments?tab=fixed-income.`,
                    });
                }
            }
        } else if (rule.ruleType === 'OPTION_EXPIRY') {
            for (const o of snapshot.expiringOptions) {
                if (o.dte >= 0 && o.dte <= leadDays) {
                    messages.push({
                        ruleType: 'OPTION_EXPIRY',
                        dedupeKey: `OPTION_EXPIRY:${o.symbol}:${o.strikePrice}:${o.expiryDate}`,
                        title: `Option Expiring in ${o.dte}d: ${o.symbol} ${o.strikePrice} ${o.optionType}`,
                        summary: `${o.side} ${o.symbol} ${o.strikePrice} ${o.optionType} expires ${o.expiryDate}. Review roll or assignment in /instruments?tab=options.`,
                    });
                }
            }
        } else if (rule.ruleType === 'CONTRIBUTION_DEADLINE') {
            for (const d of snapshot.contributionDeadlines) {
                if (d.daysLeft >= 0 && d.daysLeft <= leadDays) {
                    messages.push({
                        ruleType: 'CONTRIBUTION_DEADLINE',
                        dedupeKey: `CONTRIBUTION_DEADLINE:${d.deadlineDate}`,
                        title: `Deadline in ${d.daysLeft}d: ${d.label}`,
                        summary: `${d.label} falls on ${d.deadlineDate}. Check remaining room in /rebalancer.`,
                    });
                }
            }
        } else if (rule.ruleType === 'DRIFT_BREACH') {
            const thresholdPct = Math.max(0.5, Number(rule.paramsJson?.thresholdPct ?? 5));
            for (const b of snapshot.driftBreaches ?? []) {
                if (Math.abs(b.driftPct) >= thresholdPct) {
                    const dir = b.driftPct > 0 ? 'overweight' : 'underweight';
                    messages.push({
                        ruleType: 'DRIFT_BREACH',
                        dedupeKey: `DRIFT_BREACH:${b.symbol}:${snapshot.asOfDate}`,
                        title: `Drift Alert (${b.symbol}): ${b.driftPct > 0 ? '+' : ''}${b.driftPct.toFixed(1)}%`,
                        summary: `${b.symbol} is ${b.currentPct.toFixed(1)}% vs ${b.targetPct.toFixed(1)}% target (${dir} beyond ±${thresholdPct}%). Review in /rebalancer.`,
                    });
                }
            }
        } else if (rule.ruleType === 'WASH_CLEARED') {
            for (const c of snapshot.clearedCooldowns ?? []) {
                messages.push({
                    ruleType: 'WASH_CLEARED',
                    dedupeKey: `WASH_CLEARED:${c.symbol}:${c.lossSaleDate}`,
                    title: `Wash-Sale Cooldown Cleared: ${c.symbol}`,
                    summary: `30-day re-buy lockout from ${c.lossSaleDate} expired on ${c.clearedDate}. Safe to re-enter if desired.`,
                });
            }
        } else if (rule.ruleType === 'EX_DIVIDEND') {
            for (const ex of snapshot.upcomingExDividends ?? []) {
                if (ex.daysLeft >= 0 && ex.daysLeft <= leadDays) {
                    messages.push({
                        ruleType: 'EX_DIVIDEND',
                        dedupeKey: `EX_DIVIDEND:${ex.symbol}:${ex.exDividendDate}`,
                        title: `Ex-Dividend in ${ex.daysLeft}d: ${ex.symbol}`,
                        summary: `${ex.symbol} goes ex-dividend on ${ex.exDividendDate}. Review DRIP / wash-sale hazards in /analysis/tax-alpha.`,
                    });
                }
            }
        } else if (rule.ruleType === 'WEEKLY_DIGEST') {
            const digest = buildWeeklyDigestSummary(snapshot);
            messages.push({
                ruleType: 'WEEKLY_DIGEST',
                dedupeKey: digest.dedupeKey,
                title: digest.title,
                summary: digest.summary,
            });
        }
    }
    return messages;
}

/**
 * Ensures the 8 default Sentinel rules exist in the DB without overwriting user edits.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function ensureDefaultSentinelRules(prismaClient: any): Promise<void> {
    if (typeof prismaClient?.sentinelRule?.count !== 'function') return;
    const SENTINEL_RULES_SEED_LOCK = 30203;
    const seedWithClient = async (client: typeof prismaClient) => {
        const count = await client.sentinelRule.count();
        if (count > 0) return;
        for (const def of DEFAULT_SENTINEL_RULES) {
            await client.sentinelRule.create({
                data: {
                    ruleType: def.ruleType,
                    isEnabled: def.isEnabled,
                    ownerId: null,
                    paramsJson: JSON.parse(JSON.stringify(def.paramsJson)),
                },
            });
        }
    };
    if (typeof prismaClient.$transaction === 'function') {
        await prismaClient.$transaction(async (tx: typeof prismaClient) => {
            try {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SENTINEL_RULES_SEED_LOCK})`;
            } catch {
                // Ignore for non-Postgres test doubles
            }
            await seedWithClient(tx);
        });
    } else {
        await seedWithClient(prismaClient);
    }
}

export interface SentinelScopeFilter {
    unrestricted: boolean;
    allowedOwnerIds: ReadonlySet<string> | null;
    accessibleAccountIds?: ReadonlySet<string> | null;
}

/**
 * Loads a live snapshot of upcoming vests, maturities, expiring options, drift breaches,
 * cleared wash cooldowns, ex-dividends, and contribution deadlines from DB.
 * When `scopeFilter` is provided and restricted, strictly filters all records to authorized owners/accounts.
 */
export async function loadSentinelDigestSnapshot(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaClient: any,
    asOfDate: Date = new Date(),
    scopeFilter?: SentinelScopeFilter
): Promise<SentinelDigestSnapshot> {
    const asOfKey = asOfDate.toISOString().slice(0, 10);
    const asOfMs = Date.parse(`${asOfKey}T00:00:00.000Z`);
    const daysFromNow = (dateKey: string) =>
        Math.round((Date.parse(`${dateKey}T00:00:00.000Z`) - asOfMs) / 86_400_000);

    const isRestricted = Boolean(scopeFilter && !scopeFilter.unrestricted);
    const allowedOwnerList = isRestricted ? Array.from(scopeFilter?.allowedOwnerIds ?? []) : null;
    if (isRestricted && (!allowedOwnerList || allowedOwnerList.length === 0)) {
        return {
            currency: 'CAD',
            asOfDate: asOfKey,
            upcomingVests: [],
            upcomingMaturities: [],
            expiringOptions: [],
            contributionDeadlines: getUpcomingContributionDeadlines(asOfDate),
            driftBreaches: [],
            clearedCooldowns: [],
            upcomingExDividends: [],
            openGrantCount: 0,
            activeFixedIncomeCount: 0,
            openOptionCount: 0,
        };
    }

    const ownerWhere = isRestricted ? { ownerId: { in: allowedOwnerList } } : {};
    const targetScopeKeys = isRestricted
        ? allowedOwnerList!.map((id) => `OWNER:${id}`)
        : ['global'];

    const [grants, fixedIncome, options, targets, activities, cacheRows] = await Promise.all([
        typeof prismaClient?.equityGrant?.findMany === 'function'
            ? prismaClient.equityGrant.findMany({ where: ownerWhere })
            : [],
        typeof prismaClient?.fixedIncomeInstrument?.findMany === 'function'
            ? prismaClient.fixedIncomeInstrument.findMany({ where: { isActive: true, ...ownerWhere } })
            : [],
        typeof prismaClient?.optionContract?.findMany === 'function'
            ? prismaClient.optionContract.findMany({ where: { status: 'OPEN', ...ownerWhere } })
            : [],
        typeof prismaClient?.targetAllocation?.findMany === 'function'
            ? prismaClient.targetAllocation.findMany({ where: { scopeKey: { in: targetScopeKeys } } })
            : [],
        typeof prismaClient?.activity?.findMany === 'function'
            ? prismaClient.activity.findMany({
                  where: {
                      investmentId: { not: null },
                      ...(isRestricted
                          ? {
                                account: {
                                    ownerships: {
                                        some: { ownerId: { in: allowedOwnerList }, ownershipPercent: { gt: 0 } },
                                    },
                                },
                            }
                          : {}),
                  },
                  select: {
                      type: true,
                      quantity: true,
                      price: true,
                      date: true,
                      accountId: true,
                      investment: { select: { symbol: true } },
                  },
                  orderBy: { date: 'asc' },
              })
            : [],
        typeof prismaClient?.marketDataCache?.findMany === 'function'
            ? prismaClient.marketDataCache.findMany({
                  select: { symbol: true, price: true, exDividendDate: true },
              })
            : [],
    ]);

    const scopedActivities =
        isRestricted && scopeFilter?.accessibleAccountIds != null
            ? activities.filter((a: { accountId?: string | null }) =>
                  Boolean(a.accountId && scopeFilter.accessibleAccountIds!.has(a.accountId))
              )
            : activities;

    const cacheMap = new Map<string, { price: number; exDividendDate: Date | null }>();
    for (const c of cacheRows) {
        if (!c?.symbol) continue;
        cacheMap.set(String(c.symbol).toUpperCase(), {
            price: Number(c.price) || 0,
            exDividendDate: c.exDividendDate ? new Date(c.exDividendDate) : null,
        });
    }

    const qtyBySym = new Map<string, number>();
    const avgCostBySym = new Map<string, number>();
    const clearedCooldowns: NonNullable<SentinelDigestSnapshot['clearedCooldowns']> = [];
    for (const a of scopedActivities) {
        const sym = a?.investment?.symbol ? String(a.investment.symbol).toUpperCase() : '';
        if (!sym) continue;
        const t = String(a.type || '').toUpperCase();
        const q = Math.abs(Number(a.quantity) || 0);
        const p = Number(a.price) || 0;
        const prevQ = qtyBySym.get(sym) || 0;
        const prevCost = avgCostBySym.get(sym) || 0;
        if (t === 'STOCK_SPLIT' || t === 'SPLIT') {
            if (q > 0 && prevQ > 0) {
                qtyBySym.set(sym, prevQ * q);
                avgCostBySym.set(sym, prevCost / q);
            }
        } else if (t === 'BUY' || t === 'DRIP' || t === 'ADD' || t === 'TRANSFER_IN' || t === 'DEPOSIT') {
            const nextQ = prevQ + q;
            avgCostBySym.set(sym, nextQ > 0 ? (prevQ * prevCost + q * p) / nextQ : p);
            qtyBySym.set(sym, nextQ);
        } else if (t === 'SELL' || t === 'REMOVE' || t === 'TRANSFER_OUT') {
            const isLoss = p < prevCost - 0.01;
            const dateKey = a.date instanceof Date ? a.date.toISOString().slice(0, 10) : String(a.date).slice(0, 10);
            if (isLoss && dateKey) {
                const daysAgo = -daysFromNow(dateKey);
                if (daysAgo >= 31 && daysAgo <= 35) {
                    const cleared = new Date(Date.parse(`${dateKey}T00:00:00.000Z`) + 31 * 86_400_000)
                        .toISOString()
                        .slice(0, 10);
                    clearedCooldowns.push({ symbol: sym, lossSaleDate: dateKey, clearedDate: cleared });
                }
            }
            qtyBySym.set(sym, Math.max(0, prevQ - q));
        }
    }

    let totalPortfolioVal = 0;
    const valBySym = new Map<string, number>();
    const upcomingExDividends: NonNullable<SentinelDigestSnapshot['upcomingExDividends']> = [];
    for (const [sym, q] of qtyBySym.entries()) {
        if (q <= 1e-5) continue;
        const cached = cacheMap.get(sym);
        if (cached && cached.price > 0) {
            const val = q * cached.price;
            valBySym.set(sym, val);
            totalPortfolioVal += val;
        }
        if (cached?.exDividendDate && !Number.isNaN(cached.exDividendDate.getTime())) {
            const exKey = cached.exDividendDate.toISOString().slice(0, 10);
            const daysLeft = daysFromNow(exKey);
            if (daysLeft >= 0 && daysLeft <= 14) {
                upcomingExDividends.push({ symbol: sym, exDividendDate: exKey, daysLeft });
            }
        }
    }
    const driftBreaches: NonNullable<SentinelDigestSnapshot['driftBreaches']> = [];
    if (totalPortfolioVal > 0 && targets.length > 0) {
        for (const tgt of targets) {
            const sym = String(tgt.symbol).toUpperCase();
            const targetPct = Number(tgt.targetPercentage) || 0;
            const currentPct = ((valBySym.get(sym) || 0) / totalPortfolioVal) * 100;
            const driftPct = currentPct - targetPct;
            if (Math.abs(driftPct) >= 0.5) {
                driftBreaches.push({ symbol: sym, currentPct, targetPct, driftPct });
            }
        }
        driftBreaches.sort((a, b) => Math.abs(b.driftPct) - Math.abs(a.driftPct));
    }

    const upcomingVests: SentinelDigestSnapshot['upcomingVests'] = [];
    for (const g of grants) {
        const sched = Array.isArray(g.vestSchedule) ? g.vestSchedule : [];
        for (const t of sched) {
            if (!t || (t.status !== 'UNVESTED' && t.status !== 'VESTED')) continue;
            const vd = typeof t.vestDate === 'string' ? t.vestDate.slice(0, 10) : '';
            if (!vd) continue;
            const d = daysFromNow(vd);
            if (d >= 0 && d <= 45) {
                upcomingVests.push({
                    symbol: String(g.symbol).toUpperCase(),
                    grantName: String(g.grantName),
                    vestDate: vd,
                    shares: Number(t.shares) || 0,
                });
            }
        }
    }
    upcomingVests.sort((a, b) => a.vestDate.localeCompare(b.vestDate));

    const upcomingMaturities: SentinelDigestSnapshot['upcomingMaturities'] = [];
    for (const fi of fixedIncome) {
        const matKey = fi.maturityDate instanceof Date ? fi.maturityDate.toISOString().slice(0, 10) : String(fi.maturityDate).slice(0, 10);
        const daysLeft = daysFromNow(matKey);
        if (daysLeft >= 0 && daysLeft <= 60) {
            upcomingMaturities.push({
                name: String(fi.name),
                issuer: String(fi.issuer),
                maturityDate: matKey,
                daysLeft,
                amount: Number(fi.principal) || 0,
                currency: String(fi.currency || 'CAD').toUpperCase(),
            });
        }
    }
    upcomingMaturities.sort((a, b) => a.daysLeft - b.daysLeft);

    const expiringOptions: SentinelDigestSnapshot['expiringOptions'] = [];
    for (const opt of options) {
        const expKey = opt.expiryDate instanceof Date ? opt.expiryDate.toISOString().slice(0, 10) : String(opt.expiryDate).slice(0, 10);
        const dte = daysFromNow(expKey);
        if (dte >= 0 && dte <= 30) {
            expiringOptions.push({
                symbol: String(opt.underlyingSymbol).toUpperCase(),
                optionType: String(opt.optionType).toUpperCase(),
                side: String(opt.side).toUpperCase(),
                strikePrice: Number(opt.strikePrice) || 0,
                expiryDate: expKey,
                dte,
            });
        }
    }
    expiringOptions.sort((a, b) => a.dte - b.dte);

    return {
        currency: 'CAD',
        asOfDate: asOfKey,
        upcomingVests,
        upcomingMaturities,
        expiringOptions,
        contributionDeadlines: getUpcomingContributionDeadlines(asOfDate),
        driftBreaches,
        clearedCooldowns,
        upcomingExDividends,
        openGrantCount: grants.length,
        activeFixedIncomeCount: fixedIncome.length,
        openOptionCount: options.length,
    };
}

/**
 * Orchestrates scheduled Sentinel evaluation with dedupeKey checks and encrypted channel dispatch.
 */
export async function runSentinelEvaluation(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaClient: any,
    options?: { ruleTypes?: SentinelRuleType[]; now?: Date }
): Promise<{ evaluated: number; dispatched: number; skippedDuplicates: number }> {
    const now = options?.now ?? new Date();
    await ensureDefaultSentinelRules(prismaClient);

    const [rules, channels, snapshot] = await Promise.all([
        prismaClient.sentinelRule.findMany({
            where: {
                isEnabled: true,
                ...(options?.ruleTypes ? { ruleType: { in: options.ruleTypes } } : {}),
            },
        }),
        prismaClient.sentinelChannel.findMany({ where: { isEnabled: true } }),
        loadSentinelDigestSnapshot(prismaClient, now),
    ]);

    if (rules.length === 0 || channels.length === 0) {
        return { evaluated: rules.length, dispatched: 0, skippedDuplicates: 0 };
    }

    const messages = evaluateSentinelRules(
        snapshot,
        rules.map((r: { ruleType: string; isEnabled: boolean; paramsJson: unknown }) => ({
            ruleType: r.ruleType as SentinelRuleType,
            isEnabled: Boolean(r.isEnabled),
            paramsJson: (r.paramsJson && typeof r.paramsJson === 'object' ? r.paramsJson : {}) as Record<string, unknown>,
        }))
    );

    let dispatched = 0;
    let skippedDuplicates = 0;

    for (const msg of messages) {
        const existing = await prismaClient.sentinelEventLog.findUnique({
            where: { dedupeKey: msg.dedupeKey },
            select: { id: true },
        });
        if (existing) {
            skippedDuplicates += 1;
            continue;
        }

        let firstStatus: 'SENT' | 'FAILED' | 'SKIPPED_DEMO' = isDemoMode() ? 'SKIPPED_DEMO' : 'FAILED';
        let firstChannelId: string | null = null;
        let firstErr: string | null = null;

        for (const ch of channels) {
            firstChannelId = firstChannelId ?? ch.id;
            let cfg: SentinelChannelConfig;
            try {
                cfg = decryptChannelConfig(ch);
            } catch (err) {
                firstErr = err instanceof Error ? err.message : 'Failed to decrypt channel config.';
                continue;
            }
            const res = await dispatchSentinelMessage(ch.channelType as SentinelChannelType, cfg, msg);
            if (res.status === 'SENT' || res.status === 'SKIPPED_DEMO') {
                firstStatus = res.status;
                firstErr = null;
            } else if (firstStatus !== 'SENT') {
                firstStatus = 'FAILED';
                firstErr = res.errorMessage;
            }
        }

        await prismaClient.sentinelEventLog.create({
            data: {
                ruleType: msg.ruleType,
                channelId: firstChannelId,
                dedupeKey: msg.dedupeKey,
                title: msg.title,
                summary: msg.summary,
                status: firstStatus,
                errorMessage: firstErr,
            },
        });
        dispatched += 1;
    }

    const ruleIds = rules.map((r: { id: string }) => r.id);
    if (ruleIds.length > 0) {
        await prismaClient.sentinelRule.updateMany({
            where: { id: { in: ruleIds } },
            data: { lastEvaluatedAt: now },
        });
    }

    return { evaluated: rules.length, dispatched, skippedDuplicates };
}
