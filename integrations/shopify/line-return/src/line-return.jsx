import '@shopify/ui-extensions/preact';
import { render } from 'preact';
import { returnUrl } from './return-url.js';

export default function extension() {
  render(<LineReturn />, document.body);
}

/** 支払いの完了の画面に置く［LINEに戻る］。LINE のショッピングから来た注文の時だけ出す。 */
function LineReturn() {
  const url = returnUrl(shopify.attributes.value);
  return url ? <s-button variant="primary" href={url}>LINEに戻る</s-button> : null;
}
