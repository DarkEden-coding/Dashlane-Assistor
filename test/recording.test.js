const test = require('node:test');
const assert = require('node:assert/strict');
const recording = require('../src/shared/recording.js');
const config = require('../src/shared/config.js');

const NEXT = { key: 'role=button|next', anchor: 'role=button', role: 'button', label: 'next' };
const PUSH = { key: 'se=send-push|send push', anchor: 'se=send-push', role: 'button', label: 'send push' };

function record(site, recordingId, sig, action, now, extra = {}) {
  return recording.recordAction(site, { recordingId, sig, description: sig, title: sig, path: '/', action, now, ...extra });
}

test('a recorded step replays straight away', () => {
  const site = record(recording.emptySite(), 'r1', 'login', NEXT, 1);
  assert.equal(recording.canReplay(site.steps.login, 100_000), true);
  assert.equal(recording.canReplay(site.steps.other, 100_000), false);
});

test('steps of one recording accumulate; the last click on a screen wins', () => {
  let site = record(recording.emptySite(), 'r1', 'login', PUSH, 1, { username: 'jdoe@corp.com' });
  site = record(site, 'r1', 'login', NEXT, 2);
  site = record(site, 'r1', 'push', PUSH, 3);
  assert.deepEqual(Object.keys(site.steps), ['login', 'push']);
  assert.deepEqual(site.steps.login.action, NEXT);
  assert.equal(site.username, 'jdoe@corp.com', 'a click without a username keeps the recorded one');
});

test('a new recording replaces the previous one for that site', () => {
  let site = record(recording.emptySite(), 'r1', 'login', NEXT, 1, { username: 'old@corp.com' });
  site = { ...site, paused: true };
  site = record(site, 'r2', 'push', PUSH, 2);
  assert.deepEqual(Object.keys(site.steps), ['push']);
  assert.equal(site.username, null);
  assert.equal(site.paused, true, 'site settings survive a re-recording');
});

test('checkbox state is stored with the step', () => {
  const toggles = [{ key: 'name=remember|keep me signed in', label: 'keep me signed in', checked: true }];
  const site = record(recording.emptySite(), 'r1', 'login', NEXT, 1, { toggles });
  assert.deepEqual(recording.recordedToggles(site.steps.login), [{ key: toggles[0].key, checked: true }]);
});

test('a step is not replayed twice within the loop window', () => {
  let site = record(recording.emptySite(), 'r1', 'login', NEXT, 1);
  site = recording.applyAutoAction(site, 'login', 50_000);
  assert.equal(site.steps.login.autoCount, 1);
  assert.equal(site.stats.auto, 1);
  assert.equal(recording.canReplay(site.steps.login, 50_000 + config.LOOP_WINDOW_MS - 1), false);
  assert.equal(recording.canReplay(site.steps.login, 50_000 + config.LOOP_WINDOW_MS), true);
});

test('recording applies to its own tab until it times out', () => {
  const session = { id: 'r1', tabId: 7, startedAt: 1_000 };
  assert.equal(recording.isRecordingTab(session, 7, 2_000), true);
  assert.equal(recording.isRecordingTab(session, 8, 2_000), false);
  assert.equal(recording.isRecordingTab(session, 7, 1_000 + config.RECORDING_MAX_MS), false);
  assert.equal(recording.isRecordingTab(null, 7, 2_000), false);
});

test('recording also covers sign-in popups opened from its tab', () => {
  const session = { id: 'r1', tabId: 7, tabIds: [7, 12], startedAt: 1_000 };
  assert.equal(recording.isRecordingTab(session, 12, 2_000), true);
  assert.equal(recording.isRecordingTab(session, 8, 2_000), false);
  assert.equal(recording.isRecordingTab(session, 12, 1_000 + config.RECORDING_MAX_MS), false);
});

test('data from the old streak learner is dropped', () => {
  const old = { paused: true, threshold: 3, steps: { login: { action: NEXT, choice: { key: NEXT.key, count: 3 } } } };
  assert.deepEqual(recording.upgradeSite(old), recording.emptySite());
  const current = record(recording.emptySite(), 'r1', 'login', NEXT, 1);
  assert.deepEqual(recording.upgradeSite(current), current);
});

test('a screen recorded under one path is found under another', () => {
  let site = record(recording.emptySite(), 'r1', '/app/*/*/sso/saml|sign in|identifier', NEXT, 1);
  site = record(site, 'r1', '/app/*/*/sso/saml|verify it\'s you|', PUSH, 2);
  assert.equal(recording.findStepSig(site, '/app/*/*/sso/saml|sign in|identifier'), '/app/*/*/sso/saml|sign in|identifier');
  assert.equal(recording.findStepSig(site, '/oauth2/v1/authorize|sign in|identifier'), '/app/*/*/sso/saml|sign in|identifier');
  assert.equal(recording.findStepSig(site, '/oauth2/v1/authorize|sign in|identifier,password'), null, 'different fields');
  assert.equal(recording.findStepSig(site, '/oauth2/v1/authorize|welcome|identifier'), null, 'different heading');
});

test('cross-path matching gives up when ambiguous or vague', () => {
  let site = record(recording.emptySite(), 'r1', '/a|sign in|identifier', NEXT, 1);
  site = record(site, 'r1', '/b|sign in|identifier', PUSH, 2);
  site = record(site, 'r1', '/c||b:', PUSH, 3);
  assert.equal(recording.findStepSig(site, '/d|sign in|identifier'), null);
  assert.equal(recording.findStepSig(site, '/d||b:'), null);
});
