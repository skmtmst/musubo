/**
 * Verifies the X-Line-Signature header using HMAC-SHA256.
 * Must be called before processing any webhook event.
 *
 * @param channelSecret - LINE channel secret
 * @param body          - Raw request body string (before JSON.parse)
 * @param signature     - Value of the X-Line-Signature header (base64)
 * @returns true if the signature is valid, false otherwise
 */
export async function verifySignature(
  channelSecret: string,
  body: string,
  signature: string,
): Promise<boolean> {
  // Only canonical SHA-256 base64 signatures are accepted. Decode before
  // delegating the comparison to the cryptographic implementation.
  if (!/^[A-Za-z0-9+/]{43}=$/.test(signature)) return false;
  let decoded: string;
  try {
    decoded = atob(signature);
  } catch {
    return false;
  }
  if (decoded.length !== 32 || btoa(decoded) !== signature) return false;
  const signatureBytes = Uint8Array.from(decoded, (char) => char.charCodeAt(0));
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(channelSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  return crypto.subtle.verify('HMAC', key, signatureBytes, encoder.encode(body));
}
