/**
 * Text as Postgres can store it. Some PDFs give text with NUL characters in it, which Postgres refuses in text and JSON
 * ("unsupported Unicode escape sequence"): the whole note was lost. Half of a surrogate pair (text cut inside an emoji) is refused
 * in JSON too. Goes through arrays and plain objects; everything else is returned as it is.
 */
function storable(value) {
  if (typeof value === 'string') return value.replaceAll('\u0000', '').toWellFormed();
  if (Array.isArray(value)) return value.map(storable);
  if (value && Object.getPrototypeOf(value) === Object.prototype) return Object.fromEntries(Object.entries(value).map(([k, v]) => [storable(k), storable(v)]));
  return value;
}

module.exports = { storable };
