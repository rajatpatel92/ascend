import test from 'node:test';
import assert from 'node:assert/strict';
import {
    CHART_ANIMATION_DURATION,
    MOTION_DURATION,
    STAGGER_DELAY,
    createBottomSheetVariants,
    createFadeVariants,
    createIndicatorTransition,
    createModalPanelVariants,
    createPageVariants,
    createPopoverVariants,
    createSidebarNavVariants,
    createStaggerContainerVariants,
    createStaggerItemVariants,
    createTabPanelVariants,
} from './motion.ts';

test('motion constants match Balanced Modern Polish budget', () => {
    assert.equal(CHART_ANIMATION_DURATION, 320);
    assert.equal(STAGGER_DELAY, 0.04);
    assert.deepEqual(MOTION_DURATION, { fast: 0.14, base: 0.2, slow: 0.28 });
});

test('createPageVariants respects reduced and subtle options', () => {
    const standard = createPageVariants(false, false);
    assert.deepEqual(standard.initial, { opacity: 0, y: 6 });

    const subtle = createPageVariants(false, true);
    assert.deepEqual(subtle.initial, { opacity: 0, y: 0 });

    const reduced = createPageVariants(true, false);
    assert.deepEqual(reduced.initial, { opacity: 0, y: 0 });
    assert.equal((reduced.animate as { transition: { duration: number } }).transition.duration, 0.1);
});

test('createFadeVariants and createTabPanelVariants shorten duration when reduced', () => {
    const fadeStd = createFadeVariants(false);
    const fadeRed = createFadeVariants(true);
    assert.equal((fadeStd.animate as { transition: { duration: number } }).transition.duration, 0.18);
    assert.equal((fadeRed.animate as { transition: { duration: number } }).transition.duration, 0.1);

    const tabStd = createTabPanelVariants(false);
    const tabRed = createTabPanelVariants(true);
    assert.equal((tabStd.animate as { transition: { duration: number } }).transition.duration, 0.15);
    assert.equal((tabRed.animate as { transition: { duration: number } }).transition.duration, 0.08);
});

test('stagger variants collapse delay and offset under reduced motion', () => {
    const cStd = createStaggerContainerVariants(false);
    const cRed = createStaggerContainerVariants(true);
    assert.equal((cStd.animate as { transition: { staggerChildren: number } }).transition.staggerChildren, 0.04);
    assert.equal((cRed.animate as { transition: { staggerChildren: number } }).transition.staggerChildren, 0);

    const iStd = createStaggerItemVariants(false);
    const iRed = createStaggerItemVariants(true);
    assert.deepEqual(iStd.initial, { opacity: 0, y: 6 });
    assert.deepEqual(iRed.initial, { opacity: 0, y: 0 });
});

test('overlay variants collapse spatial transforms under reduced motion', () => {
    const modalStd = createModalPanelVariants(false);
    const modalRed = createModalPanelVariants(true);
    assert.deepEqual(modalStd.initial, { opacity: 0, scale: 0.97, y: 8 });
    assert.deepEqual(modalRed.initial, { opacity: 0 });

    const sheetStd = createBottomSheetVariants(false);
    const sheetRed = createBottomSheetVariants(true);
    assert.deepEqual(sheetStd.initial, { opacity: 0, y: '100%' });
    assert.deepEqual(sheetRed.initial, { opacity: 0 });

    const popStd = createPopoverVariants(false);
    const popRed = createPopoverVariants(true);
    assert.deepEqual(popStd.initial, { opacity: 0, scale: 0.96, y: -4 });
    assert.deepEqual(popRed.initial, { opacity: 0 });
});

test('indicator and sidebar nav variants handle reduced motion and direction', () => {
    assert.deepEqual(createIndicatorTransition(true), { duration: 0 });
    assert.equal((createIndicatorTransition(false) as { duration: number }).duration, 0.22);

    const navRight = createSidebarNavVariants(false, 1);
    const navLeft = createSidebarNavVariants(false, -1);
    const navRed = createSidebarNavVariants(true, 1);
    assert.deepEqual(navRight.initial, { opacity: 0, x: 8 });
    assert.deepEqual(navLeft.initial, { opacity: 0, x: -8 });
    assert.deepEqual(navRed.initial, { opacity: 0, x: 0 });
});
