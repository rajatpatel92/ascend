import type { MetadataRoute } from 'next';
import { buildRobotsConfig } from '@/lib/root-metadata';

export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
    return buildRobotsConfig();
}
