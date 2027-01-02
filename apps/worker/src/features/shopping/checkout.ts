import type { Env } from '../../worker-env.js';
import { money, readCartLines, type CartLine } from './catalog.js';
import { ShoppingError, type ShoppingConfig } from './config.js';
import { iso, storefrontFor, type ShoppingConnectionRow } from './connection.js';
import { cartOf, prefectureCode, type Delivery, type ShoppingCustomer } from './customers.js';

/** 注文に付く目印の名前。値は「お客さまの目印.支払いの回」。 */
export const MARK = '_musubo';
/** 支払いの完了の画面に置く［LINEに戻る］の行き先。Shopify に置く部品（integrations/shopify）が読む。 */
export const RETURN = '_musubo_return';

async function returnAttribute(db: D1Database, accountId: string, attempt: string): Promise<Array<{ key: string; value: string }>> {
  const account = await db.prepare('SELECT liff_id FROM line_accounts WHERE id=?').bind(accountId).first<{ liff_id: string | null }>();
  return account?.liff_id ? [{ key: RETURN, value: `https://liff.line.me/${account.liff_id}/?page=shopping&paid=${attempt}` }] : [];
}

export interface OrderQuote { lines: CartLine[]; subtotal: number; shipping: number; shippingName: string; total: number; /** 税別の店で、消費税まで入った合計か。 */ taxInTotal: boolean }
interface Option { title: string; estimatedCost: { amount: string } }
interface RawCart {
  id: string; checkoutUrl: string;
  cost: { subtotalAmount: { amount: string }; totalAmount: { amount: string } };
  discountAllocations: Array<{ discountedAmount: { amount: string } }>;
  lines: { nodes: Array<{ quantity: number; merchandise: { id: string } }> };
  deliveryGroups: { nodes: Array<{ selectedDeliveryOption: Option | null; deliveryOptions: Option[] }> };
}
const CART = 'id checkoutUrl cost{subtotalAmount{amount} totalAmount{amount}} discountAllocations{discountedAmount{amount}} lines(first:50){nodes{quantity merchandise{...on ProductVariant{id}}}} deliveryGroups(first:5){nodes{selectedDeliveryOption{title estimatedCost{amount}} deliveryOptions{title estimatedCost{amount}}}}';
/** 運送会社がその場で計算する送料。Shopify は、後から届く形（@defer）で頼んだ時だけ返す。 */
const CARRIER = 'query($id:ID!)@inContext(country:JP,language:JA){cart(id:$id){id ...Rates @defer}} fragment Rates on Cart{deliveryGroups(first:5,withCarrierRates:true){nodes{selectedDeliveryOption{title estimatedCost{amount}} deliveryOptions{title estimatedCost{amount}}}}}';
const priced = (cart: Pick<RawCart, 'deliveryGroups'>): boolean => cart.deliveryGroups.nodes.length > 0 && cart.deliveryGroups.nodes.every((group) => group.deliveryOptions.length > 0);
/** 送料の計算が少し遅れて付くお店があるので、付くまで短く待つ。 */
const WAITS = [0, 600];

/**
 * 今のカートと届け先で、Shopify に注文の見積もりを作る。支払いの画面もこの見積もりから開く。
 * 毎回作り直すので、値段・在庫・送料はいつも今の物になる。
 */
