// Runs in the page's own JavaScript world. Tells the content script when the page asks for a
// passkey, which is when Dashlane shows its "Log in with Dashlane" prompt. Credentials are
// passed through untouched; only the fact that a request started is reported.
(function () {
  'use strict';

  const container = window.CredentialsContainer && window.CredentialsContainer.prototype;
  if (!container || typeof container.get !== 'function') return;
  const originalGet = container.get;

  container.get = function get(options) {
    // Conditional (autofill) requests show nothing until the user picks a passkey themselves.
    if (options && options.publicKey && options.mediation !== 'conditional') {
      window.postMessage({ source: 'dashlane-assistor', type: 'webauthn-get' }, '*'); // same window; carries no data
    }
    return originalGet.apply(this, arguments);
  };
})();
