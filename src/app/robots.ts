import type { MetadataRoute } from 'next';
import { isDemoMode } from '@/lib/demo-mode';

export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
    if (isDemoMode()) {
        return {
            rules: {
                userAgent: '*',
                disallow: '/',
            },
        };
    }

    return {
        rules: {
            userAgent: '*',
            allow: '/',
        },
    };
}
