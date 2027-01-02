import Button from '../../components/ui/button/index.js';
import Card from '../../components/ui/card.js';
import Icon from '../../components/ui/icon.js';
import { PhotoCover } from '../../components/ui/photo-preview.js';
import { hasMenuDetail, menuPeriods, type MenuViewItem } from './menu-item.js';
import MenuPrice from './menu-price.js';
import styles from './menu.module.css';

/** 一覧の1品。説明か写真がある物だけ、カード全体を押して詳細を開ける。 */
export default function MenuItemCard({ item, onOpen }: { item: MenuViewItem; onOpen: () => void }) {
  const photo = item.photos[0];
  const course = item.kind === 'course';
  const facts = course ? [item.durationMinutes ? `${item.durationMinutes}分` : '', menuPeriods(item)].filter(Boolean).join('・') : '';
  const count = item.photos.length;
  return (
    <Card className="relative">
      <div className={styles.item}>
        <div className={styles.body}>
          <h2 className={`break-words [word-break:auto-phrase] font-bold leading-6 text-ink ${course ? 'text-lg' : 'text-[15px]'}`}>{item.name}</h2>
          {item.description?.trim() && <p className={`text-[13px] leading-5 text-liff-sub ${styles.summary}`}>{item.description}</p>}
          <div className={styles.meta}>
            {facts && <p className="text-[13px] leading-5 text-liff-sub">{facts}</p>}
            <MenuPrice item={item} />
          </div>
          {hasMenuDetail(item) && (
            <span aria-hidden="true" className={`text-[13px] leading-5 font-bold ${styles.more}`}>詳しく見る<Icon name="chevron-right" className="h-4 w-4" /></span>
          )}
        </div>
        {photo && <PhotoCover key={photo.url} src={photo.url} crop={photo} caption={count > 1 ? `写真 ${count}枚` : undefined} />}
      </div>
      {hasMenuDetail(item) && (
        <Button variant="card-cover" aria-haspopup="dialog"
          aria-label={`${item.name}の詳細を見る${count ? `（写真${count}枚）` : ''}`}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            onOpen();
          }} />
      )}
    </Card>
  );
}
