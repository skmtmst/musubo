import type { RestaurantCustomerCourse } from '@line-crm/shared';
import { useState, type ReactNode } from 'react';
import DeferredSheet from '../../components/deferred-sheet.js';
import { FieldError } from '../../components/forms/controls.js';
import MenuChoiceCard, { MenuChoiceCardList } from '../../components/menu-choice-card.js';
import { coursePriceText } from '../../lib/seat-reserve.js';

const loadCourseDetail = () => import('../restaurant-menu/course-detail.js');

/**
 * ② コース (V8)。写真のカード（appearance="course"）で「席のみ」か公開コースを1つ選ぶ。席のみと写真の無いコースは「写真なし」の箱。
 * 押すと選ばれるだけで、進むのは下の操作の帯。選択を変えると呼ぶ側がその日の空きを読み直し、
 * 選んだ時刻がそのコースでも空いているかを下の帯で知らせる。担当を選ぶ段は飲食には無い。
 */
export default function SeatCourse({
  storeId,
  courses,
  value,
  seatOnlyMinutes,
  disabled,
  error,
  onChange,
  children,
}: {
  storeId: string;
  courses: RestaurantCustomerCourse[];
  /** 選んだコース。null は席のみ。 */
  value: string | null;
  /** 席のみの長さ（空きの実際の長さ）。分からないときは出さない。 */
  seatOnlyMinutes: number | null;
  /** 仮押さえの送信中は選び直させない（表示は B・送るのは A の食い違いを作らない）。 */
  disabled: boolean;
  error: string | null;
  onChange: (courseId: string | null) => void;
  /** 一覧の下に置く操作（メニューを見る）。 */
  children?: ReactNode;
}) {
  const [detail, setDetail] = useState<RestaurantCustomerCourse | null>(null);
  return (
    <div className="flex flex-col gap-3.5">
      <h2 className="text-xl font-bold text-ink">コースを選んでください</h2>
      <MenuChoiceCardList label="コース">
        <li>
          <MenuChoiceCard appearance="course" name="席のみ" durationMinutes={seatOnlyMinutes} selected={value === null} disabled={disabled} onSelect={() => onChange(null)} />
        </li>
        {courses.map((course) => (
          <li key={course.id}>
            <MenuChoiceCard
              appearance="course"
              name={course.name}
              photoUrl={course.photoUrl}
              durationMinutes={course.durationMinutes}
              priceText={coursePriceText(course.price)}
              selected={value === course.id}
              disabled={disabled}
              onSelect={() => onChange(course.id)}
              onShowDetail={course.description?.trim() || course.photoUrl ? () => setDetail(course) : undefined}
            />
          </li>
        ))}
      </MenuChoiceCardList>
      {error && <FieldError>{error}</FieldError>}
      {children}
      {detail && (
        <DeferredSheet label={detail.name} load={loadCourseDetail} onClose={() => setDetail(null)}>
          {(CourseDetail) => <CourseDetail storeId={storeId} course={detail} onClose={() => setDetail(null)} />}
        </DeferredSheet>
      )}
    </div>
  );
}
