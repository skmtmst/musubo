/** 組み立てで名前に指紋（ハッシュ）が付く js・css。中身が変われば名前も変わる。 */
export const HASHED_ASSET_PATH = /^\/assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/;

export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/** 見つかった応答だけ、毎回の問い合わせをせず長く使い回させる指定に変える。 */
export function withImmutableCache(res: Response): Response {
  if (res.status !== 200) return res;
  const cached = new Response(res.body, res);
  cached.headers.set('Cache-Control', IMMUTABLE_CACHE_CONTROL);
  return cached;
}
