/** Encode an opaque identifier as one URL path segment before attaching credentials. */
export function encodePathSegment(value: string): string {
  if (typeof value !== 'string' || !value || value === '.' || value === '..' || /[\\/]/.test(value)) {
    throw new Error('Invalid resource identifier');
  }
  return encodeURIComponent(value);
}
