// Tunable timings and limits. Loaded first by every extension context.
(function (root) {
  'use strict';

  const config = {
    // Same action this many times in a row at a step makes it automatic.
    DEFAULT_THRESHOLD: 3,
    // Never auto-perform the same step again within this window (avoids loops on error pages).
    LOOP_WINDOW_MS: 10_000,
    // A "back"-style action this soon after an auto action demotes the auto-performed step.
    DEMOTE_WINDOW_MS: 15_000,
    // How long to give Dashlane to fill the identifier before we type the learned username.
    USERNAME_WAIT_MS: 400,
    // After typing the username, re-apply it if a script overwrites it within this window.
    USERNAME_GUARD_MS: 3_000,
    // Max wait for Dashlane to fill password/identifier/OTP fields before an auto click.
    FIELD_FILL_TIMEOUT_MS: 3_000,
    // Max wait for the learned button to render (SPA widgets render in stages).
    TARGET_WAIT_MS: 2_000,
    // Companion app: how long Dashlane gets to fill the password itself before the helper opens its dropdown.
    HELPER_FILL_DELAY_MS: 900,
    POLL_MS: 100,
    EVALUATE_DEBOUNCE_MS: 200,
    // Click + submit events for the same press are recorded once.
    DUPLICATE_RECORD_MS: 1_500,
    MAX_CLICKABLES: 300,
    MAX_USERNAME_LENGTH: 200,
  };

  if (typeof module === 'object') module.exports = config;
  else (root.DA = root.DA || {}).config = config;
})(globalThis);
