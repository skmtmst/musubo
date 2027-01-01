import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import LiffLookScope from '../../components/liff-look-scope.js';
import LoadingView from '../../components/loading-view.js';
import BottomBar from '../../components/ui/bottom-bar.js';
import Button from '../../components/ui/button/index.js';
import LiffHeader from '../../components/ui/liff-header.js';
import SegmentedControl from '../../components/ui/segmented-control.js';
import StatusView from '../../components/ui/status-view.js';
import { restaurantBookingApi, type RestaurantMenuData, type RestaurantMenuItem, type RestaurantMenuScope } from '../../lib/api.js';
import { logFailure } from '../../lib/user-message.js';
import MenuDetail from './menu-detail.js';
import MenuItemCard from './menu-item-card.js';
import type { MenuViewItem } from './menu-item.js';
import styles from './menu.module.css';

const choices = [
  { value: 'course', label: 'コース' },
  { value: 'a_la_carte', label: '単品' },
] as const;

type MenuLoad = { state: 'loading' | 'failed' } | { state: 'ready'; menu: RestaurantMenuData };

/** コースと単品の一覧と、押した時の詳細。お客さまの画面と管理画面の見本で同じ物を使う。 */
export function MenuItems({ items, kind, onKindChange, selected, onSelect, refreshPhoto, backCloses }: {
  items: readonly MenuViewItem[];
  kind: RestaurantMenuItem['kind'];
  onKindChange: (kind: RestaurantMenuItem['kind']) => void;
  selected: MenuViewItem | null;
  onSelect: (item: MenuViewItem | null) => void;
  refreshPhoto: (photoId: string) => Promise<string | null>;
  backCloses?: boolean;
}) {
  const screenItems = items.filter((item) => item.kind === kind);
  return (
    <>
      <SegmentedControl label="メニューの種類" choices={choices} value={kind} onChange={onKindChange}>
        <div className="space-y-3.5">
          {screenItems.length ? screenItems.map((item) => (
            <MenuItemCard key={item.id} item={item} onOpen={() => onSelect(item)} />
          )) : <StatusView icon="utensils" title={kind === 'course' ? 'コースは準備中です' : '単品メニューは準備中です'} />}
        </div>
      </SegmentedControl>
      {selected && <MenuDetail key={selected.id} item={selected} onClose={() => onSelect(null)} refreshPhoto={refreshPhoto} backCloses={backCloses} />}
    </>
  );
}

function MenuScreen({
  storeId, token, onBack,
}: { storeId?: string; token: string; onBack?: () => void }) {
  const [load, setLoad] = useState<MenuLoad>({ state: 'loading' });
  const [revision, setRevision] = useState(0);
  const [kind, setKind] = useState<RestaurantMenuItem['kind']>('course');
  const [selected, setSelected] = useState<MenuViewItem | null>(null);
  const ready = load.state === 'ready' ? load.menu : null;

  useEffect(() => {
    let current = true;
    const scope: RestaurantMenuScope = storeId ? { storeId } : { token };
    void restaurantBookingApi.menu(scope).then((menu) => {
      if (!current) return;
      if (menu.items.length && !menu.items.some((item) => item.kind === 'course')) setKind('a_la_carte');
      setLoad({ state: 'ready', menu });
    }).catch((error) => {
      if (!current) return;
      logFailure('restaurant-menu', error);
      setLoad({ state: 'failed' });
    });
    return () => { current = false; };
  }, [storeId, token, revision]);

  const bookingUrl = ready?.bookingUrl;
  return (
    <LiffLookScope className={styles.page}>
      <LiffHeader title="メニュー" storeName={ready?.storeName} onBack={onBack} backLabel="予約に戻る" />
      <main className={`mx-auto w-full max-w-md space-y-4 px-4 pt-4 ${styles.content}`}>
        {load.state === 'loading' && <LoadingView label="メニューを読み込んでいます" />}
        {load.state === 'failed' && (
          <StatusView icon="wifi-off" title="メニューを読み込めませんでした"
            body="通信状況を確認して、もう一度お試しください。"
            action={{ label: 'もう一度読み込む', onClick: () => {
              setLoad({ state: 'loading' });
              setRevision((previous) => previous + 1);
            } }} />
        )}
        {ready && (ready.items.length ? (
          <MenuItems items={ready.items} kind={kind} onKindChange={setKind} selected={selected} onSelect={setSelected}
            refreshPhoto={async (photoId) => {
              const next = await restaurantBookingApi.menu(storeId ? { storeId } : { token });
              return next.items.find((item) => item.id === selected?.id)?.photos.find((photo) => photo.id === photoId)?.url ?? null;
            }} />
        ) : <StatusView icon="utensils" title="メニューは準備中です" />)}
      </main>
      {bookingUrl && !onBack && (
        <BottomBar>
          <Button variant="primary" href={bookingUrl}>
            席を予約する
          </Button>
        </BottomBar>
      )}
    </LiffLookScope>
  );
}

export default function RestaurantMenu({ storeId, onBack }: { storeId?: string; onBack?: () => void } = {}) {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  return <MenuScreen key={storeId ?? token} storeId={storeId} token={token} onBack={onBack} />;
}
