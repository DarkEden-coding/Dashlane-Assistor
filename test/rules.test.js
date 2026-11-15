const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../src/shared/rules.js');

const button = (label, extra = {}) => ({ label: label.toLowerCase(), ...extra });

test('auth-step buttons are auto-clickable', () => {
  for (const label of [
    'Next',
    'Continue',
    'Sign in',
    'Log In',
    'Verify',
    'Submit',
    'Send push',
    'Select to get a push notification to the Okta Verify app.',
    'Sign in with a passkey',
    'Use passkey',
    'Security key or biometric authenticator',
    'Sign in with Okta FastPass',
    'Open Okta Verify',
    'Keep me signed in',
  ]) {
    assert.equal(rules.isAutoClickable(button(label)), true, label);
  }
});

test('dangerous, back and unrelated buttons are never auto-clickable', () => {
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
    'Help',
  ]) {
    assert.equal(rules.isAutoClickable(button(label)), false, label);
  }
});

test('context-dependent buttons: "Yes" and account tiles', () => {
  assert.equal(rules.isAutoClickable(button('Yes'), 'Stay signed in?'), true);
  assert.equal(rules.isAutoClickable(button('Yes'), 'Delete this file?'), false);
  assert.equal(rules.isAutoClickable(button('Jane Doe jane@corp.com'), 'Choose an account'), true);
  assert.equal(rules.isAutoClickable(button('Jane Doe jane@corp.com'), 'Inbox'), false);
  assert.equal(rules.isAutoClickable(button('Jane Doe', { identifier: 'jane@corp.com' })), true);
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
