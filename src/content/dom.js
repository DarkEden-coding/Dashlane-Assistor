// DOM reading and writing for the content script: deep queries through open shadow
// roots, accessible names, login-field detection and page snapshots.
(function (root) {
  'use strict';

  const { config, rules, actions } = root.DA;

  const CLICKABLE_SELECTOR = [
    'button',
    'a[href]',
    'a[role]',
    'input[type="submit"]',
    'input[type="button"]',
    'input[type="image"]',
    '[role="button"]',
    '[role="link"]',
    '[role="option"]',
    '[role="menuitem"]',
    '[data-identifier]',
    '[data-email]',
  ].join(',');

  // Okta's widget heading first, then the usual heading elements.
  const HEADING_SELECTORS = ['[data-se="o-form-head"]', '#okta-sign-in h1, #okta-sign-in h2', 'h1', 'h2', '[role="heading"]'];

  /** querySelectorAll that also searches open shadow roots. */
  function deepQueryAll(scope, selector) {
    const results = [...scope.querySelectorAll(selector)];
    for (const element of scope.querySelectorAll('*')) {
      if (element.shadowRoot) results.push(...deepQueryAll(element.shadowRoot, selector));
    }
    return results;
  }

  function isVisible(element) {
    if (typeof element.checkVisibility === 'function') {
      if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isDisabled(element) {
    return element.disabled === true || element.getAttribute('aria-disabled') === 'true';
  }

  function textOf(element) {
    return (element.textContent || '').replace(/\s+/g, ' ').trim();
  }

  /** Simplified accessible name: aria-label, aria-labelledby, <label>, value, text, title, alt. */
  function accessibleName(element) {
    const ariaLabel = element.getAttribute('aria-label');
    if (ariaLabel && ariaLabel.trim()) return ariaLabel;

    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy) {
      const scope = element.getRootNode();
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => scope.getElementById && scope.getElementById(id))
        .filter(Boolean)
        .map(textOf);
      if (parts.join('').trim()) return parts.join(' ');
    }

    if (element.labels && element.labels.length) return [...element.labels].map(textOf).join(' ');
    if (element.tagName === 'INPUT' && ['submit', 'button'].includes(element.type)) return element.value;

    const content = textOf(element);
    if (content) return content;

    const image = element.querySelector && element.querySelector('img[alt]');
    return element.getAttribute('title') || element.getAttribute('alt') || (image ? image.alt : '');
  }

  function roleOf(element) {
    const explicit = element.getAttribute('role');
    if (explicit) return explicit;
    if (element.tagName === 'A') return 'link';
    if (element.tagName === 'INPUT' && element.type === 'checkbox') return 'checkbox';
    return 'button';
  }

  function describe(element) {
    return actions.makeDescriptor({
      role: roleOf(element),
      label: accessibleName(element),
      se: element.getAttribute('data-se'),
      testid: element.getAttribute('data-testid') || element.getAttribute('data-test-id'),
      identifier: element.getAttribute('data-identifier') || element.getAttribute('data-email'),
      id: element.id,
      name: element.getAttribute('name'),
    });
  }

  function isToggle(element) {
    const role = element.getAttribute('role');
    if (['checkbox', 'switch', 'radio'].includes(role)) return true;
    return element.tagName === 'INPUT' && ['checkbox', 'radio'].includes(element.type);
  }

  /** The clickable element an event was aimed at, looking through shadow DOM. */
  function clickableFromEvent(event) {
    for (const node of event.composedPath()) {
      if (!(node instanceof Element)) continue;
      if (isToggle(node)) return null;
      if (node.matches(CLICKABLE_SELECTOR)) return node;
    }
    return null;
  }

  function defaultSubmitButton(form) {
    return form.querySelector('button[type="submit"], button:not([type]), input[type="submit"]');
  }

  function fieldKind(input) {
    if (input.type === 'checkbox') {
      const label = `${accessibleName(input)} ${input.name || ''} ${input.id || ''}`;
      return rules.isRememberLabel(label) ? 'remember' : null;
    }
    const hints = [input.name, input.id, input.placeholder, input.getAttribute('aria-label'), accessibleName(input)].join(' ');
    return rules.classifyField({ type: input.type, autocomplete: input.getAttribute('autocomplete') || '', hints });
  }

  /** Okta and others hide the real checkbox behind a styled label; treat either as visible. */
  function isCheckboxVisible(input) {
    return isVisible(input) || [...(input.labels || [])].some(isVisible);
  }

  /** Visible login inputs grouped by kind. */
  function findLoginInputs(doc) {
    const groups = { identifier: [], password: [], otp: [], remember: [] };
    for (const input of deepQueryAll(doc, 'input')) {
      const kind = fieldKind(input);
      if (!kind) continue;
      const visible = kind === 'remember' ? isCheckboxVisible(input) : isVisible(input);
      if (visible && !isDisabled(input)) groups[kind].push(input);
    }
    return groups;
  }

  function findHeading(doc) {
    for (const selector of HEADING_SELECTORS) {
      const heading = deepQueryAll(doc, selector).find((element) => isVisible(element) && textOf(element));
      if (heading) return textOf(heading);
    }
    return '';
  }

  /**
   * Descriptors of visible clickables; each carries its element as `.element`.
   * Disabled ones are included and flagged: a "Continue" that only enables once the email is in
   * still tells us this is a login screen, but it can't be clicked yet.
   */
  function findClickables(doc) {
    return deepQueryAll(doc, CLICKABLE_SELECTOR)
      .filter((element) => !isToggle(element) && isVisible(element))
      .slice(0, config.MAX_CLICKABLES)
      .map((element) => Object.assign(describe(element), { element, disabled: isDisabled(element) }))
      .filter((descriptor) => descriptor.label || !descriptor.anchor.startsWith('role='));
  }

  /**
   * Everything the content script needs about the current screen.
   * `plain` is the serializable part used for signatures and rules.
   */
  function takeSnapshot(doc) {
    const inputs = findLoginInputs(doc);
    const all = findClickables(doc);
    const clickables = all.filter((descriptor) => !descriptor.disabled);
    const fields = ['identifier', 'password', 'otp'].filter((kind) => inputs[kind].length > 0);
    const plain = {
      path: location.pathname,
      heading: findHeading(doc),
      fields,
      labels: all.map((descriptor) => descriptor.label),
    };
    return { plain, loginLike: rules.isLoginLike(plain), inputs, clickables };
  }

  /** Set a value the way frameworks (React, Backbone/Okta) notice it. */
  function setInputValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  root.DA.dom = {
    describe,
    isToggle,
    clickableFromEvent,
    defaultSubmitButton,
    findLoginInputs,
    takeSnapshot,
    setInputValue,
  };
})(globalThis);
