import { MENU_PREVIEW_VIEW, type MenuPreviewConfig, type MenuPreviewView } from '@line-crm/shared';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import LiffLookScope from '../src/components/liff-look-scope.js';
import LiffHeader from '../src/components/ui/liff-header.js';
import { MenuItems } from '../src/pages/restaurant-menu/menu.js';
import { setCustomerLiffRuntime, type CustomerLiffRuntime } from '../src/lib/liff-runtime.js';
import { hasMenuDetail, type MenuViewItem } from '../src/pages/restaurant-menu/menu-item.js';
import styles from '../src/pages/restaurant-menu/menu.module.css';
import '../src/embedded.css';

const noPhoto = async () => null;

export function MenuPreview({ config, onView }: { config: MenuPreviewConfig; onView: (view: MenuPreviewView) => void }) {
  const item: MenuViewItem = { id: 'sample-menu', ...config.item };
  // 見本のタブも本物と同じく切り替えられる。料理の種類を変えたら、その種類を開く。
  const [kind, setKind] = useState(item.kind);
  useEffect(() => setKind(config.item.kind), [config.item.kind]);
  return (
    <LiffLookScope className={styles.page}>
      <LiffHeader title="メニュー" storeName={config.storeName} />
      <main className={`mx-auto w-full max-w-md space-y-4 px-4 pt-4 ${styles.content}`}>
        <MenuItems items={[item]} kind={kind} onKindChange={setKind} selected={config.view === 'detail' && hasMenuDetail(item) ? item : null}
          onSelect={(next) => onView(next ? 'detail' : 'list')} refreshPhoto={noPhoto} backCloses={false} />
      </main>
    </LiffLookScope>
  );
}

/** 入力のたびに内容だけを差し替える。作り直さないので、見ている場所が戻らない。 */
export function mountMenuPreview(container: HTMLElement, sdk: CustomerLiffRuntime): (config: MenuPreviewConfig) => void {
  // 管理画面で入力している間に窓が開き直っても、入力欄からフォーカスを奪わない。
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (options) { if (document.hasFocus()) focus.call(this, options); };
  setCustomerLiffRuntime(sdk);
  document.body.classList.add('sb-active');
  container.innerHTML = '';
  const root = createRoot(container);
  return (config) => root.render(<MenuPreview config={config} onView={(view) => parent.postMessage({ type: MENU_PREVIEW_VIEW, view }, location.origin)} />);
}
