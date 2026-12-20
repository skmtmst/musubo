import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createR2Bucket } from '../src/steps/r2.js';
import { wrangler } from '../src/lib/wrangler.js';

const { stop } = vi.hoisted(() => ({ stop: vi.fn() }));
vi.mock('@clack/prompts', () => ({ spinner: () => ({ start: vi.fn(), stop }) }));
vi.mock('../src/lib/wrangler.js', () => ({ wrangler: vi.fn() }));
beforeEach(() => { vi.clearAllMocks(); });

describe('R2作成の完了条件', () => {
  it('作成できたときは完了する', async () => {
    vi.mocked(wrangler).mockResolvedValue('');
    await expect(createR2Bucket('test-images')).resolves.toBeUndefined();
    expect(wrangler).toHaveBeenCalledWith(['r2', 'bucket', 'create', 'test-images']);
    expect(stop).toHaveBeenCalledWith('R2 バケット作成完了');
  });
  it('存在済みだけは再開を妨げない', async () => {
    vi.mocked(wrangler).mockRejectedValue({ stderr: 'bucket already exists' });
    await expect(createR2Bucket('test-images')).resolves.toBeUndefined();
    expect(stop).toHaveBeenCalledWith('R2 バケットは既に存在します');
  });
  it('作成失敗は呼び出し元へ返し、再実行で作成を試せる', async () => {
    const failure = { stderr: 'permission denied' };
    vi.mocked(wrangler).mockRejectedValueOnce(failure).mockResolvedValueOnce('');
    await expect(createR2Bucket('test-images')).rejects.toBe(failure);
    expect(stop).not.toHaveBeenCalledWith('R2 バケット作成完了');
    await expect(createR2Bucket('test-images')).resolves.toBeUndefined();
    expect(wrangler).toHaveBeenCalledTimes(2);
  });
});
