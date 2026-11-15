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

  function stepStatus(step, threshold) {
    const { learning } = root.DA;
    if (!step.action.eligible) return 'manual only';
    return learning.isLearned(step.choice, threshold) ? 'auto' : 'learning';
  }

  /** One dot per action needed; filled dots are the current streak. */
  function streakDots(streak, threshold) {
    const count = Math.min(streak ? streak.count : 0, threshold);
    const dots = Array.from({ length: threshold }, (_, i) => h('i', { class: i < count ? 'on' : '' }));
    return h('span', { class: 'dots', title: `${count} of ${threshold} in a row` }, dots);
  }

  const forgetButton = (title, onForget) => h('button', { class: 'icon-btn', title, onclick: onForget }, '×');

  function usernameRow(username, threshold, onForget) {
    const { learning } = root.DA;
    return h(
      'div',
      { class: 'item' },
      h('div', { class: 'body' }, h('div', { class: 'name', title: username.key }, username.key)),
      streakDots(username, threshold),
      learning.isLearned(username, threshold) && h('span', { class: 'tag auto' }, 'Auto'),
      forgetButton('Forget username', onForget),
    );
  }

  function stepRow(step, threshold, onForget) {
    const status = stepStatus(step, threshold);
    const action = step.action.label || step.action.anchor;
    const autoCount = step.autoCount ? ` · done ${step.autoCount}×` : '';
    return h(
      'div',
      { class: 'item' },
      h(
        'div',
        { class: 'body' },
        h('div', { class: 'name', title: step.description }, step.title || step.description),
        h('div', { class: 'sub' }, `→ ${action}${autoCount}`),
      ),
      streakDots(step.choice, threshold),
      status === 'auto' && h('span', { class: 'tag auto' }, 'Auto'),
      status === 'manual only' && h('span', { class: 'tag', title: 'This button fails the safety rules' }, 'Manual'),
      forgetButton('Forget step', onForget),
    );
  }

  /** Steps, most recently used first. */
  function sortedSteps(site) {
    return Object.entries(site.steps).sort(([, a], [, b]) => (b.choice.updatedAt || 0) - (a.choice.updatedAt || 0));
  }

  (root.DA = root.DA || {}).ui = { h, stepStatus, streakDots, usernameRow, stepRow, sortedSteps };
})(globalThis);
