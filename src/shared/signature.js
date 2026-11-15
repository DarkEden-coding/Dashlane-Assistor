// Step signatures: a stable string identifying a login screen state.
// Built from the URL path pattern, the screen heading and the kinds of login fields
// shown. Class names, generated ids and field values never take part, so minor DOM
// changes do not create a new step.
(function (root) {
  'use strict';

  const load = (name) => (typeof module === 'object' ? require(`./${name}.js`) : root.DA[name]);
  const text = load('text');

  const MAX_FALLBACK_LABELS = 6;

  /** Path segments that look like ids, tokens or numbers. */
  function isVolatileSegment(segment) {
    return (
      /^\d+$/.test(segment) ||
      /\d{3,}/.test(segment) ||
      /^[0-9a-f-]{8,}$/i.test(segment) ||
      (segment.length >= 10 && /\d/.test(segment) && /[a-z]/i.test(segment))
    );
  }

  function normalizePath(pathname) {
    const segments = String(pathname || '/')
      .split('/')
      .filter(Boolean)
      .map((segment) => (isVolatileSegment(segment) ? '*' : segment.toLowerCase()));
    return `/${segments.join('/')}`;
  }

  function normalizeHeading(heading) {
    return text
      .normalizeLabel(text.stripEmails(heading), 80)
      .replace(/\d+/g, '#')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * @param {{path: string, heading: string, fields: string[], labels: string[]}} snapshot
   * @returns {string}
   */
  function buildSignature({ path, heading, fields, labels = [] }) {
    const parts = [normalizePath(path), normalizeHeading(heading), [...new Set(fields)].sort().join(',')];
    // Without a heading, the set of visible button labels is the best remaining identity.
    if (!parts[1]) {
      const fallback = [...new Set(labels.map((label) => text.normalizeLabel(label)).filter(Boolean))]
        .sort()
        .slice(0, MAX_FALLBACK_LABELS);
      parts.push(`b:${fallback.join(',')}`);
    }
    return parts.join('|');
  }

  /** Human-readable step description for the popup. */
  function describeStep({ path, heading, fields }) {
    const title = heading ? `"${String(heading).trim().slice(0, 80)}"` : 'Untitled screen';
    const fieldText = fields.length ? ` (${[...new Set(fields)].sort().join(', ')})` : '';
    return `${title}${fieldText} on ${normalizePath(path)}`;
  }

  /** Short title for a step: its heading, or the field kinds when there is none. */
  function stepTitle({ heading, fields }) {
    const trimmed = String(heading || '').trim().slice(0, 80);
    if (trimmed) return trimmed;
    return fields.length ? `${[...new Set(fields)].sort().join(' + ')} screen` : 'Untitled screen';
  }

  const api = { normalizePath, normalizeHeading, buildSignature, describeStep, stepTitle };

  if (typeof module === 'object') module.exports = api;
  else (root.DA = root.DA || {}).signature = api;
})(globalThis);
