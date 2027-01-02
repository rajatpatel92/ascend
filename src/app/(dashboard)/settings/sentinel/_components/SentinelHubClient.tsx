'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import { useSession } from 'next-auth/react';
import SentinelTab from './SentinelTab';
import McpKeysTab from './McpKeysTab';
import styles from '../page.module.css';

type SentinelHubTabId = 'sentinel' | 'mcp';

export default function SentinelHubClient() {
    const { data: session, status } = useSession();
    const role = String((session?.user as { role?: string } | undefined)?.role || 'VIEWER').toUpperCase();
    const isAdmin = role === 'ADMIN';

    const [activeTab, setActiveTab] = useState<SentinelHubTabId>('sentinel');
    const sentinelTabRef = useRef<HTMLButtonElement>(null);
    const mcpTabRef = useRef<HTMLButtonElement>(null);

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft' || event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            const next: SentinelHubTabId =
                event.key === 'Home'
                    ? 'sentinel'
                    : event.key === 'End'
                      ? 'mcp'
                      : activeTab === 'sentinel'
                        ? 'mcp'
                        : 'sentinel';
            setActiveTab(next);
            (next === 'sentinel' ? sentinelTabRef : mcpTabRef).current?.focus();
        }
    };

    if (status === 'loading') {
        return <div className={styles.emptyState}>Checking permissions…</div>;
    }

    if (!isAdmin) {
        return (
            <div className={styles.card}>
                <h2 className={styles.cardTitle}>Administrator Access Required</h2>
                <p className={styles.cardSub}>
                    Proactive Sentinel alert channels and scoped <code className={styles.inlineCode}>ascend-mcp</code> API keys can only be configured by an Administrator.
                </p>
            </div>
        );
    }

    return (
        <div className={styles.stack}>
            <div className={styles.tabBarRow}>
                <div
                    role="tablist"
                    aria-label="Alerts and MCP sections"
                    className={styles.tabList}
                    onKeyDown={handleKeyDown}
                >
                    <button
                        ref={sentinelTabRef}
                        id="tab-sentinel-alerts"
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'sentinel'}
                        tabIndex={activeTab === 'sentinel' ? 0 : -1}
                        className={styles.tabBtn}
                        onClick={() => setActiveTab('sentinel')}
                    >
                        Proactive Portfolio Sentinel
                    </button>
                    <button
                        ref={mcpTabRef}
                        id="tab-sentinel-mcp"
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'mcp'}
                        tabIndex={activeTab === 'mcp' ? 0 : -1}
                        className={styles.tabBtn}
                        onClick={() => setActiveTab('mcp')}
                    >
                        ascend-mcp 2.0 &amp; Scoped Keys
                    </button>
                </div>
            </div>

            <section role="tabpanel" aria-labelledby="tab-sentinel-alerts" hidden={activeTab !== 'sentinel'}>
                {activeTab === 'sentinel' && <SentinelTab />}
            </section>

            <section role="tabpanel" aria-labelledby="tab-sentinel-mcp" hidden={activeTab !== 'mcp'}>
                {activeTab === 'mcp' && <McpKeysTab />}
            </section>
        </div>
    );
}
