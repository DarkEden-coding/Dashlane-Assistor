const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../src/shared/rules.js');

test('login actions can be recorded and replayed', () => {
  for (const label of [
    'Next',
    'Sign in',
    'Send push',
    'Sign in with a passkey',
    'Yes',
    'Jane Doe jane@corp.com',
    'Keep me signed in',
  ]) {
    assert.equal(rules.isReplayable(label), true, label);
  }
});

test('dangerous and back actions are never replayed', () => {
  for (const label of [
    'Pay now',
    'Buy and sign in',
    'Delete account',
    'Remove passkey',
    'Transfer funds',
    'Cancel subscription',
    'Sign out',
    'Forgot password?',
    'Create account',
    'Back to sign in',
    'Verify with something else',
    'Sign in with a different account',
  ]) {
    assert.equal(rules.isReplayable(label), false, label);
  }
});

test('auth-step buttons are recognised', () => {
  for (const label of ['Next', 'Continue', 'Sign in', 'Verify', 'Send push', 'Open Okta Verify', 'Keep me signed in']) {
    assert.equal(rules.isAuthAction(label), true, label);
  }
  assert.equal(rules.isAuthAction('Yes', 'Stay signed in?'), true);
  assert.equal(rules.isAuthAction('Yes', 'Delete this file?'), false);
  assert.equal(rules.isAuthAction('Help'), false);
});

test('field classification', () => {
  assert.equal(rules.classifyField({ type: 'password', hints: 'credentials.passcode' }), 'password');
  assert.equal(rules.classifyField({ type: 'text', autocomplete: 'username', hints: 'identifier input28' }), 'identifier');
  assert.equal(rules.classifyField({ type: 'email' }), 'identifier');
  assert.equal(rules.classifyField({ type: 'text', hints: 'credentials.passcode Enter code' }), 'otp');
  assert.equal(rules.classifyField({ type: 'text', autocomplete: 'one-time-code' }), 'otp');
  assert.equal(rules.classifyField({ type: 'text', hints: 'search users' }), null);
  assert.equal(rules.classifyField({ type: 'checkbox', hints: 'rememberMe' }), null);
});

test('login-like pages', () => {
  assert.equal(rules.isLoginLike({ fields: ['password'], heading: '', labels: [] }), true);
  assert.equal(rules.isLoginLike({ fields: [], heading: 'Verify it’s you with a security method', labels: ['select'] }), true);
  assert.equal(rules.isLoginLike({ fields: [], heading: '', labels: ['sign in with a passkey'] }), true);
  assert.equal(rules.isLoginLike({ fields: ['identifier'], heading: 'Sign up for our newsletter', labels: ['subscribe'] }), false);
  assert.equal(rules.isLoginLike({ fields: [], heading: 'Products', labels: ['buy now'] }), false);
});

test('blocklist matches hosts and subdomains', () => {
  const list = ['example.com', '*.bank.test', 'https://other.org/login'];
  assert.equal(rules.isBlocked('example.com', list), true);
  assert.equal(rules.isBlocked('login.example.com', list), true);
  assert.equal(rules.isBlocked('notexample.com', list), false);
  assert.equal(rules.isBlocked('secure.bank.test', list), true);
  assert.equal(rules.isBlocked('other.org', list), true);
});
