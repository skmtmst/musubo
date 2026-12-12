import { boundedUploadBody, inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { Hono, type Context } from 'hono';
import { LineClient } from '@line-crm/line-sdk';
import { getFriendById, getLineAccountById, recordRichMenuAssignment } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { resolveLineToken } from '../services/line-token.js';
import { requireDeliveryAccess, requireRole } from '../middleware/role-guard.js';
import { canAccessAllLineAccounts, getVisibleLineAccountScope } from '../services/account-access.js';
import { fail } from '../lib/fail.js';
const richMenus = new Hono<Env>();

class LineAccountRequiredError extends Error {}

/** 要求または既定のアカウントが見えることを確認してから、LINE のトークンを解決する。 */
async function resolveLineClient(c: Context<Env>): Promise<LineClient> {
  const accountId = c.req.query('accountId');
  if (accountId) {
    const account = await getLineAccountById(c.env.DB, accountId);
    if (account && await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [accountId])) return new LineClient(account.channel_access_token);
    throw new LineAccountRequiredError('LINE account not found');
  }
  const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
  if (!scope.canSeeUnassigned) {
    throw new LineAccountRequiredError('accountId is required');
  }
  return new LineClient(c.env.LINE_CHANNEL_ACCESS_TOKEN);
}

function richMenuError(c: Context<Env>, prefix: string, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof LineAccountRequiredError) {
    return inputError(c, { success: false, error: message }, 400, []);
  }
  throw err;
}


richMenus.get('/api/rich-menus', async (c) => {
  try {
    const lineClient = await resolveLineClient(c);
    const result = await lineClient.getRichMenuList();
    return c.json({ success: true, data: result.richmenus ?? [] });
  } catch (err) {
    return richMenuError(c, 'Failed to fetch rich menus', err);
  }
});

// POST /api/rich-menus — create a rich menu via LINE API
richMenus.post('/api/rich-menus', requireDeliveryAccess('richMenus'), inputJsonBoundary(), async (c) => {
  try {
    const body = await c.req.json();
    const lineClient = await resolveLineClient(c);
    const result = await lineClient.createRichMenu(body);
    return c.json({ success: true, data: result }, 201);
  } catch (err) {
    return richMenuError(c, 'Failed to create rich menu', err);
  }
});


richMenus.delete('/api/rich-menus/:id', requireDeliveryAccess('richMenus'), async (c) => {
  try {
    const richMenuId = c.req.param('id');
    const lineClient = await resolveLineClient(c);
    await lineClient.deleteRichMenu(richMenuId);
    return c.json({ success: true, data: null });
  } catch (err) {
    return richMenuError(c, 'Failed to delete rich menu', err);
  }
});


richMenus.post('/api/rich-menus/:id/default', requireDeliveryAccess('richMenus'), inputJsonBoundary(), async (c) => {
  try {
    const richMenuId = c.req.param('id');
    const lineClient = await resolveLineClient(c);
    await lineClient.setDefaultRichMenu(richMenuId);
    return c.json({ success: true, data: null });
  } catch (err) {
    return richMenuError(c, 'Failed to set default rich menu', err);
  }
});


