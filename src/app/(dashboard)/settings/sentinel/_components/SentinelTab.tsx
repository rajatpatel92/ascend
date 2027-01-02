'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MdAdd, MdClose, MdDeleteOutline, MdSend } from 'react-icons/md';
import styles from '../page.module.css';

type ChannelType = 'NTFY' | 'TELEGRAM' | 'DISCORD' | 'SLACK' | 'SMTP';

interface SentinelChannelItem {
    id: string;
    name: string;
    channelType: ChannelType;
    isEnabled: boolean;
    masked: {
        endpointHint: string;
        lastFour: string;
        topic?: string;
        host?: string;
        port?: number;
        from?: string;
        to?: string;
        hasAuthToken?: boolean;
    };
    lastTestAt: string | null;
    lastTestStatus: string | null;
    createdAt: string;
    updatedAt: string;
}

interface SentinelRuleItem {
    id: string;
    ruleType: string;
    label: string;
    description: string;
    isEnabled: boolean;
    ownerId: string | null;
    owner: { id: string; name: string } | null;
    paramsJson: Record<string, unknown> | null;
    lastEvaluatedAt: string | null;
    updatedAt: string;
}

interface SentinelLogItem {
    id: string;
    ruleType: string;
    channelId: string | null;
    channel: { id: string; name: string; channelType: string } | null;
    dedupeKey: string;
    title: string;
    summary: string;
    status: 'SENT' | 'FAILED' | 'SKIPPED_DEMO';
    errorMessage: string | null;
    createdAt: string;
}

interface DigestPreview {
    title: string;
    summary: string;
    dedupeKey: string;
}

const DIALOG_CLOSEDBY_ATTR = { closedby: 'any' } as Record<string, string>;

function attachDialogLightDismiss(dialog: HTMLDialogElement | null): (() => void) | undefined {
    if (!dialog || typeof HTMLDialogElement === 'undefined') return undefined;
    if ('closedBy' in HTMLDialogElement.prototype) return undefined;
    const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const down = (e: PointerEvent) => { pressedOutside = isOutside(e); };
    const up = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) dialog.close();
        pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', down);
    dialog.addEventListener('pointerup', up);
    return () => {
        dialog.removeEventListener('pointerdown', down);
        dialog.removeEventListener('pointerup', up);
    };
}

function getNumericParamKey(params: Record<string, unknown> | null): { key: string; label: string; value: number } | null {
    if (!params) return null;
    const candidates: Array<{ key: string; label: string }> = [
        { key: 'driftPct', label: 'Band ±%' },
        { key: 'thresholdPct', label: '±%' },
        { key: 'leadDays', label: 'Lead (d)' },
        { key: 'daysBefore', label: 'Lead (d)' },
        { key: 'cooldownDays', label: 'Cooldown (d)' },
    ];
    for (const c of candidates) {
        const raw = params[c.key];
        if (typeof raw === 'number' && Number.isFinite(raw)) {
            return { key: c.key, label: c.label, value: raw };
        }
    }
    return null;
}

