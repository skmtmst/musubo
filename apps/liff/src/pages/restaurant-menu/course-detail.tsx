import type { RestaurantCustomerCourse } from '@line-crm/shared';
import { useEffect, useState } from 'react';
import { restaurantBookingApi } from '../../lib/api.js';
import { logFailure } from '../../lib/user-message.js';
import MenuDetail from './menu-detail.js';
import type { MenuViewItem } from './menu-item.js';

/** コース選びの1件を、まず手元の内容（表紙1枚）で詳細に出す。 */
function detailItem(course: RestaurantCustomerCourse): MenuViewItem {
  return {
    id: course.id, kind: 'course', name: course.name, price: course.price,
    description: course.description ?? null, durationMinutes: course.durationMinutes,
    servicePeriods: course.servicePeriods ?? [], allergens: course.allergens,
    photos: course.photoUrl ? [{ id: 'cover', url: course.photoUrl, x: 50, y: 50 }] : [],
  };
}

/** 予約のコース選びから開く詳細。メニューと同じ窓を使い、残りの写真は開いた時に読み足す。 */
export default function CourseDetail({ storeId, course, onClose }: { storeId: string; course: RestaurantCustomerCourse; onClose: () => void }) {
  const [item, setItem] = useState(() => detailItem(course));
  const read = () => restaurantBookingApi.menu({ storeId }).then((menu) => menu.items.find((entry) => entry.id === course.id));
  useEffect(() => {
    let live = true;
    // 読み足せなくても、表紙と説明は見られるままにする。
    void read().then((found) => { if (live && found) setItem(found); }, (cause) => logFailure('course-detail', cause));
    return () => { live = false; };
  }, [storeId, course.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <MenuDetail item={item} onClose={onClose}
      refreshPhoto={async (photoId) => {
        const photos = (await read())?.photos ?? [];
        return (photoId === 'cover' ? photos[0] : photos.find((photo) => photo.id === photoId))?.url ?? null;
      }} />
  );
}
