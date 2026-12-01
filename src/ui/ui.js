// Tiny DOM builder for the popup and options pages. Always uses textContent, never
// innerHTML: step descriptions and labels come from arbitrary web pages.
(function (root) {
  'use strict';

  /**
   * h('button', {class: 'link', onclick: fn}, 'Forget')
   * Props starting with "on" become listeners; others become attributes/properties.
   */
  function h(tag, props = {}, ...children) {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
      else if (name in element && name !== 'list') element[name] = value;
      else element.setAttribute(name, value === true ? '' : value);
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      element.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return element;
  }

  const forgetButton = (title, onForget) => h('button', { class: 'icon-btn', title, onclick: onForget }, '×');

  function usernameRow(username, onForget) {
    return h(
      'div',
      { class: 'item' },
      h('div', { class: 'body' }, h('div', { class: 'name', title: username }, username)),
      forgetButton('Forget username', onForget),
    );
  }

  function stepRow(step, onForget) {
    const { rules } = root.DA;
    const action = step.action.label || step.action.anchor;
    const autoCount = step.autoCount ? ` · replayed ${step.autoCount}×` : '';
    return h(
      'div',
      { class: 'item' },
      h(
        'div',
        { class: 'body' },
        h('div', { class: 'name', title: step.description }, step.title || step.description),
        h('div', { class: 'sub' }, `→ ${action}${autoCount}`),
      ),
      rules.isReplayable(step.action.label)
        ? h('span', { class: 'tag auto' }, 'Auto')
        : h('span', { class: 'tag', title: 'This button fails the safety rules' }, 'Manual'),
      forgetButton('Forget step', onForget),
    );
  }

  /** Steps in the order they were recorded. */
  function sortedSteps(site) {
    return Object.entries(site.steps).sort(([, a], [, b]) => (a.recordedAt || 0) - (b.recordedAt || 0));
  }

  (root.DA = root.DA || {}).ui = { h, usernameRow, stepRow, sortedSteps };
})(globalThis);
