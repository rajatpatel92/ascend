'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { MdAdd, MdClose, MdContentCopy } from 'react-icons/md';
import styles from '../page.module.css';

interface ApiKeyItem {
    id: string;
    name: string;
    tokenPrefix: string;
    tokenLastFour: string;
    scope: 'READ' | 'WRITE';
    allowedOwnerIds: string[] | null;
    lastUsedAt: string | null;
    expiresAt: string | null;
    revokedAt: string | null;
    createdAt: string;
}

interface OwnerOption {
    id: string;
    name: string;
    taxJurisdiction: string;
}

interface McpToolCatalogItem {
    name: string;
    scope: 'READ' | 'WRITE';
    category: string;
    description: string;
    inputSchema: Record<string, unknown>;
    examplePrompt: string;
    sampleResponse: unknown;
}

type ClientSnippetTab = 'claude' | 'antigravity' | 'ollama';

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

export default function McpKeysTab() {
    const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>([]);
    const [owners, setOwners] = useState<OwnerOption[]>([]);
    const [toolCatalog, setToolCatalog] = useState<McpToolCatalogItem[]>([]);
    const [demoMode, setDemoMode] = useState(false);
    const [mcpEndpoint, setMcpEndpoint] = useState('/api/mcp');

    const [selectedToolIdx, setSelectedToolIdx] = useState(0);
    const [clientTab, setClientTab] = useState<ClientSnippetTab>('claude');
    const [isLoading, setIsLoading] = useState(true);
    const [errorBanner, setErrorBanner] = useState<string | null>(null);
    const [statusBanner, setStatusBanner] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
    const [refreshTick, setRefreshTick] = useState(0);
    const hasLoadedRef = useRef(false);

    // Generate Key Modal
    const keyDialogRef = useRef<HTMLDialogElement>(null);
    const [keyName, setKeyName] = useState('');
    const [keyScope, setKeyScope] = useState<'READ' | 'WRITE'>('READ');
    const [selectedOwners, setSelectedOwners] = useState<string[]>([]);
    const [expiresInDays, setExpiresInDays] = useState('');
    const [createdToken, setCreatedToken] = useState<string | null>(null);
    const [keyFormError, setKeyFormError] = useState<string | null>(null);
    const [isGenerating, setIsGenerating] = useState(false);
    const [copiedToken, setCopiedToken] = useState(false);
    const [copiedSnippet, setCopiedSnippet] = useState(false);

    // Revoke Modal
    const revokeDialogRef = useRef<HTMLDialogElement>(null);
    const [revokingKey, setRevokingKey] = useState<ApiKeyItem | null>(null);
    const [isRevoking, setIsRevoking] = useState(false);

    useEffect(() => {
        const cleanups = [
            attachDialogLightDismiss(keyDialogRef.current),
            attachDialogLightDismiss(revokeDialogRef.current),
        ];
        return () => cleanups.forEach((fn) => fn?.());
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            if (!hasLoadedRef.current) setIsLoading(true);
            setErrorBanner(null);
            try {
                const res = await fetch('/api/settings/api-keys', { signal: controller.signal, cache: 'no-store' });
                if (controller.signal.aborted) return;
                if (res.status === 403) {
                    throw new Error('Administrator privileges are required to manage scoped MCP API keys.');
                }
                const body = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(body.error || `Failed to load API keys (HTTP ${res.status})`);
                hasLoadedRef.current = true;
                setApiKeys(Array.isArray(body.apiKeys) ? body.apiKeys : []);
                setOwners(Array.isArray(body.owners) ? body.owners : []);
                setToolCatalog(Array.isArray(body.mcpToolCatalog) ? body.mcpToolCatalog : []);
                setDemoMode(Boolean(body.demoMode));
                setMcpEndpoint(typeof body.mcpEndpoint === 'string' ? body.mcpEndpoint : '/api/mcp');
            } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                setErrorBanner(err instanceof Error ? err.message : 'Unable to load API keys.');
            } finally {
                if (!controller.signal.aborted) setIsLoading(false);
            }
        };
        void run();
        return () => controller.abort();
    }, [refreshTick]);

    const ownerNameMap = useMemo(() => {
        const m = new Map<string, string>();
        owners.forEach((o) => m.set(o.id, o.name));
        return m;
    }, [owners]);

    const selectedTool = toolCatalog[selectedToolIdx] || toolCatalog[0] || null;

    const handleOpenKeyDialog = () => {
        setKeyName('');
        setKeyScope('READ');
        setSelectedOwners([]);
        setExpiresInDays('');
        setCreatedToken(null);
        setKeyFormError(null);
        setCopiedToken(false);
        keyDialogRef.current?.showModal();
    };

    const handleGenerateKey = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setIsGenerating(true);
        setKeyFormError(null);
        try {
            const payload: Record<string, unknown> = {
                name: keyName.trim(),
                scope: keyScope,
                allowedOwnerIds: selectedOwners.length > 0 ? selectedOwners : null,
            };
            if (expiresInDays.trim() !== '') {
                const days = Number(expiresInDays);
                if (Number.isFinite(days) && days > 0) payload.expiresInDays = Math.floor(days);
            }

            const res = await fetch('/api/settings/api-keys', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body.error || `Failed to create API key (HTTP ${res.status})`);
            setCreatedToken(typeof body.token === 'string' ? body.token : null);
            setRefreshTick((t) => t + 1);
        } catch (err) {
            setKeyFormError(err instanceof Error ? err.message : 'Unable to generate API key.');
        } finally {
            setIsGenerating(false);
        }
    };

    const handleConfirmRevoke = async () => {
        if (!revokingKey) return;
        setIsRevoking(true);
        try {
            const res = await fetch(`/api/settings/api-keys/${encodeURIComponent(revokingKey.id)}`, {
                method: 'DELETE',
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body.error || `Revoke failed (HTTP ${res.status})`);
            revokeDialogRef.current?.close();
            setStatusBanner({ tone: 'success', text: `Revoked API key "${revokingKey.name}".` });
            setRevokingKey(null);
            setRefreshTick((t) => t + 1);
        } catch (err) {
            setStatusBanner({ tone: 'error', text: err instanceof Error ? err.message : 'Unable to revoke API key.' });
            revokeDialogRef.current?.close();
        } finally {
            setIsRevoking(false);
        }
    };

    const baseOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://your-ascend-host';
    const fullMcpUrl = `${baseOrigin}${mcpEndpoint}`;

    const clientSnippet = useMemo(() => {
        if (clientTab === 'claude') {
            return JSON.stringify(
                {
                    mcpServers: {
                        ascend: {
                            url: fullMcpUrl,
                            headers: {
                                Authorization: 'Bearer asc_rd_YOUR_SCOPED_KEY',
                            },
                        },
                    },
                },
                null,
                2
            );
        }
        if (clientTab === 'antigravity') {
            return JSON.stringify(
                {
                    servers: {
                        ascend: {
                            type: 'http',
                            url: fullMcpUrl,
                            headers: {
                                'x-api-key': 'asc_rd_YOUR_SCOPED_KEY',
                            },
                        },
                    },
                },
                null,
                2
            );
        }
        return `curl -X POST ${fullMcpUrl} \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer asc_rd_YOUR_SCOPED_KEY" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'`;
    }, [clientTab, fullMcpUrl]);

    const copyText = async (text: string, onDone: () => void) => {
        try {
            await navigator.clipboard.writeText(text);
            onDone();
            window.setTimeout(() => {
                setCopiedToken(false);
                setCopiedSnippet(false);
            }, 1800);
        } catch {
            // Clipboard unavailable
        }
    };

    return (
        <div className={styles.stack}>
            {demoMode && (
                <div role="status" className={`${styles.banner} ${styles.bannerWarning}`}>
                    <span>
                        <strong>Demo Mode:</strong> API key authentication on <code className={styles.inlineCode}>/api/mcp</code> is disabled in demo environments. You can still inspect the tool catalog below.
                    </span>
                </div>
            )}

            {errorBanner && (
                <div role="alert" className={`${styles.banner} ${styles.bannerError}`}>
                    <span>{errorBanner}</span>
                </div>
            )}

            {statusBanner && (
                <div role="status" className={`${styles.banner} ${statusBanner.tone === 'success' ? styles.bannerSuccess : styles.bannerError}`}>
                    <span>{statusBanner.text}</span>
                    <button type="button" className={`${styles.secondaryBtn} ${styles.compactBtn}`} onClick={() => setStatusBanner(null)}>
                        Dismiss
                    </button>
                </div>
            )}

            {/* Scoped API Keys Table */}
            <section className={styles.tableCard}>
                <div className={styles.tableHeader}>
                    <div>
                        <h2 className={styles.cardTitle}>
                            Scoped API Keys (<code className={styles.inlineCode}>MCP_READ_KEY</code> / <code className={styles.inlineCode}>MCP_WRITE_KEY</code>)
                        </h2>
                        <p className={styles.cardSub}>
                            Tokens are shown once at creation and stored strictly as SHA-256 digests with per-owner RBAC scoping.
                        </p>
                    </div>
                    <button type="button" className={styles.primaryBtn} onClick={handleOpenKeyDialog}>
                        <MdAdd size={17} aria-hidden="true" />
                        Generate Scoped Key
                    </button>
                </div>
                <div tabIndex={0} role="region" aria-label="Scoped MCP API keys table" className={styles.tableScroll}>
                    <table className={styles.table}>
                        <thead>
                            <tr>
                                <th scope="col">Key Name &amp; Prefix</th>
                                <th scope="col">Scope</th>
                                <th scope="col">Allowed Owners</th>
                                <th scope="col">Last Used</th>
                                <th scope="col" className={styles.numRight}>Action</th>
                            </tr>
                        </thead>
                        <tbody>
                            {isLoading ? (
                                <tr>
                                    <td colSpan={5} className={styles.emptyState}>Loading API keys…</td>
                                </tr>
                            ) : apiKeys.length === 0 ? (
                                <tr>
                                    <td colSpan={5} className={styles.emptyState}>
                                        No database-backed API keys generated yet. Click <strong>+ Generate Scoped Key</strong> to issue one.
                                    </td>
                                </tr>
                            ) : (
                                apiKeys.map((k) => {
                                    const ownerSummary = !k.allowedOwnerIds
                                        ? 'All Household Owners'
                                        : k.allowedOwnerIds.length === 0
                                          ? 'None (Fail-Closed)'
                                          : k.allowedOwnerIds.map((id) => ownerNameMap.get(id) || id).join(', ');
                                    return (
                                        <tr key={k.id}>
                                            <td>
                                                <strong>{k.name}</strong>
                                                <div className={styles.cardSub}>
                                                    <code className={styles.inlineCode}>{k.tokenPrefix}••••{k.tokenLastFour}</code>
                                                </div>
                                            </td>
                                            <td>
                                                <span className={`${styles.badge} ${k.scope === 'WRITE' ? styles.badgeWarning : styles.badgeSuccess}`}>
                                                    {k.scope}
                                                </span>
                                            </td>
                                            <td>{ownerSummary}</td>
                                            <td>{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString() : 'Never'}</td>
                                            <td className={styles.numRight}>
                                                {k.revokedAt ? (
                                                    <span className={`${styles.badge} ${styles.badgeDanger}`}>Revoked</span>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        className={`${styles.dangerBtn} ${styles.compactBtn}`}
                                                        onClick={() => {
                                                            setRevokingKey(k);
                                                            revokeDialogRef.current?.showModal();
                                                        }}
                                                    >
                                                        Revoke
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>
            </section>

            {/* Interactive MCP Tools Explorer + Client Snippet */}
            <section className={styles.splitGrid}>
                <article className={styles.tableCard}>
                    <div className={styles.tableHeader}>
                        <h2 className={styles.cardTitle}>MCP Tool Catalog ({toolCatalog.length} Tools)</h2>
                        <p className={styles.cardSub}>Select any tool to inspect scope, JSON schema, prompt example, and sample response.</p>
                    </div>
                    <div className={styles.toolsList}>
                        {toolCatalog.map((tool, idx) => (
                            <button
                                key={tool.name}
                                type="button"
                                className={`${styles.toolItem} ${idx === selectedToolIdx ? styles.toolItemActive : ''}`}
                                onClick={() => setSelectedToolIdx(idx)}
                            >
                                <code className={styles.inlineCode}>{tool.name}</code>
                                <span className={`${styles.badge} ${tool.scope === 'WRITE' ? styles.badgeWarning : styles.badgeSuccess}`}>
                                    {tool.scope}
                                </span>
                            </button>
                        ))}
                    </div>
                </article>

                <div className={styles.stack}>
                    {selectedTool && (
                        <article className={styles.card}>
                            <div className={styles.detailMeta}>
                                <h2 className={styles.cardTitle}>
                                    <code className={styles.inlineCode}>{selectedTool.name}</code>
                                </h2>
                                <span className={`${styles.badge} ${selectedTool.scope === 'WRITE' ? styles.badgeWarning : styles.badgeSuccess}`}>
                                    {selectedTool.scope} Scope
                                </span>
                                <span className={styles.badge}>{selectedTool.category}</span>
                            </div>
                            <p className={styles.cardSub}>{selectedTool.description}</p>
                            <div>
                                <div className={styles.channelName} style={{ fontSize: '0.78rem', marginBottom: '0.3rem' }}>
                                    Example Prompt
                                </div>
                                <div className={styles.banner}>{selectedTool.examplePrompt}</div>
                            </div>
                            <div>
                                <div className={styles.channelName} style={{ fontSize: '0.78rem', marginBottom: '0.3rem' }}>
                                    Input Schema
                                </div>
                                <pre className={styles.codeBlock}>{JSON.stringify(selectedTool.inputSchema, null, 2)}</pre>
                            </div>
                            <div>
                                <div className={styles.channelName} style={{ fontSize: '0.78rem', marginBottom: '0.3rem' }}>
                                    Sample Response
                                </div>
                                <pre className={styles.codeBlock}>{JSON.stringify(selectedTool.sampleResponse, null, 2)}</pre>
                            </div>
                        </article>
                    )}

                    <article className={styles.card}>
                        <div className={styles.cardHeader}>
                            <h3 className={styles.cardTitle}>Client Configuration Snippet</h3>
                            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                                <div className={styles.pillGroup} role="group" aria-label="MCP client config">
                                    {(
                                        [
                                            { id: 'claude', label: 'Claude Desktop' },
                                            { id: 'antigravity', label: 'Antigravity / Cursor' },
                                            { id: 'ollama', label: 'Local Ollama' },
                                        ] as const
                                    ).map((opt) => (
                                        <button
                                            key={opt.id}
                                            type="button"
                                            aria-pressed={clientTab === opt.id}
                                            className={`${styles.pillBtn} ${clientTab === opt.id ? styles.pillBtnActive : ''}`}
                                            onClick={() => setClientTab(opt.id)}
                                        >
                                            {opt.label}
                                        </button>
                                    ))}
                                </div>
                                <button
                                    type="button"
                                    className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                                    onClick={() => copyText(clientSnippet, () => setCopiedSnippet(true))}
                                >
                                    <MdContentCopy size={13} aria-hidden="true" />
                                    {copiedSnippet ? 'Copied!' : 'Copy'}
                                </button>
                            </div>
                        </div>
                        <pre className={styles.codeBlock}>{clientSnippet}</pre>
                    </article>
                </div>
            </section>

            {/* Generate Scoped Key Native Dialog */}
            <dialog
                ref={keyDialogRef}
                aria-labelledby="mcp-key-title"
                className={styles.dialog}
                {...DIALOG_CLOSEDBY_ATTR}
                onClose={() => {
                    setCreatedToken(null);
                    if (keyDialogRef.current) keyDialogRef.current.returnValue = '';
                }}
            >
                <form className={styles.dialogInner} onSubmit={handleGenerateKey}>
                    <div className={styles.dialogHeader}>
                        <div>
                            <h1 id="mcp-key-title" className={styles.dialogTitle}>
                                Generate Scoped MCP Key
                            </h1>
                            <p className={styles.dialogSubtitle}>
                                Token is displayed once and stored only as a SHA-256 digest in Postgres.
                            </p>
                        </div>
                        <button
                            type="button"
                            className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                            onClick={() => keyDialogRef.current?.close()}
                            aria-label="Close key dialog"
                        >
                            <MdClose size={16} aria-hidden="true" />
                        </button>
                    </div>

                    {keyFormError && (
                        <div role="alert" className={`${styles.banner} ${styles.bannerError}`}>
                            {keyFormError}
                        </div>
                    )}

                    {createdToken ? (
                        <div className={styles.tokenBox}>
                            <strong>Copy this token now (it will never be shown again):</strong>
                            <code className={styles.tokenValue}>{createdToken}</code>
                            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                                <button
                                    type="button"
                                    className={styles.secondaryBtn}
                                    onClick={() => copyText(createdToken, () => setCopiedToken(true))}
                                >
                                    <MdContentCopy size={14} aria-hidden="true" />
                                    {copiedToken ? 'Copied!' : 'Copy Token'}
                                </button>
                            </div>
                        </div>
                    ) : (
                        <>
                            <label className={styles.fieldGroup}>
                                <span>Key Name</span>
                                <input
                                    type="text"
                                    className={styles.input}
                                    required
                                    autoFocus
                                    placeholder="e.g. Claude Desktop — Tax Review"
                                    value={keyName}
                                    onChange={(e) => setKeyName(e.target.value)}
                                />
                            </label>

                            <label className={styles.fieldGroup}>
                                <span>Permission Scope</span>
                                <select
                                    className={styles.select}
                                    value={keyScope}
                                    onChange={(e) => setKeyScope(e.target.value as 'READ' | 'WRITE')}
                                >
                                    <option value="READ">READ-ONLY (Recommended — blocks add_activity)</option>
                                    <option value="WRITE">READ-WRITE (Allows add_activity ledger writes)</option>
                                </select>
                            </label>

                            {owners.length > 0 && (
                                <div className={styles.fieldGroup}>
                                    <span>Allowed Household Owners (leave unchecked for all)</span>
                                    <div className={styles.ownerChecklist}>
                                        {owners.map((o) => {
                                            const checked = selectedOwners.includes(o.id);
                                            return (
                                                <label key={o.id} className={styles.ownerChip}>
                                                    <input
                                                        type="checkbox"
                                                        className={styles.checkbox}
                                                        checked={checked}
                                                        onChange={(e) =>
                                                            setSelectedOwners((prev) =>
                                                                e.target.checked
                                                                    ? [...prev, o.id]
                                                                    : prev.filter((id) => id !== o.id)
                                                            )
                                                        }
                                                    />
                                                    <span>{o.name}</span>
                                                </label>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            <label className={styles.fieldGroup}>
                                <span>Expires In Days (Optional)</span>
                                <input
                                    type="number"
                                    className={styles.input}
                                    min={1}
                                    max={3650}
                                    placeholder="No expiry"
                                    value={expiresInDays}
                                    onChange={(e) => setExpiresInDays(e.target.value)}
                                />
                            </label>
                        </>
                    )}

                    <div className={styles.dialogFooter}>
                        <button type="button" className={styles.secondaryBtn} onClick={() => keyDialogRef.current?.close()}>
                            {createdToken ? 'Done' : 'Cancel'}
                        </button>
                        {!createdToken && (
                            <button type="submit" className={styles.primaryBtn} disabled={isGenerating}>
                                {isGenerating ? 'Generating…' : 'Generate Key'}
                            </button>
                        )}
                    </div>
                </form>
            </dialog>

            {/* Revoke Key Confirmation Modal */}
            <dialog
                ref={revokeDialogRef}
                aria-labelledby="mcp-revoke-title"
                className={styles.dialog}
                {...DIALOG_CLOSEDBY_ATTR}
                onClose={() => {
                    if (revokeDialogRef.current) revokeDialogRef.current.returnValue = '';
                }}
            >
                <div className={styles.dialogInner}>
                    <div className={styles.dialogHeader}>
                        <div>
                            <h1 id="mcp-revoke-title" className={styles.dialogTitle}>
                                Revoke API Key?
                            </h1>
                            <p className={styles.dialogSubtitle}>
                                {revokingKey ? `"${revokingKey.name}" will immediately lose access to /api/mcp and scoped routes.` : ''}
                            </p>
                        </div>
                    </div>
                    <div className={styles.dialogFooter}>
                        <button type="button" autoFocus className={styles.secondaryBtn} onClick={() => revokeDialogRef.current?.close()}>
                            Cancel
                        </button>
                        <button type="button" className={styles.dangerBtn} disabled={isRevoking} onClick={handleConfirmRevoke}>
                            {isRevoking ? 'Revoking…' : 'Revoke Key'}
                        </button>
                    </div>
                </div>
            </dialog>
        </div>
    );
}
