import { logger } from '@line-crm/shared/server';
import type { Env } from '../worker-env.js';
import { restaurantTestEnabled } from '../lib/environment-features.js';
import { isRestaurantIntakeRecipient, receiveRestaurantIntakeEmail } from './restaurant-email-intake.js';
import { accountEmailPrefix } from '../features/store-mail/index.js';
import { receiveAccountEmail } from './account-email-inbound.js';
import { isMusuboNoticeRecipient } from './musubo-sender.js';
import { receiveSupportEmail } from './support-email.js';
import { isInquiryRecipient, receiveInquiryMail } from '../features/ops-inquiries/index.js';

type InboundEmailHandlers = {
  receiveRestaurantIntakeEmail: typeof receiveRestaurantIntakeEmail;
  receiveSupportEmail: typeof receiveSupportEmail;
};

const defaultHandlers: InboundEmailHandlers = {
  receiveRestaurantIntakeEmail,
  receiveSupportEmail,
};

/** 飲食店向けcatch-allと既存サポート受信を、宛先ローカル部で分離する。 */
export async function routeInboundEmail(
  message: ForwardableEmailMessage,
  env: Env['Bindings'],
  handlers: InboundEmailHandlers = defaultHandlers,
): Promise<void> {
  if (isRestaurantIntakeRecipient(message.to)) {
    if (!restaurantTestEnabled(env)) {
      message.setReject('予約メール受信は現在利用できません');
      return;
    }
    try {
      await handlers.receiveRestaurantIntakeEmail(message, env);
    } catch (error) {
      logger.error("restaurant_email.receive_failed");
      message.setReject('予約メール受信処理に失敗しました');
    }
    return;
  }

  // 送るだけのアドレスへの返事を、然-NEN- の受信箱に入れない。
  if (isMusuboNoticeRecipient(message.to)) {
    message.setReject('This address is send-only. Please use https://musubo.jp/contact/');
    return;
  }

  if (isInquiryRecipient(message.to, env)) {
    try {
      await receiveInquiryMail(message, env);
    } catch {
      logger.error('ops_inquiries.receive_failed');
      // 断らずに落とすと、送り主のサーバーが後でもう一度送ってくる。
      throw new Error('お問い合わせのメールを受け取れませんでした');
    }
    return;
  }

  // Reserve inbox-* even when the domain is removed, so old addresses never fall through to shared mail.
  const recipient = message.to.trim().toLowerCase();
  const domain = env.ACCOUNT_EMAIL_DOMAIN?.trim().toLowerCase();
  if (recipient.startsWith(accountEmailPrefix) || (domain && recipient.endsWith('@' + domain) && ![env.SUPPORT_INBOUND_EMAIL, env.CONTACT_EMAIL].some(address => address?.trim().toLowerCase() === recipient))) {
    if (!domain || !recipient.startsWith(accountEmailPrefix) || !recipient.endsWith('@' + domain)) {
      message.setReject('受信用アドレスが無効です');
      return;
    }
    try {
      await receiveAccountEmail(message, env);
    } catch {
      logger.error('account_email.receive_failed');
      throw new Error('店舗メールの受信処理を完了できませんでした');
    }
    return;
  }

  // r- 以外は従来のサポートメール受信をそのまま使う。
  try {
    await handlers.receiveSupportEmail(message, env);
  } catch (error) {
    logger.error("support_email.receive_failed");
    message.setReject('メール受信処理に失敗しました');
  }
}
