// Text normalization shared by rules, signatures and action descriptors.
(function (root) {
  'use strict';

  const EMAIL_PATTERN = /[^\s@]+@[^\s@]+\.[^\s@]+/g;

  /** Lowercase, collapse whitespace, drop trailing punctuation, cap length. */
  function normalizeLabel(value, maxLength = 100) {
    return String(value ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .replace(/[\s.:…!?]+$/u, '')
      .slice(0, maxLength);
  }

  function containsEmail(value) {
    return new RegExp(EMAIL_PATTERN.source).test(String(value ?? ''));
  }

  function stripEmails(value) {
    return String(value ?? '').replace(EMAIL_PATTERN, '');
  }

  const api = { normalizeLabel, containsEmail, stripEmails };

  if (typeof module === 'object') module.exports = api;
  else (root.DA = root.DA || {}).text = api;
})(globalThis);
