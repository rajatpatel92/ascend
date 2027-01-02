import { Suspense } from 'react';
import InstrumentsHubClient from './_components/InstrumentsHubClient';
import styles from './page.module.css';

function InstrumentsHubFallback() {
    return (
        <div className={styles.container}>
            <div className={styles.placeholderCard}>
                <p className={styles.placeholderText}>Loading Instruments hub…</p>
            </div>
        </div>
    );
}

export default function InstrumentsPage() {
    return (
        <Suspense fallback={<InstrumentsHubFallback />}>
            <InstrumentsHubClient />
        </Suspense>
    );
}
