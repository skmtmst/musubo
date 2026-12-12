import { beforeAll, describe, expect, it } from 'vitest';
import { createDkimTestKey, dkimDnsFetch, signDkim, type DkimTestKey } from '../test-utils/dkim-sign.js';
import { dkimDomainCovers, verifyDkimForDomain } from './dkim-verify.js';

let key: DkimTestKey;
let otherKey: DkimTestKey;
const headers = [
  'From: =?UTF-8?B?UmV0dHk=?= <reserve@retty.me>',
  'Date: Sat, 22 Aug 2026 12:00:00 +0900',
  'Subject:   new  reservation ',
  'Message-ID: <a@example.test>',
];
const body = 'reserve no RT-1  \r\n\r\n';

beforeAll(async () => {
  key = await createDkimTestKey();
  otherKey = await createDkimTestKey();
});

describe('dkimDomainCovers', () => {
  it('同じドメインと子ドメインだけを受け持つ', () => {
    expect(dkimDomainCovers('retty.me', 'retty.me')).toBe(true);
    expect(dkimDomainCovers('tabelog.com', 'em7242.tabelog.com')).toBe(true);
    expect(dkimDomainCovers('retty.me', 'evilretty.me')).toBe(false);
    expect(dkimDomainCovers('amazonses.com', 'retty.me')).toBe(false);
    expect(dkimDomainCovers('me', 'retty.me')).toBe(false);
  });
});

describe('verifyDkimForDomain', () => {
  const fetcher = () => dkimDnsFetch({ 'sel._domainkey.retty.me': key.publicKeyBase64 });

  it('差出人のドメインの署名が正しければ合格', async () => {
    const raw = await signDkim({ headers, body, domain: 'retty.me', selector: 'sel', key });
    await expect(verifyDkimForDomain(raw, 'retty.me', { fetcher: fetcher() })).resolves.toEqual({ pass: true, domain: 'retty.me' });
  });

  it('LF だけの改行や見出しの空白の違いでも合格（relaxed）', async () => {
    const raw = await signDkim({ headers, body, domain: 'retty.me', selector: 'sel', key });
    const loose = raw.replace(/\r\n/g, '\n').replace('Subject:   ', 'Subject:\t ');
    await expect(verifyDkimForDomain(loose, 'retty.me', { fetcher: fetcher() })).resolves.toMatchObject({ pass: true });
  });

  it('署名がなければ合格しない', async () => {
    await expect(verifyDkimForDomain([...headers, '', body].join('\r\n'), 'retty.me', { fetcher: fetcher() }))
      .resolves.toEqual({ pass: false, reason: 'no_signature' });
  });

  it('本文を書き換えたら合格しない', async () => {
    const raw = await signDkim({ headers, body, domain: 'retty.me', selector: 'sel', key });
    await expect(verifyDkimForDomain(raw.replace('RT-1', 'RT-2'), 'retty.me', { fetcher: fetcher() }))
      .resolves.toEqual({ pass: false, reason: 'body_hash_mismatch' });
  });

  it('差出人を書き換えたら合格しない', async () => {
    const raw = await signDkim({ headers, body, domain: 'retty.me', selector: 'sel', key });
    await expect(verifyDkimForDomain(raw.replace('reserve@retty.me', 'noreply@retty.me'), 'retty.me', { fetcher: fetcher() }))
      .resolves.toEqual({ pass: false, reason: 'signature_mismatch' });
  });

  it('別の鍵で作った署名（なりすまし）は合格しない', async () => {
    const raw = await signDkim({ headers, body, domain: 'retty.me', selector: 'sel', key: otherKey });
    await expect(verifyDkimForDomain(raw, 'retty.me', { fetcher: fetcher() }))
      .resolves.toEqual({ pass: false, reason: 'signature_mismatch' });
  });

  it('自分のドメインで署名しても、差出人のドメインと違えば合格しない', async () => {
    const raw = await signDkim({ headers, body, domain: 'attacker.example', selector: 'sel', key });
    const result = await verifyDkimForDomain(raw, 'retty.me', {
      fetcher: dkimDnsFetch({ 'sel._domainkey.attacker.example': key.publicKeyBase64 }),
    });
    expect(result).toEqual({ pass: false, reason: 'no_matching_domain' });
  });

  it('鍵が引けなければ合格しない', async () => {
    const raw = await signDkim({ headers, body, domain: 'retty.me', selector: 'sel', key });
    await expect(verifyDkimForDomain(raw, 'retty.me', { fetcher: dkimDnsFetch({}) }))
      .resolves.toEqual({ pass: false, reason: 'key_unavailable' });
  });

  it('From が2つあれば合格しない', async () => {
    const raw = await signDkim({ headers, body, domain: 'retty.me', selector: 'sel', key });
    await expect(verifyDkimForDomain(`From: someone@example.test\r\n${raw}`, 'retty.me', { fetcher: fetcher() }))
      .resolves.toEqual({ pass: false, reason: 'from_not_single' });
  });

  it('From を署名に含めていなければ合格しない', async () => {
    const raw = await signDkim({ headers, body, domain: 'retty.me', selector: 'sel', key, signedHeaders: ['date', 'subject'] });
    await expect(verifyDkimForDomain(raw, 'retty.me', { fetcher: fetcher() }))
      .resolves.toEqual({ pass: false, reason: 'from_not_signed' });
  });
});
