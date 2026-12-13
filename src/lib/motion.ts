import type { Transition, Variants } from 'framer-motion';

export const MOTION_EASE_STANDARD = [0.22, 1, 0.36, 1] as const;
export const MOTION_EASE_EXIT = [0.4, 0, 1, 1] as const;

export const MOTION_DURATION = {
    fast: 0.14,
    base: 0.2,
    slow: 0.28,
} as const;

export const STAGGER_DELAY = 0.04;

export const PAGE_TRANSITION: Transition = {
    duration: 0.18,
    ease: MOTION_EASE_STANDARD,
};

export const FADE_TRANSITION: Transition = {
    duration: 0.18,
    ease: MOTION_EASE_STANDARD,
};

export function createPageVariants(reduced: boolean, subtle = false): Variants {
    const offset = reduced || subtle ? 0 : 6;
    return {
        initial: { opacity: 0, y: offset },
        animate: {
            opacity: 1,
            y: 0,
            transition: {
                duration: reduced ? 0.1 : subtle ? 0.15 : 0.18,
                ease: MOTION_EASE_STANDARD,
            },
        },
    };
}

export function createFadeVariants(reduced: boolean): Variants {
    return {
        initial: { opacity: 0 },
        animate: {
            opacity: 1,
            transition: {
                duration: reduced ? 0.1 : 0.18,
                ease: MOTION_EASE_STANDARD,
            },
        },
    };
}

export function createStaggerContainerVariants(reduced: boolean): Variants {
    return {
        initial: {},
        animate: {
            transition: {
                staggerChildren: reduced ? 0 : STAGGER_DELAY,
            },
        },
    };
}

export function createStaggerItemVariants(reduced: boolean): Variants {
    return {
        initial: { opacity: 0, y: reduced ? 0 : 6 },
        animate: {
            opacity: 1,
            y: 0,
            transition: {
                duration: reduced ? 0.1 : MOTION_DURATION.base,
                ease: MOTION_EASE_STANDARD,
            },
        },
    };
}

export const BACKDROP_VARIANTS: Variants = {
    initial: { opacity: 0 },
    animate: {
        opacity: 1,
        transition: { duration: 0.15, ease: MOTION_EASE_STANDARD },
    },
    exit: {
        opacity: 0,
        transition: { duration: MOTION_DURATION.fast, ease: MOTION_EASE_EXIT },
    },
};

export function createModalPanelVariants(reduced: boolean): Variants {
    return {
        initial: reduced ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 8 },
        animate: {
            opacity: 1,
            scale: 1,
            y: 0,
            transition: {
                duration: reduced ? 0.1 : MOTION_DURATION.base,
                ease: MOTION_EASE_STANDARD,
            },
        },
        exit: reduced
            ? {
                  opacity: 0,
                  transition: { duration: 0.08, ease: MOTION_EASE_EXIT },
              }
            : {
                  opacity: 0,
                  scale: 0.97,
                  y: 6,
                  transition: { duration: MOTION_DURATION.fast, ease: MOTION_EASE_EXIT },
              },
    };
}

export function createBottomSheetVariants(reduced: boolean): Variants {
    return {
        initial: reduced ? { opacity: 0 } : { opacity: 0, y: '100%' },
        animate: {
            opacity: 1,
            y: 0,
            transition: {
                duration: reduced ? 0.1 : 0.22,
                ease: MOTION_EASE_STANDARD,
            },
        },
        exit: reduced
            ? {
                  opacity: 0,
                  transition: { duration: 0.08, ease: MOTION_EASE_EXIT },
              }
            : {
                  opacity: 0,
                  y: '100%',
                  transition: { duration: 0.16, ease: MOTION_EASE_EXIT },
              },
    };
}

export function createPopoverVariants(reduced: boolean): Variants {
    return {
        initial: reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: -4 },
        animate: {
            opacity: 1,
            scale: 1,
            y: 0,
            transition: {
                duration: reduced ? 0.09 : 0.15,
                ease: MOTION_EASE_STANDARD,
            },
        },
        exit: reduced
            ? {
                  opacity: 0,
                  transition: { duration: 0.08, ease: MOTION_EASE_EXIT },
              }
            : {
                  opacity: 0,
                  scale: 0.96,
                  y: -4,
                  transition: { duration: 0.11, ease: MOTION_EASE_EXIT },
              },
    };
}

export const CHART_ANIMATION_DURATION = 320;

export function createIndicatorTransition(reduced: boolean): Transition {
    return reduced ? { duration: 0 } : { duration: 0.22, ease: MOTION_EASE_STANDARD };
}

export function createTabPanelVariants(reduced: boolean): Variants {
    return {
        initial: { opacity: 0 },
        animate: {
            opacity: 1,
            transition: {
                duration: reduced ? 0.08 : 0.15,
                ease: MOTION_EASE_STANDARD,
            },
        },
    };
}

export function createSidebarNavVariants(reduced: boolean, direction: 1 | -1): Variants {
    return {
        initial: { opacity: 0, x: reduced ? 0 : direction * 8 },
        animate: {
            opacity: 1,
            x: 0,
            transition: {
                duration: reduced ? 0.08 : 0.14,
                ease: MOTION_EASE_STANDARD,
            },
        },
        exit: {
            opacity: 0,
            x: reduced ? 0 : direction * -6,
            transition: {
                duration: reduced ? 0.06 : 0.1,
                ease: MOTION_EASE_EXIT,
            },
        },
    };
}

