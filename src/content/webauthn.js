// Runs in the page's own JavaScript world. Tells the content script when the page asks for a
// passkey, which is when Dashlane shows its "Log in with Dashlane" prompt. Credentials are
// passed through untouched; only the fact that a request started is reported.
//
// Dashlane overrides navigator.credentials too, and extensions' page scripts run in no fixed
// order. So both the prototype methods and any own property on navigator.credentials are
// wrapped, including one assigned after this script ran.
(function () {
  'use strict';

  const container = window.CredentialsContainer && window.CredentialsContainer.prototype;
  const credentials = navigator.credentials;
  if (!container || !credentials) return;

  const wrapped = new WeakMap(); // original -> wrapper
  const wrappers = new WeakSet();

  function report(options) {
    // Conditional (autofill) requests show nothing until the user picks a passkey themselves.
    if (options && options.publicKey && options.mediation !== 'conditional') {
      window.postMessage({ source: 'dashlane-assistor', type: 'webauthn' }, '*'); // same window; carries no data
    }
  }

  function wrap(fn) {
    if (typeof fn !== 'function' || wrappers.has(fn)) return fn;
    if (!wrapped.has(fn)) {
      const wrapper = function (options) {
        report(options);
        return fn.apply(this, arguments);
      };
      wrappers.add(wrapper);
      wrapped.set(fn, wrapper);
    }
    return wrapped.get(fn);
  }

  for (const name of ['get', 'create']) {
    if (typeof container[name] === 'function') container[name] = wrap(container[name]);

    const own = Object.getOwnPropertyDescriptor(credentials, name);
    if (own && !own.configurable) continue;
    let current = own ? ('value' in own ? own.value : own.get && own.get.call(credentials)) : undefined;
    try {
      Object.defineProperty(credentials, name, {
        configurable: true,
        enumerable: own ? own.enumerable : false,
        get() {
          return current === undefined ? container[name] : wrap(current);
        },
        set(value) {
          current = value;
        },
      });
    } catch {
      // Leave navigator.credentials alone if it can't be redefined.
    }
  }
})();
