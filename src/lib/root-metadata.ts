import type { Metadata, MetadataRoute } from 'next';
import { isDemoMode } from './demo-mode.ts';

export const DEMO_X_ROBOTS_TAG = 'noindex, nofollow, noarchive, nosnippet, noimageindex';

const BASE_ROOT_METADATA: Metadata = {
  title: 'Ascend',
  description: 'Track your investments',
  manifest: '/manifest.json',
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon.png', type: 'image/png', sizes: '512x512' },
    ],
    shortcut: '/favicon.ico',
    apple: { url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'Ascend',
  },
};

const DEMO_ROBOTS_DIRECTIVES: Exclude<NonNullable<Metadata['robots']>, string> = {
  index: false,
  follow: false,
  noarchive: true,
  nosnippet: true,
  noimageindex: true,
  googleBot: {
    index: false,
    follow: false,
    noarchive: true,
    nosnippet: true,
    noimageindex: true,
  },
};

/**
 * Builds RootLayout metadata. Evaluated at request time so a single Docker
 * image can toggle DEMO_MODE=true at runtime and emit noindex/nofollow meta tags.
 */
export function buildRootMetadata(demoMode = isDemoMode()): Metadata {
  if (!demoMode) {
    return { ...BASE_ROOT_METADATA };
  }

  return {
    ...BASE_ROOT_METADATA,
    robots: DEMO_ROBOTS_DIRECTIVES,
  };
}

/**
 * Builds robots.txt rules. In DEMO_MODE, allows crawling HTML entry points (while blocking /api/)
 * so search engines can read X-Robots-Tag and <meta name="robots" content="noindex, ...">
 * and exclude the demo domain from search results rather than indexing bare URLs.
 */
export function buildRobotsConfig(demoMode = isDemoMode()): MetadataRoute.Robots {
  if (demoMode) {
    return {
      rules: {
        userAgent: '*',
        allow: '/',
        disallow: '/api/',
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