export default function SentinelTab() {
    const [channels, setChannels] = useState<SentinelChannelItem[]>([]);
    const [rules, setRules] = useState<SentinelRuleItem[]>([]);
    const [logs, setLogs] = useState<SentinelLogItem[]>([]);
    const [digest, setDigest] = useState<DigestPreview | null>(null);
    const [demoMode, setDemoMode] = useState(false);

    const [isLoading, setIsLoading] = useState(true);
    const [errorBanner, setErrorBanner] = useState<string | null>(null);
    const [statusBanner, setStatusBanner] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null);
    const [testingId, setTestingId] = useState<string | null>(null);
    const [refreshTick, setRefreshTick] = useState(0);
    const hasLoadedRef = useRef(false);

    // Add Channel Dialog
    const addDialogRef = useRef<HTMLDialogElement>(null);
    const [chanType, setChanType] = useState<ChannelType>('NTFY');
    const [chanName, setChanName] = useState('');
    const [serverUrl, setServerUrl] = useState('');
    const [topic, setTopic] = useState('');
    const [authToken, setAuthToken] = useState('');
    const [botToken, setBotToken] = useState('');
    const [chatId, setChatId] = useState('');
    const [webhookUrl, setWebhookUrl] = useState('');
    const [smtpHost, setSmtpHost] = useState('');
    const [smtpPort, setSmtpPort] = useState('465');
    const [smtpSecure, setSmtpSecure] = useState(true);
    const [smtpUser, setSmtpUser] = useState('');
    const [smtpPass, setSmtpPass] = useState('');
    const [smtpFrom, setSmtpFrom] = useState('');
    const [smtpTo, setSmtpTo] = useState('');
    const [formError, setFormError] = useState<string | null>(null);
    const [isSavingChannel, setIsSavingChannel] = useState(false);

    // Delete Channel Dialog
    const deleteDialogRef = useRef<HTMLDialogElement>(null);
    const [deletingChannel, setDeletingChannel] = useState<SentinelChannelItem | null>(null);
    const [isDeleting, setIsDeleting] = useState(false);

    useEffect(() => {
        const cleanups = [
            attachDialogLightDismiss(addDialogRef.current),
            attachDialogLightDismiss(deleteDialogRef.current),
        ];
        return () => cleanups.forEach((fn) => fn?.());
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            if (!hasLoadedRef.current) setIsLoading(true);
            setErrorBanner(null);
            try {
                const [chRes, rRes, lRes] = await Promise.all([
                    fetch('/api/settings/sentinel/channels', { signal: controller.signal, cache: 'no-store' }),
                    fetch('/api/settings/sentinel/rules', { signal: controller.signal, cache: 'no-store' }),
                    fetch('/api/settings/sentinel/logs', { signal: controller.signal, cache: 'no-store' }),
                ]);
                if (controller.signal.aborted) return;

                if (chRes.status === 403 || rRes.status === 403 || lRes.status === 403) {
                    throw new Error('Administrator privileges are required to configure Sentinel alerts.');
                }

                const [chJson, rJson, lJson] = await Promise.all([
                    chRes.json().catch(() => ({})),
                    rRes.json().catch(() => ({})),
                    lRes.json().catch(() => ({})),
                ]);

                if (!chRes.ok) throw new Error(chJson.error || `Failed to load channels (HTTP ${chRes.status})`);
                if (!rRes.ok) throw new Error(rJson.error || `Failed to load rules (HTTP ${rRes.status})`);
                if (!lRes.ok) throw new Error(lJson.error || `Failed to load dispatch logs (HTTP ${lRes.status})`);

                hasLoadedRef.current = true;
                setChannels(Array.isArray(chJson.channels) ? chJson.channels : []);
                setDemoMode(Boolean(chJson.demoMode));
                setRules(Array.isArray(rJson.rules) ? rJson.rules : []);
                setLogs(Array.isArray(lJson.logs) ? lJson.logs : []);
                setDigest(lJson.weeklyDigestPreview || null);
            } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                setErrorBanner(err instanceof Error ? err.message : 'Unable to load Sentinel configuration.');
            } finally {
                if (!controller.signal.aborted) setIsLoading(false);
            }
        };
        void run();
        return () => controller.abort();
    }, [refreshTick]);

    const handleToggleChannel = async (ch: SentinelChannelItem, nextEnabled: boolean) => {
        try {
            const res = await fetch(`/api/settings/sentinel/channels/${encodeURIComponent(ch.id)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ isEnabled: nextEnabled }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body.error || `Update failed (HTTP ${res.status})`);
            setChannels((prev) => prev.map((c) => (c.id === ch.id ? (body as SentinelChannelItem) : c)));
        } catch (err) {
            setStatusBanner({ tone: 'error', text: err instanceof Error ? err.message : 'Unable to update channel.' });
        }
    };

    const handleTestPing = async (ch: SentinelChannelItem) => {
        setTestingId(ch.id);
        setStatusBanner(null);
        try {
            const res = await fetch(`/api/settings/sentinel/channels/${encodeURIComponent(ch.id)}/test`, {
                method: 'POST',
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body.error || `Test ping failed (HTTP ${res.status})`);
            setStatusBanner({
                tone: body.status === 'SENT' ? 'success' : body.status === 'SKIPPED_DEMO' ? 'warning' : 'error',
                text:
                    body.status === 'SKIPPED_DEMO'
                        ? `Demo mode active: logged SKIPPED_DEMO preview ping for "${ch.name}" (zero network egress).`
                        : body.status === 'SENT'
                          ? `Test ping delivered to "${ch.name}".`
                          : `Test ping failed for "${ch.name}": ${body.errorMessage || 'Unknown error'}.`,
            });
            setRefreshTick((t) => t + 1);
        } catch (err) {
            setStatusBanner({ tone: 'error', text: err instanceof Error ? err.message : 'Unable to send test ping.' });
        } finally {
            setTestingId(null);
        }
    };

    const handleSaveChannel = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setIsSavingChannel(true);
        setFormError(null);
        try {
            const config: Record<string, unknown> = {};
            if (chanType === 'NTFY') {
                config.serverUrl = serverUrl.trim();
                config.topic = topic.trim();
                if (authToken.trim()) config.authToken = authToken.trim();
            } else if (chanType === 'TELEGRAM') {
                config.botToken = botToken.trim();
                config.chatId = chatId.trim();
            } else if (chanType === 'DISCORD' || chanType === 'SLACK') {
                config.webhookUrl = webhookUrl.trim();
            } else {
                config.host = smtpHost.trim();
                config.port = Number(smtpPort) || 465;
                config.secure = smtpSecure;
                config.username = smtpUser.trim();
                config.password = smtpPass;
                config.from = smtpFrom.trim();
                config.to = smtpTo.trim();
            }

            const res = await fetch('/api/settings/sentinel/channels', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: chanName.trim(),
                    channelType: chanType,
                    isEnabled: true,
                    config,
                }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body.error || `Failed to add channel (HTTP ${res.status})`);

            addDialogRef.current?.close();
            setChanName('');
            setServerUrl('');
            setTopic('');
            setAuthToken('');
            setBotToken('');
            setChatId('');
            setWebhookUrl('');
            setSmtpHost('');
            setSmtpUser('');
            setSmtpPass('');
            setSmtpFrom('');
            setSmtpTo('');
            setStatusBanner({ tone: 'success', text: `Encrypted and saved ${chanType} channel "${body.name || chanName}".` });
            setRefreshTick((t) => t + 1);
        } catch (err) {
            setFormError(err instanceof Error ? err.message : 'Unable to save channel.');
        } finally {
            setIsSavingChannel(false);
        }
    };

    const handleConfirmDeleteChannel = async () => {
        if (!deletingChannel) return;
        setIsDeleting(true);
        try {
            const res = await fetch(`/api/settings/sentinel/channels/${encodeURIComponent(deletingChannel.id)}`, {
                method: 'DELETE',
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body.error || `Delete failed (HTTP ${res.status})`);
            deleteDialogRef.current?.close();
            setStatusBanner({ tone: 'success', text: `Removed channel "${deletingChannel.name}".` });
            setDeletingChannel(null);
            setRefreshTick((t) => t + 1);
        } catch (err) {
            setStatusBanner({ tone: 'error', text: err instanceof Error ? err.message : 'Unable to delete channel.' });
            deleteDialogRef.current?.close();
        } finally {
            setIsDeleting(false);
        }
    };

    const handlePatchRule = async (
        rule: SentinelRuleItem,
        patch: { isEnabled?: boolean; paramsJson?: Record<string, unknown> }
    ): Promise<boolean> => {
        try {
            const res = await fetch('/api/settings/sentinel/rules', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: rule.id, ...patch }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body.error || `Rule update failed (HTTP ${res.status})`);
            setRules((prev) => prev.map((r) => (r.id === rule.id ? (body as SentinelRuleItem) : r)));
            return true;
        } catch (err) {
            setStatusBanner({ tone: 'error', text: err instanceof Error ? err.message : 'Unable to update rule.' });
            return false;
        }
    };

    return (
        <div className={styles.stack}>
            {/* Zero-Cloud Privacy Notice */}
            <div className={styles.noticeCard}>
                <div>
                    <div className={styles.channelName}>Zero-Cloud Self-Hosted Notification Dispatcher</div>
                    <div className={styles.cardSub}>
                        Credentials are encrypted at rest with <code className={styles.inlineCode}>AES-256-GCM</code>. Link-local metadata IPs are always blocked; private LAN hosts (for local <code className={styles.inlineCode}>ntfy.sh</code>) require <code className={styles.inlineCode}>SENTINEL_ALLOW_PRIVATE_URLS=true</code>.
                        {demoMode ? ' Demo mode logs SKIPPED_DEMO with zero outbound network traffic.' : ''}
                    </div>
                </div>
                <button type="button" className={styles.primaryBtn} onClick={() => addDialogRef.current?.showModal()}>
                    <MdAdd size={17} aria-hidden="true" />
                    Add Channel
                </button>
            </div>

            {errorBanner && (
                <div role="alert" className={`${styles.banner} ${styles.bannerError}`}>
                    <span>{errorBanner}</span>
                </div>
            )}

            {statusBanner && (
                <div
                    role="status"
                    className={`${styles.banner} ${
                        statusBanner.tone === 'success'
                            ? styles.bannerSuccess
                            : statusBanner.tone === 'warning'
                              ? styles.bannerWarning
                              : styles.bannerError
                    }`}
                >
                    <span>{statusBanner.text}</span>
                    <button
                        type="button"
                        className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                        onClick={() => setStatusBanner(null)}
                    >
                        Dismiss
                    </button>
                </div>
            )}

            {/* Channel Cards Grid */}
            <section className={styles.channelsGrid} aria-label="Configured notification channels">
                {isLoading ? (
                    <div className={styles.channelCard}>
                        <div className={styles.cardSub}>Loading channels…</div>
                    </div>
                ) : channels.length === 0 ? (
                    <div className={styles.channelCard} style={{ gridColumn: '1 / -1' }}>
                        <div className={styles.emptyState}>
                            No notification channels configured yet. Click <strong>+ Add Channel</strong> to connect ntfy.sh, Telegram, Discord, Slack, or SMTP.
                        </div>
                    </div>
                ) : (
                    channels.map((ch) => (
                        <article key={ch.id} className={styles.channelCard}>
                            <div className={styles.channelTop}>
                                <div style={{ minWidth: 0 }}>
                                    <div className={styles.channelName}>{ch.name}</div>
                                    <div className={styles.channelMeta} title={ch.masked.endpointHint}>
                                        {ch.channelType} · {ch.masked.endpointHint || `••••${ch.masked.lastFour}`}
                                    </div>
                                </div>
                                <input
                                    type="checkbox"
                                    className={styles.checkbox}
                                    checked={ch.isEnabled}
                                    aria-label={`Enable ${ch.name}`}
                                    onChange={(e) => handleToggleChannel(ch, e.target.checked)}
                                />
                            </div>
                            <div className={styles.channelFooter}>
                                <span
                                    className={`${styles.badge} ${
                                        ch.lastTestStatus === 'SENT'
                                            ? styles.badgeSuccess
                                            : ch.lastTestStatus === 'SKIPPED_DEMO'
                                              ? styles.badgeWarning
                                              : ch.lastTestStatus === 'FAILED'
                                                ? styles.badgeDanger
                                                : styles.badgePrimary
                                    }`}
                                >
                                    {ch.lastTestStatus === 'SKIPPED_DEMO'
                                        ? 'AES-256-GCM · Demo'
                                        : ch.lastTestStatus === 'SENT'
                                          ? 'AES-256-GCM · OK'
                                          : ch.lastTestStatus === 'FAILED'
                                            ? 'AES-256-GCM · Failed'
                                            : 'AES-256-GCM'}
                                </span>
                                <div style={{ display: 'inline-flex', gap: '0.35rem' }}>
                                    <button
                                        type="button"
                                        className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                        disabled={testingId === ch.id}
                                        onClick={() => handleTestPing(ch)}
                                    >
                                        <MdSend size={13} aria-hidden="true" />
                                        {testingId === ch.id ? 'Sending…' : 'Send Test Ping'}
                                    </button>
                                    <button
                                        type="button"
                                        className={`${styles.dangerBtn} ${styles.compactBtn}`}
                                        aria-label={`Delete ${ch.name}`}
                                        onClick={() => {
                                            setDeletingChannel(ch);
                                            deleteDialogRef.current?.showModal();
                                        }}
                                    >
                                        <MdDeleteOutline size={15} aria-hidden="true" />
                                    </button>
                                </div>
                            </div>
                        </article>
                    ))
                )}
            </section>

            {/* 8 Proactive Alert Rules */}
            <section className={styles.card}>
                <div className={styles.cardHeader}>
                    <div>
                        <h2 className={styles.cardTitle}>Proactive Alert Rules ({rules.length} Triggers)</h2>
                        <p className={styles.cardSub}>
                            Evaluated inside Ascend&apos;s in-process scheduler with deduplication cooldowns and zero network egress in DEMO_MODE.
                        </p>
                    </div>
                </div>
                <div className={styles.rulesGrid}>
                    {rules.map((r) => {
                        const numParam = getNumericParamKey(r.paramsJson);
                        return (
                            <div key={r.id} className={styles.ruleCard}>
                                <label className={styles.ruleToggleLabel}>
                                    <input
                                        type="checkbox"
                                        className={styles.checkbox}
                                        checked={r.isEnabled}
                                        onChange={(e) => handlePatchRule(r, { isEnabled: e.target.checked })}
                                    />
                                    <span>
                                        <div>{r.label}</div>
                                        <div className={styles.cardSub}>{r.description}</div>
                                    </span>
                                </label>
                                {numParam && (
                                    <label className={styles.ruleParamGroup}>
                                        <span>{numParam.label}</span>
                                        <input
                                            key={`${r.id}-${numParam.value}`}
                                            type="number"
                                            className={styles.miniInput}
                                            defaultValue={numParam.value}
                                            min={0}
                                            step="any"
                                            onBlur={(e) => {
                                                const inputEl = e.currentTarget;
                                                const nextVal = Number(inputEl.value);
                                                if (Number.isFinite(nextVal) && nextVal !== numParam.value) {
                                                    void handlePatchRule(r, {
                                                        paramsJson: { ...(r.paramsJson || {}), [numParam.key]: nextVal },
                                                    }).then((ok) => {
                                                        if (!ok) inputEl.value = String(numParam.value);
                                                    });
                                                }
                                            }}
                                        />
                                    </label>
                                )}
                            </div>
                        );
                    })}
                </div>
            </section>

            {/* Weekly Digest Preview + Dispatch Audit Log */}
            <section className={styles.splitGrid}>
                <article className={styles.card}>
                    <div className={styles.cardHeader}>
                        <h2 className={styles.cardTitle}>Weekly Executive Digest Preview</h2>
                        <span className={`${styles.badge} ${styles.badgePrimary}`}>Sundays 09:00</span>
                    </div>
                    {digest ? (
                        <>
                            <div className={styles.channelName}>{digest.title}</div>
                            <pre className={styles.digestPreview}>{digest.summary}</pre>
                        </>
                    ) : (
                        <div className={styles.emptyState}>Digest preview unavailable.</div>
                    )}
                </article>

                <article className={styles.tableCard}>
                    <div className={styles.tableHeader}>
                        <h2 className={styles.cardTitle}>Recent Dispatch Audit Log</h2>
                        <p className={styles.cardSub}>
                            Click <strong>Send Test Ping</strong> on any channel card above to append a live entry.
                        </p>
                    </div>
                    <div tabIndex={0} role="region" aria-label="Sentinel dispatch audit log" className={styles.tableScroll}>
                        <table className={styles.table}>
                            <thead>
                                <tr>
                                    <th scope="col">Event</th>
                                    <th scope="col">Channel</th>
                                    <th scope="col">Time</th>
                                    <th scope="col" className={styles.numRight}>Status</th>
                                </tr>
                            </thead>
                            <tbody>
                                {logs.length === 0 ? (
                                    <tr>
                                        <td colSpan={4} className={styles.emptyState}>
                                            No Sentinel dispatch events logged yet.
                                        </td>
                                    </tr>
                                ) : (
                                    logs.map((l) => (
                                        <tr key={l.id}>
                                            <td>
                                                <strong>{l.title}</strong>
                                                {l.errorMessage && (
                                                    <div className={styles.cardSub}>{l.errorMessage}</div>
                                                )}
                                            </td>
                                            <td>{l.channel ? `${l.channel.name} (${l.channel.channelType})` : '—'}</td>
                                            <td>{new Date(l.createdAt).toLocaleString()}</td>
                                            <td className={styles.numRight}>
                                                <span
                                                    className={`${styles.badge} ${
                                                        l.status === 'SENT'
                                                            ? styles.badgeSuccess
                                                            : l.status === 'SKIPPED_DEMO'
                                                              ? styles.badgeWarning
                                                              : styles.badgeDanger
                                                    }`}
                                                >
                                                    {l.status}
                                                </span>
                                            </td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>
                </article>
            </section>

            {/* Add Channel Native Modal */}
            <dialog
                ref={addDialogRef}
                aria-labelledby="sentinel-chan-title"
                className={styles.dialog}
                {...DIALOG_CLOSEDBY_ATTR}
                onClose={() => {
                    if (addDialogRef.current) addDialogRef.current.returnValue = '';
                }}
            >
                <form className={styles.dialogInner} onSubmit={handleSaveChannel}>
                    <div className={styles.dialogHeader}>
                        <div>
                            <h1 id="sentinel-chan-title" className={styles.dialogTitle}>
                                Add Notification Channel
                            </h1>
                            <p className={styles.dialogSubtitle}>
                                Credentials are encrypted with AES-256-GCM before storage.
                            </p>
                        </div>
                        <button
                            type="button"
                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                            onClick={() => addDialogRef.current?.close()}
                            aria-label="Close channel dialog"
                        >
                            <MdClose size={16} aria-hidden="true" />
                        </button>
                    </div>

                    {formError && (
                        <div role="alert" className={`${styles.banner} ${styles.bannerError}`}>
                            {formError}
                        </div>
                    )}

                    <label className={styles.fieldGroup}>
                        <span>Channel Type</span>
                        <select
                            className={styles.select}
                            value={chanType}
                            onChange={(e) => setChanType(e.target.value as ChannelType)}
                        >
                            <option value="NTFY">ntfy.sh (Self-Hosted)</option>
                            <option value="TELEGRAM">Telegram Bot</option>
                            <option value="DISCORD">Discord Webhook</option>
                            <option value="SLACK">Slack Webhook</option>
                            <option value="SMTP">SMTP Email</option>
                        </select>
                    </label>

                    <label className={styles.fieldGroup}>
                        <span>Label</span>
                        <input
                            type="text"
                            className={styles.input}
                            required
                            autoFocus
                            placeholder="e.g. HomeLab ntfy Server"
                            value={chanName}
                            onChange={(e) => setChanName(e.target.value)}
                        />
                    </label>

                    {chanType === 'NTFY' && (
                        <>
                            <label className={styles.fieldGroup}>
                                <span>Server URL</span>
                                <input
                                    type="url"
                                    className={styles.input}
                                    required
                                    placeholder="https://ntfy.sh"
                                    value={serverUrl}
                                    onChange={(e) => setServerUrl(e.target.value)}
                                />
                            </label>
                            <label className={styles.fieldGroup}>
                                <span>Topic</span>
                                <input
                                    type="text"
                                    className={styles.input}
                                    required
                                    placeholder="ascend-portfolio-alerts"
                                    value={topic}
                                    onChange={(e) => setTopic(e.target.value)}
                                />
                            </label>
                            <label className={styles.fieldGroup}>
                                <span>Bearer Token (Optional)</span>
                                <input
                                    type="password"
                                    className={styles.input}
                                    autoComplete="off"
                                    value={authToken}
                                    onChange={(e) => setAuthToken(e.target.value)}
                                />
                            </label>
                        </>
                    )}

                    {chanType === 'TELEGRAM' && (
                        <>
                            <label className={styles.fieldGroup}>
                                <span>Bot Token</span>
                                <input
                                    type="password"
                                    className={styles.input}
                                    required
                                    autoComplete="off"
                                    value={botToken}
                                    onChange={(e) => setBotToken(e.target.value)}
                                />
                            </label>
                            <label className={styles.fieldGroup}>
                                <span>Chat ID</span>
                                <input
                                    type="text"
                                    className={styles.input}
                                    required
                                    value={chatId}
                                    onChange={(e) => setChatId(e.target.value)}
                                />
                            </label>
                        </>
                    )}

                    {(chanType === 'DISCORD' || chanType === 'SLACK') && (
                        <label className={styles.fieldGroup}>
                            <span>Webhook URL</span>
                            <input
                                type="url"
                                className={styles.input}
                                required
                                placeholder="https://discord.com/api/webhooks/..."
                                value={webhookUrl}
                                onChange={(e) => setWebhookUrl(e.target.value)}
                            />
                        </label>
                    )}

                    {chanType === 'SMTP' && (
                        <>
                            <label className={styles.fieldGroup}>
                                <span>SMTP Host</span>
                                <input type="text" className={styles.input} required value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} />
                            </label>
                            <label className={styles.fieldGroup}>
                                <span>SMTP Port</span>
                                <input type="number" className={styles.input} required value={smtpPort} onChange={(e) => setSmtpPort(e.target.value)} />
                            </label>
                            <label className={styles.ownerChip}>
                                <input type="checkbox" className={styles.checkbox} checked={smtpSecure} onChange={(e) => setSmtpSecure(e.target.checked)} />
                                <span>Use TLS / SMTPS</span>
                            </label>
                            <label className={styles.fieldGroup}>
                                <span>Username</span>
                                <input type="text" className={styles.input} autoComplete="off" value={smtpUser} onChange={(e) => setSmtpUser(e.target.value)} />
                            </label>
                            <label className={styles.fieldGroup}>
                                <span>Password</span>
                                <input type="password" className={styles.input} autoComplete="off" value={smtpPass} onChange={(e) => setSmtpPass(e.target.value)} />
                            </label>
                            <label className={styles.fieldGroup}>
                                <span>From Email</span>
                                <input type="email" className={styles.input} required value={smtpFrom} onChange={(e) => setSmtpFrom(e.target.value)} />
                            </label>
                            <label className={styles.fieldGroup}>
                                <span>To Email</span>
                                <input type="email" className={styles.input} required value={smtpTo} onChange={(e) => setSmtpTo(e.target.value)} />
                            </label>
                        </>
                    )}

                    <div className={styles.dialogFooter}>
                        <button type="button" className={styles.secondaryBtn} onClick={() => addDialogRef.current?.close()}>
                            Cancel
                        </button>
                        <button type="submit" className={styles.primaryBtn} disabled={isSavingChannel}>
                            {isSavingChannel ? 'Saving…' : 'Save Channel'}
                        </button>
                    </div>
                </form>
            </dialog>

            {/* Delete Channel Confirmation Modal */}
            <dialog
                ref={deleteDialogRef}
                aria-labelledby="sentinel-del-title"
                className={styles.dialog}
                {...DIALOG_CLOSEDBY_ATTR}
                onClose={() => {
                    if (deleteDialogRef.current) deleteDialogRef.current.returnValue = '';
                }}
            >
                <div className={styles.dialogInner}>
                    <div className={styles.dialogHeader}>
                        <div>
                            <h1 id="sentinel-del-title" className={styles.dialogTitle}>
                                Remove Notification Channel?
                            </h1>
                            <p className={styles.dialogSubtitle}>
                                {deletingChannel ? `"${deletingChannel.name}" will stop receiving alerts.` : ''}
                            </p>
                        </div>
                    </div>
                    <div className={styles.dialogFooter}>
                        <button type="button" autoFocus className={styles.secondaryBtn} onClick={() => deleteDialogRef.current?.close()}>
                            Cancel
                        </button>
                        <button type="button" className={styles.dangerBtn} disabled={isDeleting} onClick={handleConfirmDeleteChannel}>
                            {isDeleting ? 'Deleting…' : 'Delete Channel'}
                        </button>
                    </div>
                </div>
            </dialog>
        </div>
    );
}
