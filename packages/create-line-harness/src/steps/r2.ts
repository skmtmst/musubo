import * as p from '@clack/prompts';
import { wrangler } from '../lib/wrangler.js';

/** バケットが存在すると確認できた場合だけ、作成の段を完了する。 */
export async function createR2Bucket(bucketName: string): Promise<void> {
  const s = p.spinner();
  s.start('R2 バケット作成中...');
  try {
    await wrangler(['r2', 'bucket', 'create', bucketName]);
    s.stop('R2 バケット作成完了');
  } catch (error) {
    if (error && typeof error === 'object' && 'stderr' in error
      && typeof error.stderr === 'string' && error.stderr.includes('already exists')) {
      s.stop('R2 バケットは既に存在します');
    } else {
      s.stop('R2 バケットを作成できませんでした');
      throw error;
    }
  }
}
