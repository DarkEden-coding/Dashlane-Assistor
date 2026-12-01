// Tunable timings and limits. Loaded first by every extension context.
(function (root) {
  'use strict';

  const config = {
    // A recording stops on its own after this long, in case Stop is never pressed.
    RECORDING_MAX_MS: 10 * 60_000,
    // Never replay the same step again within this window (avoids loops on error pages).
    LOOP_WINDOW_MS: 10_000,
    // How long to give Dashlane to fill the identifier before we type the recorded username.
    USERNAME_WAIT_MS: 400,
    // After typing the username, re-apply it if a script overwrites it within this window.
    USERNAME_GUARD_MS: 3_000,
    // Max wait for Dashlane to fill password/identifier/OTP fields before a replayed click.
    FIELD_FILL_TIMEOUT_MS: 5_000,
    // How often a frame may tell the helper that a passkey prompt may come.
    PASSKEY_WATCH_THROTTLE_MS: 5_000,
    // Max wait for the recorded button to render (SPA widgets render in stages).
    TARGET_WAIT_MS: 2_000,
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
