import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifySignature } from '@line-crm/line-sdk';

const secret = 'test-channel-secret';
const body = JSON.stringify({ events: [], destination: 'テスト送信先' });
const signature = createHmac('sha256', secret).update(body).digest('base64');

afterEach(() => vi.restoreAllMocks());

describe('LINE WebhookのHMAC検証', () => {
  it('署名の比較はネイティブの暗号検証に委ねる', async () => {
    const verify = vi.spyOn(crypto.subtle, 'verify');
    expect(await verifySignature(secret, body, signature)).toBe(true);
    expect(verify).toHaveBeenCalledOnce();
  });

  it('本文・鍵・署名が違う要求は通さない', async () => {
    expect(await verifySignature(secret, body + ' ', signature)).toBe(false);
    expect(await verifySignature('wrong-secret', body, signature)).toBe(false);
    const changed = Buffer.from(signature, 'base64');
    changed[0] ^= 1;
    expect(await verifySignature(secret, body, changed.toString('base64'))).toBe(false);
  });

  it('同じバイト列に復元できても、非正規base64は拒否する', async () => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const nonCanonical = signature.slice(0, 42) + alphabet[alphabet.indexOf(signature[42]) + 1] + '=';
    expect(Buffer.from(nonCanonical, 'base64')).toEqual(Buffer.from(signature, 'base64'));
    expect(await verifySignature(secret, body, nonCanonical)).toBe(false);
  });

  it.each(['', '!', 'a'.repeat(44), signature.slice(0, -4)])('壊れた署名を例外にせず拒否する：%s', async (invalid) => {
    expect(await verifySignature(secret, body, invalid)).toBe(false);
  });
});
