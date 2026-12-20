export interface DriftStripWeightInput {
    targetPercent: number;
    currentPercent: number;
}

/**
 * Computes the relative flex weight for a segment in the rebalancer drift strip.
 * Uses targetPercent when positive, falling back to currentPercent, and floors at 1.
 */
export function computeDriftStripWeight(item: DriftStripWeightInput): number {
    const target =
        Number.isFinite(item.targetPercent) && item.targetPercent > 0
            ? item.targetPercent
            : 0;
    const current =
        Number.isFinite(item.currentPercent) && item.currentPercent > 0
            ? item.currentPercent
            : 0;
    return Math.max(target || current || 1, 1);
}

/**
 * Determines whether an inline ticker label fits cleanly inside a drift strip segment
 * without colliding with neighboring narrow segments.
 *
 * Uses normalized width share (segmentWeight / totalStripWeight * 100) so segments remain
 * properly guarded even when target + current weights sum to more than 100%.
 */
export function shouldShowDriftStripLabel(
    symbol: string,
    segmentWeight: number,
    totalStripWeight: number,
): boolean {
    const trimmed = symbol.trim();
    if (!trimmed) return false;
    if (
        !Number.isFinite(segmentWeight) ||
        segmentWeight <= 0 ||
        !Number.isFinite(totalStripWeight) ||
        totalStripWeight <= 0
    ) {
        return false;
    }

    const sharePct = (segmentWeight / totalStripWeight) * 100;
    const minSharePct = Math.max(6, 2.2 + trimmed.length * 0.9);
    return sharePct >= minSharePct;
}
