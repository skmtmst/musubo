import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { inventory, SQL, parseCommandResult, encryptInventory, verifyControl, objectHeadArgs, normalizeVersion } from './staging-inventory.mjs';
const id = '12345678-1234-1234-1234-123456789abc';
const head = () => ({ etag: 'v1', size: 42 });
test('legacy IDs, quoted etags and option-like keys remain readable', () => {
 assert.equal(inventory([{id:'legacy-photo-1',scans:0}],head).photos[0].id,'legacy-photo-1');
 assert.deepEqual(normalizeVersion({ETag:'"abc"',ContentLength:12}),{etag:'abc',size:12});
 assert.ok(objectHeadArgs('https://example.test','--not-an-option').includes('--key=--not-an-option'));
});
test('missing and failed scans are listed without storage keys', () => {
 const result = inventory([{ id, r2_key:'secret/key', review_r2_key:null, public_r2_key:null, scans:0, clean:0, pending:0, blocked:0 }], head);
 assert.equal(result.count, 1);
 assert.equal(result.photos[0].versions.original.etag, 'v1');
 assert.ok(!JSON.stringify(result).includes('secret/key'));
 assert.equal(inventory([{ id, scans:1, clean:0, pending:0, blocked:1 }], head).count, 1);
});
test('clean single record omitted and pending record included', () => {
 assert.equal(inventory([{id,scans:1,clean:1,pending:0,blocked:0}],head).count,0);
 assert.equal(inventory([{id,scans:1,clean:0,pending:1,blocked:0}],head).count,1);
});
test('read failures fail closed and SQL is fixed SELECT', () => {
 assert.match(SQL, /^SELECT\b/);
 assert.throws(() => inventory([{id,r2_key:'x',scans:0}],()=>{throw Error('unavailable')}));
});
test('legacy derivative URL is used internally without exposing it', () => {
 const keys = [];
 const result = inventory([{ id, scans:0, clean:0, pending:0, blocked:0, review_image_url:'https://example.test/images/nen-photo-review/f/old.jpg' }], key => { keys.push(key); return head(); });
 assert.deepEqual(keys, ['nen-photo-review/f/old.jpg']);
 assert.ok(!JSON.stringify(result).includes('example.test'));
});
test('missing objects are distinct from denied or failed requests', () => {
 assert.equal(parseCommandResult('aws', {status:1, stderr:'An error occurred (404) when calling HeadObject'}), null);
 assert.throws(() => parseCommandResult('aws', {status:1, stderr:'An error occurred (403)'}));
});

test('unresolvable legacy URL is distinguished from an absent URL', () => {
 const result = inventory([{id, scans:0, clean:0, pending:0, blocked:0, review_image_url:'https://example.test/images/invalid'}], head);
 assert.deepEqual(result.photos[0].versions.review, {unresolved:true});
 assert.equal(result.photos[0].versions.public, null);
});

test('encrypted inventory detects tampering and hides photo ID', async () => {
 const { createDecipheriv } = await import('node:crypto');
 const key = Buffer.alloc(32, 7);
 const encrypted = encryptInventory({id}, key);
 assert.equal(encrypted.includes(Buffer.from(id)), false);
 const decrypt = data => { const d = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12)); d.setAuthTag(data.subarray(12, 28)); return Buffer.concat([d.update(data.subarray(28)), d.final()]).toString(); };
 assert.equal(JSON.parse(decrypt(encrypted)).id, id);
 encrypted[encrypted.length-1] ^= 1;
 assert.throws(() => decrypt(encrypted));
});

test('control must exist before missing objects can be counted', () => {
 assert.throws(() => verifyControl('known', () => null));
 assert.throws(() => verifyControl('known', () => { throw Error('denied'); }));
 assert.doesNotThrow(() => verifyControl('known', () => ({ETag:'v'})));
});
