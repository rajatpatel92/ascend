'use client';

import { PageTransition } from '@/components/MotionPrimitives';

export default function DashboardTemplate({ children }: { children: React.ReactNode }) {
    return <PageTransition>{children}</PageTransition>;
}
