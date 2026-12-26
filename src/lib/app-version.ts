export type ReleaseChannel = 'stable' | 'latest';

export interface AppVersionInfo {
    version: string;
    gitSha: string | null;
    channel: ReleaseChannel | null;
    displayLabel: string;
}

export function resolveAppVersionInfo(env: {
    NEXT_PUBLIC_APP_VERSION?: string;
    NEXT_PUBLIC_GIT_SHA?: string;
    NEXT_PUBLIC_RELEASE_CHANNEL?: string;
}): AppVersionInfo {
    const rawVersion = (env.NEXT_PUBLIC_APP_VERSION ?? '').trim().replace(/^v/i, '');
    const version = rawVersion || '0.0.0';

    const rawSha = (env.NEXT_PUBLIC_GIT_SHA ?? '').trim();
    const gitSha = rawSha ? rawSha.slice(0, 7) : null;

    const rawChannel = (env.NEXT_PUBLIC_RELEASE_CHANNEL ?? '').trim().toLowerCase();
    const channel: ReleaseChannel | null =
        rawChannel === 'stable' || rawChannel === 'latest' ? rawChannel : null;

    const displayLabel = gitSha ? `v${version} (${gitSha})` : `v${version}`;

    return {
        version,
        gitSha,
        channel,
        displayLabel,
    };
}

export function getAppVersionInfo(): AppVersionInfo {
    return resolveAppVersionInfo({
        NEXT_PUBLIC_APP_VERSION: process.env.NEXT_PUBLIC_APP_VERSION,
        NEXT_PUBLIC_GIT_SHA: process.env.NEXT_PUBLIC_GIT_SHA,
        NEXT_PUBLIC_RELEASE_CHANNEL: process.env.NEXT_PUBLIC_RELEASE_CHANNEL,
    });
}
