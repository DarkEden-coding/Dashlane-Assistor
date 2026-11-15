// Action descriptors: a stable identity for a clickable element, and matching a
// stored descriptor against the clickables currently on the page.
(function (root) {
  'use strict';

  const load = (name) => (typeof module === 'object' ? require(`./${name}.js`) : root.DA[name]);
  const text = load('text');

  /** Generated ids (input28, :r1:, uuid-ish) change between page loads, so ignore them. */
  function isStableId(id) {
    return Boolean(id) && id.length <= 40 && !/\d/.test(id) && !/^[:_]/.test(id);
  }

  /**
   * Build a descriptor from raw element facts.
   * key = strongest attribute anchor + accessible name. data-se (Okta) wins when present.
   */
  function makeDescriptor({ role = 'button', label = '', se, testid, identifier, id, name }) {
    const normalizedLabel = text.normalizeLabel(label);
    let anchor = `role=${role}`;
    if (se) anchor = `se=${se}`;
    else if (testid) anchor = `testid=${testid}`;
    else if (identifier) anchor = `identifier=${identifier.toLowerCase()}`;
    else if (isStableId(id)) anchor = `id=${id}`;
    else if (name) anchor = `name=${name}`;
    return {
      key: `${anchor}|${normalizedLabel}`,
      anchor,
      role,
      label: normalizedLabel,
      identifier: identifier ? identifier.toLowerCase() : undefined,
    };
  }

  const unique = (list) => (list.length === 1 ? list[0] : null);

  /**
   * Find the candidate matching a stored descriptor. Exact key first, then the same
   * visible label + role, then the same anchor (handles relabelled buttons). Any
   * ambiguity returns null so we never click a guess.
   */
  function findMatch(stored, candidates) {
    if (!stored) return null;
    const exact = candidates.filter((c) => c.key === stored.key);
    if (exact.length > 0) return unique(exact);

    if (stored.label) {
      const byLabel = unique(candidates.filter((c) => c.label === stored.label && c.role === stored.role));
      if (byLabel) return byLabel;
    }

    if (!stored.anchor.startsWith('role=')) {
      return unique(candidates.filter((c) => c.anchor === stored.anchor));
    }
    return null;
  }

  const api = { isStableId, makeDescriptor, findMatch };

  if (typeof module === 'object') module.exports = api;
  else (root.DA = root.DA || {}).actions = api;
})(globalThis);
