import test from 'node:test';
import assert from 'node:assert/strict';
import {
    getActiveSettingsSection,
    getVisibleSettingsSections,
    groupSettingsSections,
    isSettingsPath,
} from './settings-nav.ts';

test('isSettingsPath identifies root and nested settings routes accurately', () => {
    assert.equal(isSettingsPath('/settings'), true);
    assert.equal(isSettingsPath('/settings/currency'), true);
    assert.equal(isSettingsPath('/settings/tax'), true);
    assert.equal(isSettingsPath('/settings/data'), true);
    assert.equal(isSettingsPath('/'), false);
    assert.equal(isSettingsPath('/activities'), false);
    assert.equal(isSettingsPath('/settings-legacy'), false);
    assert.equal(isSettingsPath(null), false);
});

test('getVisibleSettingsSections enforces role visibility rules', () => {
    const adminSections = getVisibleSettingsSections('ADMIN').map((s) => s.id);
    assert.deepEqual(adminSections, ['general', 'appearance', 'currency', 'accounts', 'tax', 'users', 'data', 'sentinel']);

    const editorSections = getVisibleSettingsSections('editor').map((s) => s.id);
    assert.deepEqual(editorSections, ['general', 'appearance', 'currency', 'accounts', 'tax', 'users']);

    const viewerSections = getVisibleSettingsSections('VIEWER').map((s) => s.id);
    assert.deepEqual(viewerSections, ['general', 'appearance', 'currency', 'users']);

    assert.deepEqual(
        getVisibleSettingsSections(undefined).map((s) => s.id),
        ['general', 'appearance', 'currency', 'users']
    );
});

test('groupSettingsSections groups visible sections cleanly and omits empty groups', () => {
    const adminGroups = groupSettingsSections(getVisibleSettingsSections('ADMIN'));
    assert.deepEqual(
        adminGroups.map((g) => g.label),
        ['Workspace', 'Portfolio & Tax', 'Administration']
    );
    assert.deepEqual(adminGroups[1].items.map((i) => i.id), ['accounts', 'tax']);

    const viewerGroups = groupSettingsSections(getVisibleSettingsSections('VIEWER'));
    assert.deepEqual(
        viewerGroups.map((g) => g.label),
        ['Workspace', 'Administration']
    );
});

test('getActiveSettingsSection resolves active route with safe fallback', () => {
    assert.equal(getActiveSettingsSection('/settings').id, 'general');
    assert.equal(getActiveSettingsSection('/settings/appearance').id, 'appearance');
    assert.equal(getActiveSettingsSection('/settings/currency').id, 'currency');
    assert.equal(getActiveSettingsSection('/settings/accounts').id, 'accounts');
    assert.equal(getActiveSettingsSection('/settings/tax').id, 'tax');
    assert.equal(getActiveSettingsSection('/settings/users').id, 'users');
    assert.equal(getActiveSettingsSection('/settings/data').id, 'data');
    assert.equal(getActiveSettingsSection('/settings/sentinel').id, 'sentinel');
    assert.equal(getActiveSettingsSection('/unknown').id, 'general');
});
