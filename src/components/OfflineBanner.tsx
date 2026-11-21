'use client';

import { MdWifiOff } from 'react-icons/md';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import styles from './OfflineBanner.module.css';

export default function OfflineBanner() {
    const isOnline = useOnlineStatus();

    if (isOnline) {
        return null;
    }

    return (
        <div className={styles.banner} role="status" aria-live="polite">
            <MdWifiOff className={styles.icon} aria-hidden="true" />
            <span className={styles.message}>
                Offline · Showing cached portfolio data where available
            </span>
        </div>
    );
}
