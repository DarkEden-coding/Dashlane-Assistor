const test = require('node:test');
const assert = require('node:assert/strict');
const signature = require('../src/shared/signature.js');
const actions = require('../src/shared/actions.js');

test('path normalization hides ids and tokens', () => {
  assert.equal(signature.normalizePath('/app/salesforce/exk1abc2def3GHI/sso/saml'), '/app/salesforce/*/sso/saml');
  assert.equal(signature.normalizePath('/signin/verify/okta_verify/push'), '/signin/verify/okta_verify/push');
  assert.equal(signature.normalizePath('/users/12345/login'), '/users/*/login');
  assert.equal(signature.normalizePath('/s/3f2a9c1e-77aa-4b1e-9f00-123456789abc/'), '/s/*');
});

test('signature ignores field order, emails and digits in the heading', () => {
  const a = signature.buildSignature({ path: '/oauth2/v1/authorize', heading: 'Sign In', fields: ['password', 'identifier'] });
  const b = signature.buildSignature({ path: '/oauth2/v1/authorize', heading: '  sign in ', fields: ['identifier', 'password'] });
  assert.equal(a, b);

  const c = signature.buildSignature({ path: '/', heading: 'Welcome jane@corp.com', fields: [] });
  const d = signature.buildSignature({ path: '/', heading: 'Welcome john@corp.com', fields: [] });
  assert.equal(c, d);

  const e = signature.buildSignature({ path: '/', heading: 'Enter the 6-digit code', fields: ['otp'] });
  const f = signature.buildSignature({ path: '/', heading: 'Enter the 8-digit code', fields: ['otp'] });
  assert.equal(e, f);
});

test('different screens get different signatures', () => {
  const identify = signature.buildSignature({ path: '/oauth2/v1/authorize', heading: 'Sign In', fields: ['identifier'] });
  const select = signature.buildSignature({ path: '/oauth2/v1/authorize', heading: 'Verify it’s you with a security method', fields: [] });
  const push = signature.buildSignature({ path: '/oauth2/v1/authorize', heading: 'Get a push notification', fields: [] });
  assert.equal(new Set([identify, select, push]).size, 3);
});

test('without a heading, button labels identify the screen', () => {
  const a = signature.buildSignature({ path: '/', heading: '', fields: [], labels: ['Use passkey', 'Next'] });
  const b = signature.buildSignature({ path: '/', heading: '', fields: [], labels: ['next', 'use passkey'] });
  const c = signature.buildSignature({ path: '/', heading: '', fields: [], labels: ['Send push'] });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('action matching prefers exact keys and refuses ambiguity', () => {
  const okta = actions.makeDescriptor({ se: 'button', label: 'Select to get a push notification to the Okta Verify app.' });
  const email = actions.makeDescriptor({ se: 'button', label: 'Select to get a verification email.' });
  assert.equal(actions.findMatch(okta, [email, okta]), okta);

  // Okta-style generated id: ignored, so a fresh page load still matches by label.
  const stored = actions.makeDescriptor({ id: 'input28', label: 'Next' });
  const live = actions.makeDescriptor({ id: 'input31', label: 'Next' });
  assert.equal(actions.findMatch(stored, [live]), live);

  // Relabelled button with the same data-se still matches when unique.
  const relabelled = actions.makeDescriptor({ se: 'send-push', label: 'Push senden' });
  assert.equal(actions.findMatch(actions.makeDescriptor({ se: 'send-push', label: 'Send push' }), [relabelled]), relabelled);

  // Two identical "Next" buttons: no guess.
  const twin = actions.makeDescriptor({ label: 'Next' });
  assert.equal(actions.findMatch(twin, [{ ...twin }, { ...twin }]), null);
});
