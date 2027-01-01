import { liffActionUrl, type AccountStyle, type SetupAnswer } from '@line-crm/shared';
import { initialMenuButtons, type PlannedInitialForms, type StyleMenuButton } from './style-initial-buttons.js';
import { styleMenuButtons } from './style-menu-buttons.js';
import type { StarterItem } from './style-starter-definition.js';

function isAdminUri(button: StyleMenuButton): boolean {
  if (button.actionType !== 'uri') return false;
  try {
    return ['stg-admin.musubo.jp', 'admin.musubo.jp'].includes(new URL(button.actionData).hostname.replace(/\.$/, ''));
  } catch { return false; }
}

/** 送る文を決めていない「お問い合わせ」。押した人のトークに出るので、次に何をするかまで入れる。 */
function guideContact(buttons: StyleMenuButton[]): StyleMenuButton[] {
  return buttons.map(button => button.feature === 'contact' && button.actionType === 'message' && button.actionData === button.label
    ? { ...button, actionData: `${button.label}（このトークに、聞きたいことを続けて送ってください）` } : button);
}

/** 新規作成とその見本だけ。保存済みの操作の再取得・更新には使わない。 */
export async function newStyleMenuButtons(
  db: D1Database, account: string, style: AccountStyle, item: StarterItem,
  answers: Record<string, SetupAnswer>, plannedForms?: PlannedInitialForms,
): Promise<StyleMenuButton[]> {
  // 旧定義のクーポンは未指定・キーワードでも、面を落とさず顧客用の一覧へ解決する。
  const buttons = item.initialMenu
    ? await styleMenuButtons(db, account, style, item, answers, plannedForms)
    : (await Promise.all((item.buttons ?? []).map(async button => {
      const answer = answers[button.feature];
      if (['coupon', 'coupons'].includes(button.feature) && button.actionType !== 'uri') {
        if (answer && (answer.mode !== 'configured' || answer.value === false)) return [];
        return [{ ...button, actionType: 'uri', actionData: '', intent: 'url' }];
      }
      const resolved = await styleMenuButtons(db, account, style, { ...item, buttons: [button] }, answers, plannedForms);
      // お店が文を決めている時は、その文のまま。
      return button.actionData?.trim() ? resolved : guideContact(resolved);
    }))).flat();
  if (!buttons.some(button => ['coupon', 'coupons'].includes(button.feature) || isAdminUri(button))) return buttons;
  const line = await db.prepare('SELECT liff_id FROM line_accounts WHERE id=? AND is_active=1 AND archived_at IS NULL')
    .bind(account).first<{ liff_id: string | null }>();
  return Promise.all(buttons.map(async button => {
    const admin = isAdminUri(button);
    const coupon = ['coupon', 'coupons'].includes(button.feature);
    // 店が指定した顧客向けURIは保つ。空欄・キーワードのクーポンは既存の一覧へ。
    if (!admin && (!coupon || (button.actionType === 'uri' && button.actionData))) return button;
    let actionData = '';
    let resolvedAction: Partial<StyleMenuButton> = {};
    if (line?.liff_id) {
      if (coupon) actionData = liffActionUrl({ kind: 'coupon', liffId: line.liff_id });
      else {
        // 意味が明示された面は、同じ店の既存の解決を使う。ラベルから推測しない。
        const initial = button.target
          ? (await initialMenuButtons(db, account, style, plannedForms)).find(candidate => candidate.target === button.target)
          : null;
        if (initial) {
          actionData = initial.actionData;
          resolvedAction = { intent: initial.intent, formId: initial.formId, ready: initial.ready, reason: initial.reason, destination: initial.destination };
        }
        else {
          const uri = new URL(button.actionData);
          const history = uri.searchParams.get('view') === 'history' || uri.pathname === '/booking/history';
          const [resolved] = await styleMenuButtons(db, account, style, {
            ...item, initialMenu: undefined,
            buttons: [{ label: button.label, feature: button.feature, ...(history ? { actionData: 'history' } : {}) }],
          }, answers, plannedForms);
          if (resolved?.actionType === 'uri') {
            actionData = resolved.actionData;
            resolvedAction = { intent: resolved.intent, formId: resolved.formId, ready: resolved.ready, reason: resolved.reason };
          }
        }
      }
    }
    if (isAdminUri({ ...button, actionType: 'uri', actionData })) actionData = '';
    return { ...button, ...resolvedAction, actionType: 'uri', actionData, intent: resolvedAction.intent ?? 'url', ready: Boolean(actionData) && (resolvedAction.ready ?? true),
      reason: actionData ? resolvedAction.reason : line?.liff_id ? 'お客さま用の行き先を設定してください' : 'LINEのページを設定してください' };
  }));
}

/** 新しく入れた顧客リンクを、既存の下書き更新で空欄へ戻さない。旧URLの修復はしない。 */
export async function keepExistingCouponLinks(db: D1Database, account: string, menuId: string, buttons: StyleMenuButton[]): Promise<StyleMenuButton[]> {
  if (!buttons.some(button => ['coupon', 'coupons'].includes(button.feature))) return buttons;
  const line = await db.prepare('SELECT liff_id FROM line_accounts WHERE id=? AND is_active=1 AND archived_at IS NULL')
    .bind(account).first<{ liff_id: string | null }>();
  if (!line?.liff_id) return buttons;
  const uri = liffActionUrl({ kind: 'coupon', liffId: line.liff_id });
  const rows = (await db.prepare(`SELECT a.label,a.bounds_x x,a.bounds_y y,a.action_type,a.action_data
    FROM rich_menu_groups g JOIN rich_menu_areas a ON a.page_id=g.default_page_id
    WHERE g.id=? AND g.account_id=?`).bind(menuId, account).all<{ label: string | null; x: number; y: number; action_type: string; action_data: string }>()).results;
  return buttons.map(button => {
    if (!['coupon', 'coupons'].includes(button.feature)) return button;
    const current = rows.find(row => row.label === button.label && row.x === button.bounds?.x && row.y === button.bounds?.y);
    if (current?.action_type !== 'uri') return button;
    try {
      if (JSON.parse(current.action_data)?.uri === uri) return { ...button, actionData: uri, ready: true, reason: undefined };
    } catch { /* 旧形式・不明な操作を、この処理で変更しない。 */ }
    return button;
  });
}
