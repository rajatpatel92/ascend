export const PULL_REFRESH_THRESHOLD_PX = 68;
export const PULL_REFRESH_MAX_PX = 100;

/**
 * Applies a monotonic rubber-band damping curve to a raw vertical touch delta.
 * Returns 0 for non-positive or non-finite inputs and asymptotically approaches maxPx.
 */
export function computeDampedPullDistance(
    rawDeltaY: number,
    maxPx: number = PULL_REFRESH_MAX_PX,
): number {
    if (!Number.isFinite(rawDeltaY) || !Number.isFinite(maxPx) || rawDeltaY <= 0 || maxPx <= 0) {
        return 0;
    }

    const damped = (maxPx * rawDeltaY) / (rawDeltaY + maxPx);
    return Math.min(maxPx, damped);
}

/**
 * Determines whether a touch movement represents an intentional vertical pull-down
 * rather than a minor jitter or horizontal/diagonal swipe.
 */
export function shouldActivatePullGesture(dx: number, dy: number): boolean {
    return Number.isFinite(dx) && Number.isFinite(dy) && dy > 10 && dy > Math.abs(dx) * 1.5;
}

/**
 * Determines whether the damped pull distance has reached the refresh trigger threshold.
 */
export function shouldTriggerPullRefresh(
    pullDistance: number,
    thresholdPx: number = PULL_REFRESH_THRESHOLD_PX,
): boolean {
    return (
        Number.isFinite(pullDistance) &&
        Number.isFinite(thresholdPx) &&
        pullDistance >= thresholdPx
    );
}
