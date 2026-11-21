import test from 'node:test';
import assert from 'node:assert/strict';
import {
    canUseQuickAdd,
    getMobileNavItems,
    isMobileNavItemActive,
} from './mobile-nav.ts';

test('canUseQuickAdd enforces ADMIN and EDITOR RBAC strictly', () => {
    assert.equal(canUseQuickAdd('ADMIN'), true);
    assert.equal(canUseQuickAdd('admin'), true);
    assert.equal(canUseQuickAdd('EDITOR'), true);
    assert.equal(canUseQuickAdd('editor'), true);

    assert.equal(canUseQuickAdd('VIEWER'), false);
    assert.equal(canUseQuickAdd('viewer'), false);
    assert.equal(canUseQuickAdd(null), false);
    assert.equal(canUseQuickAdd(undefined), false);
    assert.equal(canUseQuickAdd(''), false);
    assert.equal(canUseQuickAdd('GUEST'), false);
});

test('getMobileNavItems returns 5 items with quick-add for ADMIN and EDITOR', () => {
    for (const role of ['ADMIN', 'EDITOR', 'editor']) {
        const items = getMobileNavItems(role);
        assert.deepEqual(
            items.map((item) => item.id),
            ['dashboard', 'activities', 'quick-add', 'allocation', 'more']
        );
        assert.deepEqual(items[2], { id: 'quick-add', label: 'Add', kind: 'action' });
    }
});

test('getMobileNavItems omits quick-add for VIEWER and missing roles', () => {
    for (const role of ['VIEWER', 'viewer', null, undefined, '']) {
        const items = getMobileNavItems(role);
        assert.deepEqual(
            items.map((item) => item.id),
            ['dashboard', 'activities', 'allocation', 'more']
        );
        assert.equal(items.some((item) => item.id === 'quick-add'), false);
    }
});

test('isMobileNavItemActive highlights primary routes accurately', () => {
    assert.equal(isMobileNavItemActive('dashboard', '/', false), true);
    assert.equal(isMobileNavItemActive('dashboard', '/activities', false), false);
    assert.equal(isMobileNavItemActive('dashboard', null, false), false);

    assert.equal(isMobileNavItemActive('activities', '/activities', false), true);
    assert.equal(isMobileNavItemActive('activities', '/activities/123', false), true);
    assert.equal(isMobileNavItemActive('activities', '/activities-export', false), false);

    assert.equal(isMobileNavItemActive('allocation', '/analysis/allocation', false), true);
    assert.equal(isMobileNavItemActive('allocation', '/analysis/allocation/details', false), true);
    assert.equal(isMobileNavItemActive('allocation', '/analysis/allocation-old', false), false);

    assert.equal(isMobileNavItemActive('quick-add', '/', false), false);
    assert.equal(isMobileNavItemActive('quick-add', '/activities', true), false);
});

test('isMobileNavItemActive highlights more for drawer open and secondary routes', () => {
    assert.equal(isMobileNavItemActive('more', '/', true), true);
    assert.equal(isMobileNavItemActive('more', '/', false), false);

    for (const route of [
        '/analysis/evolution',
        '/analysis/comparison',
        '/analysis/fire',
        '/analysis/AAPL',
        '/rebalancer',
        '/rebalancer/preview',
        '/settings',
        '/settings/currency',
        '/settings/data',
    ]) {
        assert.equal(isMobileNavItemActive('more', route, false), true, `Expected more active for ${route}`);
        assert.equal(isMobileNavItemActive('allocation', route, false), false, `Expected allocation inactive for ${route}`);
    }

    assert.equal(isMobileNavItemActive('more', '/analysis/allocation', false), false);
    assert.equal(isMobileNavItemActive('more', '/rebalancer-legacy', false), false);
    assert.equal(isMobileNavItemActive('more', '/settings-legacy', false), false);
    assert.equal(isMobileNavItemActive('more', null, false), false);
});
