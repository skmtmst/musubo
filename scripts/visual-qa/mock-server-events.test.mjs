import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
test('ポート競合はホストとポートを知らせて終了1にする', () => {
  const moduleUrl = new URL('./mock-server-events.mjs', import.meta.url).href
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { EventEmitter } from 'node:events';
    import { installMockServerEvents } from ${JSON.stringify(moduleUrl)};
    const server = new EventEmitter();
    installMockServerEvents(server, '127.0.0.1', 19871);
    server.emit('error', { code: 'EADDRINUSE' });
  `], { encoding: 'utf8', timeout: 3000 })
  assert.equal(child.status, 1)
  assert.match(child.stderr, /127\.0\.0\.1:19871/)
  assert.doesNotMatch(child.stderr, /ReferenceError/)
})
