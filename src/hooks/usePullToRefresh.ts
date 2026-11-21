'use client';

import { useEffect, useRef, useState } from 'react';
import {
    PULL_REFRESH_THRESHOLD_PX,
    computeDampedPullDistance,
    shouldActivatePullGesture,
    shouldTriggerPullRefresh,
} from '@/lib/pull-to-refresh';

export type PullToRefreshState = 'idle' | 'pulling' | 'ready' | 'refreshing';

export interface UsePullToRefreshOptions {
    containerRef: React.RefObject<HTMLElement | null>;
    enabled?: boolean;
    onRefresh: () => Promise<string | void> | string | void;
}

export interface UsePullToRefreshResult {
    pullDistance: number;
    state: PullToRefreshState;
    feedbackMessage: string | null;
}

interface TouchSession {
    active: boolean;
    aborted: boolean;
    startX: number;
    startY: number;
    touchId: number;
}

const MOBILE_MAX_WIDTH_PX = 768;
const FEEDBACK_DURATION_MS = 2600;
const EXCLUDED_TARGET_SELECTOR =
    '[role="dialog"], dialog, [data-no-ptr="true"], input, textarea, select, [contenteditable="true"]';

function getEventElement(target: EventTarget | null): Element | null {
    if (target instanceof Element) {
        return target;
    }
    if (target instanceof Node) {
        return target.parentElement;
    }
    return null;
}

function hasScrolledNestedAncestor(target: Element | null, container: HTMLElement): boolean {
    let current: Element | null = target;
    while (current && current !== container) {
        if (current.scrollTop > 0) {
            return true;
        }
        current = current.parentElement;
    }
    return false;
}

function findTrackedTouch(touches: TouchList, touchId: number): Touch | null {
    for (let i = 0; i < touches.length; i += 1) {
        const touch = touches.item(i);
        if (touch && touch.identifier === touchId) {
            return touch;
        }
    }
    return touches.item(0);
}

/**
 * Attaches a mobile-only pull-to-refresh touch gesture engine to a scroll container.
 */
