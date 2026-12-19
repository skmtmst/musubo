import { beforeEach } from 'vitest';
import { resetLineIdTokenCacheForTest } from '../services/line-id-token-verify.js';

// LINE の本人確認は Worker の中で覚えるので、テストごとに忘れさせて前のテストの答えを持ち越さない。
beforeEach(() => resetLineIdTokenCacheForTest());
