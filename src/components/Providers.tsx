'use client';

import { LazyMotion, MotionConfig, domMax } from 'framer-motion';
import { SessionProvider } from 'next-auth/react';
import { CurrencyProvider } from '@/context/CurrencyContext';
import { ThemeProvider, useTheme } from '@/context/ThemeContext';
import { DateProvider } from '@/context/DateContext';

function MotionConfigBridge({ children }: { children: React.ReactNode }) {
    const { motion } = useTheme();
    const reducedMotion =
        motion === 'reduced' ? 'always' : motion === 'standard' ? 'never' : 'user';

    return (
        <LazyMotion features={domMax}>
            <MotionConfig reducedMotion={reducedMotion}>{children}</MotionConfig>
        </LazyMotion>
    );
}

export default function Providers({ children }: { children: React.ReactNode }) {
    return (
        <SessionProvider refetchInterval={60} refetchOnWindowFocus={true}>
            <CurrencyProvider>
                <ThemeProvider>
                    <MotionConfigBridge>
                        <DateProvider>{children}</DateProvider>
                    </MotionConfigBridge>
                </ThemeProvider>
            </CurrencyProvider>
        </SessionProvider>
    );
}