export function usePullToRefresh({
    containerRef,
    enabled = true,
    onRefresh,
}: UsePullToRefreshOptions): UsePullToRefreshResult {
    const [pullDistance, setPullDistance] = useState(0);
    const [state, setState] = useState<PullToRefreshState>('idle');
    const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);

    const enabledRef = useRef(enabled);
    const onRefreshRef = useRef(onRefresh);
    const stateRef = useRef<PullToRefreshState>(state);
    const pullDistanceRef = useRef(pullDistance);
    const sessionRef = useRef<TouchSession | null>(null);
    const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const mountedRef = useRef(true);

    useEffect(() => {
        enabledRef.current = enabled;
    }, [enabled]);

    useEffect(() => {
        onRefreshRef.current = onRefresh;
    }, [onRefresh]);

    useEffect(() => {
        stateRef.current = state;
    }, [state]);

    useEffect(() => {
        pullDistanceRef.current = pullDistance;
    }, [pullDistance]);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            if (feedbackTimerRef.current !== null) {
                clearTimeout(feedbackTimerRef.current);
                feedbackTimerRef.current = null;
            }
        };
    }, []);

    useEffect(() => {
        const container = containerRef.current;
        if (!container || !enabled) {
            return;
        }

        const clearFeedbackTimer = () => {
            if (feedbackTimerRef.current !== null) {
                clearTimeout(feedbackTimerRef.current);
                feedbackTimerRef.current = null;
            }
        };

        const showFeedback = (message: string) => {
            if (!mountedRef.current) {
                return;
            }
            clearFeedbackTimer();
            setFeedbackMessage(message);
            feedbackTimerRef.current = setTimeout(() => {
                feedbackTimerRef.current = null;
                if (mountedRef.current) {
                    setFeedbackMessage(null);
                }
            }, FEEDBACK_DURATION_MS);
        };

        const updatePull = (nextDistance: number, nextState: PullToRefreshState) => {
            if (!mountedRef.current) {
                return;
            }
            if (pullDistanceRef.current !== nextDistance) {
                pullDistanceRef.current = nextDistance;
                setPullDistance(nextDistance);
            }
            if (stateRef.current !== nextState) {
                stateRef.current = nextState;
                setState(nextState);
            }
        };

        const resetIdle = () => {
            updatePull(0, 'idle');
        };

        const handleTouchStart = (e: TouchEvent) => {
            if (!enabledRef.current || stateRef.current === 'refreshing') {
                return;
            }
            if (typeof window === 'undefined' || window.innerWidth > MOBILE_MAX_WIDTH_PX) {
                return;
            }
            if (e.touches.length !== 1) {
                if (sessionRef.current) {
                    sessionRef.current.aborted = true;
                }
                return;
            }
            if (container.scrollTop > 0) {
                return;
            }

            const computedStyle = window.getComputedStyle(container);
            if (computedStyle.overflowY === 'hidden') {
                return;
            }

            const targetEl = getEventElement(e.target);
            if (targetEl?.closest(EXCLUDED_TARGET_SELECTOR)) {
                return;
            }
            if (hasScrolledNestedAncestor(targetEl, container)) {
                return;
            }

            const touch = e.touches.item(0);
            if (!touch) {
                return;
            }

            clearFeedbackTimer();
            setFeedbackMessage(null);

            sessionRef.current = {
                active: false,
                aborted: false,
                startX: touch.clientX,
                startY: touch.clientY,
                touchId: touch.identifier,
            };
        };

        const handleTouchMove = (e: TouchEvent) => {
            const session = sessionRef.current;
            if (
                !session ||
                session.aborted ||
                !enabledRef.current ||
                stateRef.current === 'refreshing'
            ) {
                return;
            }

            if (e.touches.length !== 1) {
                session.aborted = true;
                if (session.active) {
                    resetIdle();
                }
                return;
            }

            const touch = findTrackedTouch(e.touches, session.touchId);
            if (!touch) {
                return;
            }

            const dx = touch.clientX - session.startX;
            const dy = touch.clientY - session.startY;

            if (!session.active) {
                if (dy < 0 || container.scrollTop > 0) {
                    session.aborted = true;
                    return;
                }
                if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
                    session.aborted = true;
                    return;
                }
                if (!shouldActivatePullGesture(dx, dy)) {
                    return;
                }
                session.active = true;
            }

            if (container.scrollTop > 0 || dy <= 0) {
                session.aborted = true;
                resetIdle();
                return;
            }

            if (e.cancelable) {
                e.preventDefault();
            }

            const dampedDistance = computeDampedPullDistance(dy);
            const nextState: PullToRefreshState = shouldTriggerPullRefresh(dampedDistance)
                ? 'ready'
                : 'pulling';
            updatePull(dampedDistance, nextState);
        };

        const finishTouch = async (cancelled: boolean) => {
            const session = sessionRef.current;
            sessionRef.current = null;

            if (!session || !session.active || stateRef.current === 'refreshing') {
                return;
            }

            if (cancelled || !shouldTriggerPullRefresh(pullDistanceRef.current)) {
                resetIdle();
                return;
            }

            updatePull(PULL_REFRESH_THRESHOLD_PX, 'refreshing');

            try {
                const message = await onRefreshRef.current();
                if (typeof message === 'string' && message.trim().length > 0) {
                    showFeedback(message.trim());
                }
            } catch {
                showFeedback('Refresh failed');
            } finally {
                resetIdle();
            }
        };

        const handleTouchEnd = () => {
            void finishTouch(false);
        };

        const handleTouchCancel = () => {
            void finishTouch(true);
        };

        container.addEventListener('touchstart', handleTouchStart, { passive: true });
        container.addEventListener('touchmove', handleTouchMove, { passive: false });
        container.addEventListener('touchend', handleTouchEnd, { passive: true });
        container.addEventListener('touchcancel', handleTouchCancel, { passive: true });

        return () => {
            sessionRef.current = null;
            if (stateRef.current === 'pulling' || stateRef.current === 'ready') {
                resetIdle();
            }
            container.removeEventListener('touchstart', handleTouchStart);
            container.removeEventListener('touchmove', handleTouchMove);
            container.removeEventListener('touchend', handleTouchEnd);
            container.removeEventListener('touchcancel', handleTouchCancel);
        };
    }, [containerRef, enabled]);

    return {
        pullDistance,
        state,
        feedbackMessage,
    };
}