export async function quoteOrder(env: Env['Bindings'], config: ShoppingConfig, row: ShoppingConnectionRow, customer: ShoppingCustomer, delivery: Delivery, attempt: string): Promise<{ quote: OrderQuote; checkoutUrl: string }> {
  const wanted = cartOf(customer);
  const lines = await readCartLines(env, config, row, wanted);
  if (!lines.length) throw new ShoppingError('cart_empty', 409);
  if (lines.length !== wanted.length || lines.some((line) => !line.variant.available || (line.variant.left !== null && line.variant.left < line.quantity))) throw new ShoppingError('cart_changed', 409);
  const back = await returnAttribute(env.DB, row.account_id, attempt);
  const created = await storefrontFor<{ cartCreate: { cart: RawCart | null; userErrors: Array<{ code: string | null; field: string[] | null }> } }>(env, config, row,
    `mutation($input:CartInput!)@inContext(country:JP,language:JA){cartCreate(input:$input){cart{${CART}} userErrors{code field}}}`, {
      input: {
        lines: wanted.map((item) => ({ merchandiseId: item.v, quantity: item.q })),
        attributes: [{ key: MARK, value: `${customer.ref}.${attempt}` }, ...back],
        buyerIdentity: { email: delivery.email, phone: `+81${delivery.phone.slice(1)}`, countryCode: 'JP' },
        delivery: { addresses: [{ selected: true, oneTimeUse: true, address: { deliveryAddress: {
          lastName: delivery.lastName, firstName: delivery.firstName, phone: `+81${delivery.phone.slice(1)}`, countryCode: 'JP', provinceCode: prefectureCode(delivery.prefecture),
          zip: `${delivery.postalCode.slice(0, 3)}-${delivery.postalCode.slice(3)}`, city: delivery.city, address1: delivery.addressLine1, address2: delivery.addressLine2 || null,
        } } }] },
      },
    });
  let cart = created.cartCreate.cart;
  const failed = created.cartCreate.userErrors;
  if (failed.some((error) => error.field?.some((name) => /address|phone|email|buyerIdentity|delivery/i.test(name)))) throw new ShoppingError('invalid_delivery', 400);
  if (failed.length) throw new ShoppingError('cart_changed', 409);
  // 理由が無いのにカートが返らない時は、お客さまのカートではなく、Shopify とのやり取りの失敗。
  if (!cart) throw new ShoppingError('shopify_failed');
  for (const wait of WAITS) {
    if (priced(cart)) break;
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    const again: { cart: RawCart | null } = await storefrontFor<{ cart: RawCart | null }>(env, config, row, `query($id:ID!)@inContext(country:JP,language:JA){cart(id:$id){${CART}}}`, { id: cart.id });
    if (again.cart) cart = again.cart;
  }
  let carrier = 0;
  if (!priced(cart)) {
    const rates: RawCart['deliveryGroups'] | undefined = (await storefrontFor<{ cart: Partial<RawCart> | null }>(env, config, row, CARRIER, { id: cart.id })).cart?.deliveryGroups;
    // 送料が届かなかったのは、送れない住所だからではない。
    if (!rates) throw new ShoppingError('shopify_failed');
    // カートの合計には、先に付いていた送料だけが入っている。後から届いた分を足す。
    const fee = (nodes: RawCart['deliveryGroups']['nodes'], fallback: boolean) => nodes.reduce((sum, group) => {
      const option = group.selectedDeliveryOption ?? (fallback ? group.deliveryOptions[0] : undefined);
      return option ? sum + money(option.estimatedCost) : sum;
    }, 0);
    carrier = fee(rates.nodes, true) - fee(cart.deliveryGroups.nodes, false);
    cart = { ...cart, deliveryGroups: rates };
  }
  // 頼んだ数より少なく入った時は、在庫が足りない。
  if (wanted.some((item) => cart.lines.nodes.filter((line) => line.merchandise.id === item.v).reduce((sum, line) => sum + line.quantity, 0) < item.q)) throw new ShoppingError('cart_changed', 409);
  const groups = cart.deliveryGroups.nodes;
  if (!groups.length || groups.some((group) => !group.deliveryOptions.length)) throw new ShoppingError('no_shipping', 409);
  const chosen = groups.map((group) => group.selectedDeliveryOption ?? group.deliveryOptions[0]!);
  const subtotal = money(cart.cost.subtotalAmount);
  const shipping = chosen.reduce((sum, option) => sum + money(option.estimatedCost), 0);
  // カート全体の割引は小計に入っていない。引いた額より Shopify の合計が大きい分は、足された消費税。
  const discount = cart.discountAllocations.reduce((sum, item) => sum + money(item.discountedAmount), 0);
  const beforeTax = Math.max(0, subtotal + shipping - discount);
  // 後から届いた送料にかかる税は、まだ分からない。その時は、税まで入った合計とは言わない。
  const total = Math.max(beforeTax, money(cart.cost.totalAmount) + carrier);
  return {
    checkoutUrl: cart.checkoutUrl,
    quote: { lines, subtotal, shipping, shippingName: chosen[0]!.title, total, taxInTotal: !row.taxes_included && carrier === 0 && total > beforeTax },
  };
}

/** 支払いの画面を開く。お客さまが見た合計から変わっていたら、開かずに知らせる。 */
export async function openCheckout(env: Env['Bindings'], config: ShoppingConfig, row: ShoppingConnectionRow, customer: ShoppingCustomer, delivery: Delivery, expectedTotal: number, now: number): Promise<{ checkoutUrl: string; attempt: string }> {
  const attempt = crypto.randomUUID().replace(/-/g, '');
  const { quote, checkoutUrl } = await quoteOrder(env, config, row, customer, delivery, attempt);
  if (quote.total !== expectedTotal) throw new ShoppingError('price_changed', 409);
  if (new URL(checkoutUrl).protocol !== 'https:') throw new ShoppingError('shopify_failed');
  await env.DB.prepare('UPDATE shopping_customers SET attempt=?,updated_at=? WHERE ref=?').bind(attempt, iso(now), customer.ref).run();
  return { checkoutUrl, attempt };
}
