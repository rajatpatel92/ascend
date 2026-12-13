'use client';

import { PageTransition } from '@/components/MotionPrimitives';

export default function SettingsTemplate({ children }: { children: React.ReactNode }) {
    return <PageTransition subtle>{children}</PageTransition>;
}
