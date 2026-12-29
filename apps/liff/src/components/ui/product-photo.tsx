import { useState, type ReactNode } from 'react';
import Icon from './icon.js';
import styles from './product-photo.module.css';

function Photo({ src, alt = '', lazy = false }: { src?: string | null; alt?: string; lazy?: boolean }) {
  return src ? <img src={src} alt={alt} loading={lazy ? 'lazy' : undefined} />
    : <span className={styles.none}><Icon name="image" className="h-8 w-8" /><span className="sr-only">写真はありません</span></span>;
}

/** 商品の写真。tile は一覧の札、cart はカートの行、order は注文履歴の行。 */
export default function ProductPhoto({ src, look, dimmed = false, children }: { src?: string | null; look: 'tile' | 'cart' | 'order'; dimmed?: boolean; children?: ReactNode }) {
  return <span className={`${styles[look]} ${dimmed ? styles.dimmed : ''}`}><Photo src={src} lazy={look === 'tile'} />{children && <span className={styles.flag}>{children}</span>}</span>;
}

/** 商品の詳細の、横に送る写真。 */
export function ProductPhotos({ images, name }: { images: string[]; name: string }) {
  const [shown, setShown] = useState(0);
  return (
    <>
      <div className={styles.photos} onScroll={(event) => setShown(Math.round(event.currentTarget.scrollLeft / event.currentTarget.clientWidth))}>
        {(images.length ? images : [null]).map((src, index) => <div key={`${src}${index}`} className={styles.slide}><Photo src={src} alt={index === 0 ? name : ''} /></div>)}
      </div>
      {images.length > 1 && <div className={styles.dots} aria-hidden="true">{images.map((src, index) => <span key={src + index} className={`${styles.dot} ${index === shown ? styles.dotOn : ''}`} />)}</div>}
    </>
  );
}