richMenus.post('/api/friends/:friendId/rich-menu', requireDeliveryAccess('richMenus'), inputJsonBoundary({"richMenuId":["string"]}), async (c) => {
  try {
    const friendId = c.req.param('friendId');
    const body = await c.req.json<{ richMenuId: string }>();

    if (!body.richMenuId) {
      return inputError(c, { success: false, error: 'richMenuId is required' }, 400, ["richMenuId"]);
    }

    const db = c.env.DB;
    const friend = await getFriendById(db, friendId);
    if (!friend || !await canAccessAllLineAccounts(db,c.get('staff'),[friend.line_account_id ?? null])) {
      return fail(c, 404, 'FRIEND_NOT_FOUND');
    }

    let accountToken: string | null = null;
    const friendAccountId = (friend as unknown as Record<string, string | null>).line_account_id;
    if (friendAccountId) {
      const account = await getLineAccountById(db, friendAccountId);
      accountToken = account?.channel_access_token ?? null;
    }
    const accessToken = resolveLineToken({
      accountToken,
      defaultToken: c.env.LINE_CHANNEL_ACCESS_TOKEN,
      accountId: friendAccountId ?? null,
      context: 'rich-menus.link-friend',
    });
    const lineClient = new LineClient(accessToken);
    const menus = await lineClient.getRichMenuList();
    if (!(menus.richmenus ?? []).some(menu=>menu.richMenuId===body.richMenuId)) {
      return c.json({success:false,error:'リッチメニューが見つかりません'},404);
    }
    await lineClient.linkRichMenuToUser(friend.line_user_id, body.richMenuId);
    if (friendAccountId) {
      await recordRichMenuAssignment(db, {
        friendId,
        lineAccountId: friendAccountId,
        lineRichMenuId: body.richMenuId,
        reasonKind: 'manual_friend_link',
      });
    }

    return c.json({ success: true, data: null });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw err;
  }
});


richMenus.delete('/api/friends/:friendId/rich-menu', requireDeliveryAccess('richMenus'), async (c) => {
  try {
    const friendId = c.req.param('friendId');
    const db = c.env.DB;

    const friend = await getFriendById(db, friendId);
    if (!friend || !await canAccessAllLineAccounts(db,c.get('staff'),[friend.line_account_id ?? null])) {
      return fail(c, 404, 'FRIEND_NOT_FOUND');
    }

    let accountToken: string | null = null;
    const friendAccId = (friend as unknown as Record<string, string | null>).line_account_id;
    if (friendAccId) {
      const account = await getLineAccountById(c.env.DB, friendAccId);
      accountToken = account?.channel_access_token ?? null;
    }
    const accessToken = resolveLineToken({
      accountToken,
      defaultToken: c.env.LINE_CHANNEL_ACCESS_TOKEN,
      accountId: friendAccId ?? null,
      context: 'rich-menus.unlink-friend',
    });
    const lineClient = new LineClient(accessToken);
    await lineClient.unlinkRichMenuFromUser(friend.line_user_id);
    if (friendAccId) {
      await recordRichMenuAssignment(db, {
        friendId,
        lineAccountId: friendAccId,
        lineRichMenuId: null,
        reasonKind: 'manual_friend_unlink',
      });
    }

    return c.json({ success: true, data: null });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw err;
  }
});

/**
 * 友だちのリッチメニュー取得の短時間キャッシュ (-13)。
 *
 * 取得のたびに LINE API を最大3本（個別→既定→一覧）叩くと、列挙で
 * 制限・課金を消費される。認可の検査は毎回行い、通った後だけここを見る。
 */
const FRIEND_RICH_MENU_CACHE_TTL_MS = 60 * 1000;
const friendRichMenuCache = new Map<
  string,
  { at: number; data: { id: string | null; name: string | null; isDefault: boolean } }
>();

/** Test-only: キャッシュを消して単体テスト同士の漏れを防ぐ。 */
export function _resetFriendRichMenuCacheForTest(): void {
  friendRichMenuCache.clear();
}


