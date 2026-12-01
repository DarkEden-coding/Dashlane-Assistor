// Guardrails and page heuristics. Edit the pattern lists here to tune what the
// extension treats as a login step and what it is allowed to click on its own.
// All patterns are tested against lowercase, whitespace-collapsed text.
(function (root) {
  'use strict';

  const load = (name) => (typeof module === 'object' ? require(`./${name}.js`) : root.DA[name]);
  const text = load('text');

  // Buttons/links that look like a login step. Used to tell login screens apart from other pages.
  const AUTH_ACTION_PATTERNS = [
    /^(next|continue|proceed|submit|ok|done)\b/,
    /\b(sign|log) ?in\b/,
    /\blogin\b/,
    /\bverify\b/,
    /\bauthenticate\b/,
    /\bsend (a )?push\b/,
    /\bpush notification\b/,
    /\bsend (me )?(a |the )?code\b/,
    /\bpass ?key\b/,
    /\bsecurity key\b/,
    /\bbiometric\b/,
    /\b(face id|touch id|windows hello)\b/,
    /\bokta verify\b/,
    /\bfastpass\b/,
    /\b(keep me|stay) signed in\b/,
    /\bremember (me|this device|this browser)\b/,
    /^select\b.*\b(email|phone|sms|voice|password|authenticator)\b/,
    /^(use|choose) (this|your|my) (account|passkey)\b/,
  ];

  // Never replay anything matching these, even if it was recorded.
  const DANGER_PATTERNS = [
    /\b(pay|payment|purchase|buy|checkout|check out|order|donate|subscribe|unsubscribe|upgrade|renew|billing)\b/,
    /\b(delete|remove|erase|destroy|deactivate|disable|revoke|terminate|close (my )?account)\b/,
    /\b(transfer|withdraw|send money|wire)\b/,
    /\bcancel\b/,
    /\b(sign|log) ?out\b/,
    /\blogout\b/,
    /\b(sign ?up|register|create (an |new )?account|enroll|set ?up)\b/,
    /\b(forgot|reset|recover|unlock account)\b/,
    /\b(deny|reject|report|not me|wasn'?t me)\b/,
    /\b(accept|agree|consent)\b/,
  ];

  // "Go back / pick something else" actions. Never recorded or replayed, so a replayed
  // flow can't loop back on itself.
  const BACK_ACTION_PATTERNS = [
    /^(back|go back|previous)\b/,
    /\bback to\b/,
    /\b(verify|sign in) with something else\b/,
    /\btry another (way|method)\b/,
    /\b(use|choose|select) (a )?(different|another) (account|method|way|option)\b/,
    /\bsign in (with|as) (a )?different\b/,
    /\bnot you\b/,
    /\bswitch (account|user)\b/,
    /\bchange (account|user|email|username)\b/,
  ];

  // "Keep me signed in"-style checkboxes whose state is recorded per step.
  const REMEMBER_PATTERNS = [
    /\b(keep me|stay|remain) (signed|logged) in\b/,
    /\bremember (me|my|this device|this browser|username)\b/,
    /\bdon'?t ask (me )?again\b/,
    /\bsend push automatically\b/,
    // Attribute-style names such as name="rememberMe" or "remember_me".
    /\b(remember|keep)[_-]?me\b/,
  ];

  // Heading context that makes a bare "Yes" button an auth step (e.g. Microsoft "Stay signed in?").
  const STAY_SIGNED_IN_HEADING = /\b(stay|keep me) signed in\b|\bremember\b/;
  // Headings that mark a page as login-like even without inputs.
  const LOGIN_HEADING = /\b(sign ?in|log ?in|verify|verification|authenticat|password|passkey|security method|two-step|2-step|mfa|stay signed in)\b|\b(choose|pick) an account\b/;
  // Buttons whose presence alone marks a page as login-like.
  const STRONG_AUTH_LABEL = /\bpass ?key\b|\bsecurity key\b|\bsend (a )?push\b|\bpush notification\b|\bokta verify\b|\bfastpass\b/;

  // Buttons that start a WebAuthn prompt, which Dashlane answers with its "Log in with Dashlane" dialog.
  const PASSKEY_LABEL = /\bpass ?key\b|\bsecurity key\b|\bbiometric\b|\btouch id\b|\bface id\b|\bwindows hello\b/;

  const isPasskeyAction = (label) => PASSKEY_LABEL.test(text.normalizeLabel(label));

  const matchesAny = (patterns, value) => patterns.some((pattern) => pattern.test(value));

  function isDangerous(label) {
    return matchesAny(DANGER_PATTERNS, text.normalizeLabel(label));
  }

  function isBackAction(label) {
    return matchesAny(BACK_ACTION_PATTERNS, text.normalizeLabel(label));
  }

  function isRememberLabel(label) {
    return matchesAny(REMEMBER_PATTERNS, text.normalizeLabel(label));
  }

  function isAuthAction(label, heading = '') {
    const normalized = text.normalizeLabel(label);
    if (matchesAny(AUTH_ACTION_PATTERNS, normalized)) return true;
    return normalized === 'yes' && STAY_SIGNED_IN_HEADING.test(text.normalizeLabel(heading));
  }

  /** The single gate for recording and replaying a click. */
  function isReplayable(label) {
    return !isDangerous(label) && !isBackAction(label);
  }

  /**
   * Classify a text-like input from its attributes.
   * @param {{type?: string, autocomplete?: string, hints?: string}} field
   * @returns {'password'|'otp'|'identifier'|null}
   */
  function classifyField({ type = 'text', autocomplete = '', hints = '' }) {
    const kind = type.toLowerCase();
    const ac = autocomplete.toLowerCase();
    const hint = hints.toLowerCase();
    if (kind === 'password') return 'password';
    if (!['text', 'email', 'tel', 'number', ''].includes(kind)) return null;
    if (ac.includes('one-time-code') || /\b(otp|totp|mfa|passcode|one.?time|verification code|security code|code)\b/.test(hint)) {
      return 'otp';
    }
    if (kind === 'email' || /\b(username|email)\b/.test(ac)) return 'identifier';
    if (kind === 'text' && /user|e-?mail|login|identifier|signin/.test(hint) && !/search/.test(hint)) return 'identifier';
    return null;
  }

  /**
   * Decide whether a page state is a login step worth recording.
   * @param {{fields: string[], heading: string, labels: string[]}} snapshot
   */
  function isLoginLike({ fields, heading, labels }) {
    if (fields.includes('password') || fields.includes('otp')) return true;
    if (LOGIN_HEADING.test(text.normalizeLabel(heading))) return true;
    if (labels.some((label) => STRONG_AUTH_LABEL.test(label))) return true;
    return fields.includes('identifier') && labels.some((label) => isAuthAction(label) && !isDangerous(label));
  }

  /** Blocklist entries are hostnames ("example.com", "*.example.com" or a URL); subdomains match too. */
  function isBlocked(hostname, blocklist = []) {
    const host = hostname.toLowerCase();
    return blocklist.some((entry) => {
      const domain = String(entry)
        .trim()
        .toLowerCase()
        .replace(/^[a-z]+:\/\//, '')
        .replace(/^\*\./, '')
        .replace(/[/:].*$/, '');
      return domain !== '' && (host === domain || host.endsWith(`.${domain}`));
    });
  }

  const api = {
    AUTH_ACTION_PATTERNS,
    DANGER_PATTERNS,
    BACK_ACTION_PATTERNS,
    REMEMBER_PATTERNS,
    isDangerous,
    isBackAction,
    isRememberLabel,
    isAuthAction,
    isReplayable,
    classifyField,
    isLoginLike,
    isPasskeyAction,
    isBlocked,
  };

  if (typeof module === 'object') module.exports = api;
  else (root.DA = root.DA || {}).rules = api;
})(globalThis);
