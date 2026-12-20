'use client';

interface AscendLogoProps {
    compact?: boolean;
    size?: 'md' | 'lg';
    showSubtitle?: boolean;
    subtitle?: string;
}

export default function AscendLogo({
    compact = false,
    size = 'md',
    showSubtitle = true,
    subtitle = 'Portfolio Manager',
}: AscendLogoProps) {
    const iconDimension = size === 'lg' ? 44 : 34;

    return (
        <div
            style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: size === 'lg' ? '0.85rem' : '0.68rem',
                minWidth: 0,
            }}
        >
            <svg
                width={iconDimension}
                height={iconDimension}
                viewBox="0 0 36 36"
                fill="none"
                aria-hidden="true"
                style={{ flexShrink: 0, display: 'block' }}
            >
                <rect width="36" height="36" rx="9" fill="#09090b" />
                <rect
                    x="0.75"
                    y="0.75"
                    width="34.5"
                    height="34.5"
                    rx="8.25"
                    stroke="rgba(255, 255, 255, 0.14)"
                    strokeWidth="1.25"
                />
                <path
                    d="M18 7.5L7.5 27.5H13.6L18 18.6V7.5Z"
                    fill="#2563eb"
                    style={{ fill: 'color-mix(in srgb, var(--primary, #3b82f6) 78%, #09090b)' }}
                />
                <path
                    d="M18 7.5V18.6L22.4 27.5H28.5L18 7.5Z"
                    fill="#3b82f6"
                    style={{ fill: 'var(--primary, #3b82f6)' }}
                />
                <path
                    d="M18 20.8L14.8 27.5H21.2L18 20.8Z"
                    fill="#10b981"
                    style={{ fill: 'var(--success, #10b981)' }}
                />
            </svg>

            {!compact && (
                <div
                    style={{
                        display: 'flex',
                        flexDirection: 'column',
                        minWidth: 0,
                    }}
                >
                    <span
                        style={{
                            fontFamily: 'var(--font-display), var(--font-sans), sans-serif',
                            fontSize: size === 'lg' ? '1.5rem' : '1.08rem',
                            fontWeight: 700,
                            letterSpacing: '-0.025em',
                            lineHeight: 1.05,
                            color: 'var(--text-primary)',
                        }}
                    >
                        Ascend
                    </span>
                    {showSubtitle && (
                        <span
                            style={{
                                fontSize: size === 'lg' ? '0.78rem' : '0.7rem',
                                fontWeight: 500,
                                color: 'var(--text-secondary)',
                                lineHeight: 1.15,
                                marginTop: '0.18rem',
                                whiteSpace: 'nowrap',
                            }}
                        >
                            {subtitle}
                        </span>
                    )}
                </div>
            )}
        </div>
    );
}