richMenus.get('/api/friends/:friendId/rich-menu', async (c) => {
  try {
    const friendId = c.req.param('friendId');
    const db = c.env.DB;

    const friend = await getFriendById(db, friendId);
    const friendAccId = (friend as unknown as Record<string, string | null> | null)?.line_account_id ?? null;
    // 認可: 隣の GET /api/friends/:id と同じく、見られる友だちだけ。
    // 存在の有無は 404 に倒して、ID列挙の手がかりを漏らさない (-13)。
    if (!friend || !await canAccessAllLineAccounts(db, c.get('staff'), [friendAccId])) {
      return fail(c, 404, 'FRIEND_NOT_FOUND');
    }

    const cached = friendRichMenuCache.get(friendId);
    if (cached && Date.now() - cached.at < FRIEND_RICH_MENU_CACHE_TTL_MS) {
      return c.json({ success: true, data: cached.data });
    }

    let accountToken: string | null = null;
    if (friendAccId) {
      const account = await getLineAccountById(db, friendAccId);
      accountToken = account?.channel_access_token ?? null;
    }
    const accessToken = resolveLineToken({
      accountToken,
      defaultToken: c.env.LINE_CHANNEL_ACCESS_TOKEN,
      accountId: friendAccId ?? null,
      context: 'rich-menus.friend-assignment',
    });
    const lineClient = new LineClient(accessToken);

    // 個別メニュー取得 — 404 (個別未設定) のみ null に正規化。トークン期限切れ
    // / 5xx 等の真のエラーは外側 catch に伝搬させて 500 を返す。null と「取得失敗」
    // を混同すると運用者にデフォルトメニューが偽表示される。
    let userMenuId: string | null = null;
    try {
      const r = await lineClient.getRichMenuIdOfUser(friend.line_user_id);
      userMenuId = r.richMenuId;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('404')) {
        userMenuId = null;
      } else {
        throw err;
      }
    }

    // 個別未設定ならデフォルトを fallback。getDefaultRichMenuId は client.ts 側で
    // 404 を null に変換済 (Task 1)、その他のエラーは throw され外側 catch に流れる。
    let isDefault = false;
    let effectiveId: string | null = userMenuId;
    if (!userMenuId) {
      effectiveId = await lineClient.getDefaultRichMenuId();
      isDefault = !!effectiveId;
    }

    // メニュー名は LINE API のリストから lookup (rich_menus DB テーブルは無い)
    let name: string | null = null;
    if (effectiveId) {
      try {
        const list = await lineClient.getRichMenuList();
        const found = (list.richmenus ?? []).find((m) => m.richMenuId === effectiveId);
        name = found?.name ?? null;
      } catch {
        // silent — 名前は出せないが id だけは返す
      }
    }

    const data = { id: effectiveId, name, isDefault };
    friendRichMenuCache.set(friendId, { at: Date.now(), data });
    return c.json({ success: true, data });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw err;
  }
});

export { richMenus };

// POST /api/rich-menus/:id/image — upload rich menu image (accepts base64 body or binary)
richMenus.post('/api/rich-menus/:id/image', requireDeliveryAccess('richMenus'), boundedUploadBody(1024 * 1024), inputJsonBoundary({"image":["string"],"imageData":["string"],"contentType":["string"]}), async (c) => {
  try {
    const richMenuId = c.req.param('id');
    const contentType = c.req.header('content-type') ?? '';

    let imageData: ArrayBuffer;
    let imageContentType: 'image/png' | 'image/jpeg' = 'image/png';

    if (contentType.includes('application/json')) {

      const body = await c.req.json<{ image?: string; imageData?: string; contentType?: string }>();
      const imageBase64 = body.image ?? body.imageData;
      if (!imageBase64) {
        return inputError(c, { success: false, error: 'image (base64) is required' }, 400, ["image","imageData"]);
      }

      const base64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
      const binaryString = atob(base64);
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      imageData = bytes.buffer;
      if (body.contentType === 'image/jpeg') imageContentType = 'image/jpeg';
    } else if (contentType.includes('image/')) {

      imageData = await c.req.arrayBuffer();
      imageContentType = contentType.includes('jpeg') || contentType.includes('jpg') ? 'image/jpeg' : 'image/png';
    } else {
      return inputError(c, { success: false, error: 'Content-Type must be application/json (with base64) or image/png or image/jpeg' }, 400, []);
    }

    const lineClient = await resolveLineClient(c);
    await lineClient.uploadRichMenuImage(richMenuId, imageData, imageContentType);

    return c.json({ success: true, data: null });
  } catch (err) {
    return richMenuError(c, 'Failed to upload rich menu image', err);
  }
});
