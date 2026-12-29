import { tracedFetch as fetch } from '@line-crm/shared/server';
import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { getFriendByLineUserIdForAccount, listLineAccountsWithTenantStatus } from '@line-crm/db';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';

type ResolvedFriend = {
  id: string;
  display_name: string;
  user_id: string | null;
  line_account_id: string | null;
};

export type ResolvedLineFriend =
  | { status: 'invalid_token' }
  | { status: 'no_friend'; lineAccountId: string | null }
  | { status: 'tenant_suspended' }
  | { status: 'ok'; friend: ResolvedFriend; lineAccountId: string | null; tenantId: string };

type LoginAccount = Awaited<ReturnType<typeof listLineAccountsWithTenantStatus>>[number] | undefined;

/** LINE ログインのチャネルから店を決める。環境の既定にも DB にも無いチャネルは null（別アプリのなりすましを防ぐ）。 */
async function resolveLoginChannel(env: Env['Bindings'], channelId: string): Promise<{ account: LoginAccount } | null> {
  const account = (await listLineAccountsWithTenantStatus(env.DB)).find((item) => item.login_channel_id === channelId);
  return account || (env.LINE_LOGIN_CHANNEL_ID && channelId === env.LINE_LOGIN_CHANNEL_ID) ? { account } : null;
}

async function resolveChannelFriend(env: Env['Bindings'], lineAccount: LoginAccount, userId: string): Promise<ResolvedLineFriend> {
  if (lineAccount && (lineAccount.tenant_status !== 'active' || !lineAccount.is_active || lineAccount.archived_at != null)) {
    return { status: 'tenant_suspended' };
  }
  const lineAccountId = lineAccount?.id ?? null;
  const friend = await getFriendByLineUserIdForAccount(env.DB, userId, lineAccountId);
  if (!friend || friend.line_account_id !== lineAccountId) return { status: 'no_friend', lineAccountId };
  return {
    status: 'ok',
    friend: friend as unknown as ResolvedFriend,
    lineAccountId,
    tenantId: lineAccount?.tenant_id ?? DEFAULT_TENANT_ID,
  };
}

/**
 * そのチャネルでログインした人が、だれとして扱われるか。トークンの確かめを除き、本人の口と同じ判断をする。
 * 本人へリンクを送る前に、開けるかを確かめる時に使う。本人の確認の代わりには使わない。
 */
export async function resolveFriendOfLoginChannel(env: Env['Bindings'], channelId: string, userId: string): Promise<ResolvedLineFriend> {
  const channel = await resolveLoginChannel(env, channelId);
  return channel ? resolveChannelFriend(env, channel.account, userId) : { status: 'invalid_token' };
}

/** LINE トークンの不正は401、確認済みでも友だちなしは404、成功は本人の友だちを返し、呼出元が1回の解決で状態を選べるようにする。 */
export async function resolveFriendFromLineToken(env: Env['Bindings'], accessToken: string): Promise<ResolvedLineFriend> {
  const v = await fetch(
    'https://api.line.me/oauth2/v2.1/verify?access_token=' +
      encodeURIComponent(accessToken),
  );
  if (!v.ok) return { status: 'invalid_token' };

  const verifyBody = await v
    .json<{ client_id?: string }>()
    .catch((): { client_id?: string } => ({}));
  if (!verifyBody.client_id) return { status: 'invalid_token' };
  const channel = await resolveLoginChannel(env, verifyBody.client_id);
  if (!channel) return { status: 'invalid_token' };

  const prof = await fetch('https://api.line.me/v2/profile', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!prof.ok) return { status: 'invalid_token' };

  const { userId } = await prof.json<{ userId: string }>();
  if (!userId) return { status: 'invalid_token' };
  return resolveChannelFriend(env, channel.account, userId);
}

/** 解決失敗を対応する JSON のエラー応答へ変換する。 */
export function unresolvedResponse(
  c: Context<Env>,
  result:
    | { status: 'invalid_token' }
    | { status: 'no_friend' }
    | { status: 'tenant_suspended' },
) {
  if (result.status === 'tenant_suspended') {
    return c.json({
      success: false,
      code: 'TENANT_SUSPENDED',
      error: '現在ご利用いただけません',
    }, 503);
  }
  if (result.status === 'invalid_token') {
    return c.json({ success: false, error: 'Invalid LINE access token' }, 401);
  }
  return c.json({ success: false, error: 'Friend not found' }, 404);
}
