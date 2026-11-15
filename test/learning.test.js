const test = require('node:test');
const assert = require('node:assert/strict');
const learning = require('../src/shared/learning.js');
const config = require('../src/shared/config.js');

const THRESHOLD = 3;
const NEXT = { key: 'role=button|next', anchor: 'role=button', role: 'button', label: 'next', eligible: true };
const HELP = { key: 'role=link|help', anchor: 'role=link', role: 'link', label: 'help', eligible: false };

function act(site, action, now, extra = {}) {
  return learning.applyUserAction(site, { sig: 'login', description: 'Sign in', action, now, ...extra });
}

test('the same action three times in a row makes a step automatic', () => {
  let site = learning.emptySite();
  site = act(site, NEXT, 1);
  site = act(site, NEXT, 2);
  assert.equal(learning.canAutoRun(site.steps.login, THRESHOLD, 100_000), false);
  site = act(site, NEXT, 3);
  assert.equal(site.steps.login.choice.count, 3);
  assert.equal(learning.canAutoRun(site.steps.login, THRESHOLD, 100_000), true);
});

test('a different choice resets the streak', () => {
  let site = learning.emptySite();
  for (const now of [1, 2, 3]) site = act(site, NEXT, now);
  site = act(site, HELP, 4);
  assert.deepEqual(site.steps.login.choice, { key: HELP.key, count: 1, updatedAt: 4 });
  site = act(site, NEXT, 5);
  assert.equal(site.steps.login.choice.count, 1);
});

test('ineligible actions are learned but never auto-run', () => {
  let site = learning.emptySite();
  for (const now of [1, 2, 3]) site = act(site, HELP, now);
  assert.equal(learning.canAutoRun(site.steps.login, THRESHOLD, 100_000), false);
});

test('a step is not auto-run twice within the loop window', () => {
  let site = learning.emptySite();
  for (const now of [1, 2, 3]) site = act(site, NEXT, now);
  site = learning.applyAutoAction(site, 'login', 50_000);
  assert.equal(site.steps.login.choice.count, 3, 'auto actions do not grow the streak');
  assert.equal(learning.canAutoRun(site.steps.login, THRESHOLD, 50_000 + config.LOOP_WINDOW_MS - 1), false);
  assert.equal(learning.canAutoRun(site.steps.login, THRESHOLD, 50_000 + config.LOOP_WINDOW_MS), true);
});

test('going back right after an auto action demotes that step', () => {
  let site = learning.emptySite();
  for (const now of [1, 2, 3]) site = act(site, NEXT, now);
  site = learning.applyAutoAction(site, 'login', 1_000);

  const back = { key: 'role=link|verify with something else', anchor: 'role=link', role: 'link', label: 'verify with something else', eligible: false };
  site = learning.applyUserAction(site, { sig: 'push', description: 'Push', action: back, isBack: true, now: 2_000 });
  assert.equal(site.steps.login.choice.count, 0);
  assert.equal(site.lastAuto, null);
});

test('a back action long after the auto action leaves the step alone', () => {
  let site = learning.emptySite();
  for (const now of [1, 2, 3]) site = act(site, NEXT, now);
  site = learning.applyAutoAction(site, 'login', 1_000);
  site = learning.applyUserAction(site, {
    sig: 'push',
    description: 'Push',
    action: HELP,
    isBack: true,
    now: 1_000 + config.DEMOTE_WINDOW_MS,
  });
  assert.equal(site.steps.login.choice.count, 3);
});

test('browser back navigation demotes the last auto step', () => {
  let site = learning.emptySite();
  for (const now of [1, 2, 3]) site = act(site, NEXT, now);
  site = learning.applyAutoAction(site, 'login', 1_000);
  site = learning.applyBackNavigation(site, 3_000);
  assert.equal(site.steps.login.choice.count, 0);
});

test('usernames and checkbox states are learned with the same streak rule', () => {
  let site = learning.emptySite();
  const toggles = [{ key: 'name=rememberMe|keep me signed in', label: 'keep me signed in', value: 'on' }];
  for (const now of [1, 2]) site = act(site, NEXT, now, { username: 'me@corp.com', toggles });
  assert.equal(learning.learnedUsername(site, THRESHOLD), null);

  site = act(site, NEXT, 3, { username: 'me@corp.com', toggles });
  assert.equal(learning.learnedUsername(site, THRESHOLD), 'me@corp.com');
  assert.deepEqual(learning.learnedToggles(site.steps.login, THRESHOLD), [{ key: toggles[0].key, checked: true }]);

  site = act(site, NEXT, 4, { username: 'other@corp.com' });
  assert.equal(learning.learnedUsername(site, THRESHOLD), null);
});

test('per-site threshold overrides the global one', () => {
  assert.equal(learning.effectiveThreshold({ threshold: 5 }, { threshold: 3 }), 5);
  assert.equal(learning.effectiveThreshold({ threshold: null }, { threshold: 2 }), 2);
});

test('stats count recorded and automatic actions, including sites saved before stats existed', () => {
  const { stats: _ignored, ...oldSite } = learning.emptySite();
  let site = act(oldSite, NEXT, 1);
  site = act(site, NEXT, 2);
  site = learning.applyAutoAction(site, 'login', 3);
  assert.deepEqual(site.stats, { recorded: 2, auto: 1 });
  assert.equal(site.steps.login.autoCount, 1);
});
