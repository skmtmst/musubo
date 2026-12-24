import { DEFAULT_ALLERGY_OPTIONS,defaultRestaurantReservationForm,restaurantCourseServesIn,restaurantReservationAllergyAnswer,sameRestaurantReservationAllergyAnswer,restaurantReservationAnswerError,type RestaurantReservationAllergy } from '@line-crm/shared';
import { useRequestGeneration } from '../../lib/use-request-generation.js';
import { FieldError } from '../../components/forms/controls.js';
import Card from '../../components/ui/card.js';
import Badge from '../../components/ui/badge.js';
import { useUrlStep } from '../../lib/use-url-step.js';
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigationType, useParams, useSearchParams } from 'react-router-dom';
import liff from '../../lib/liff-runtime.js';
import type { CustomerSeatWaitlist, RestaurantCustomerAvailability, RestaurantCustomerBooking, RestaurantLateArrivalPolicy, RestaurantUnavailableReason } from '@line-crm/shared';
import LiffHeader from '../../components/ui/liff-header.js';
import LiffLookScope from '../../components/liff-look-scope.js';
import Stepper from '../../components/ui/Stepper.js';
import BottomBar from '../../components/ui/bottom-bar.js';
import Button from '../../components/ui/button/index.js';
import Icon from '../../components/ui/icon.js';
import SubmittingOverlay from '../../components/ui/submitting-overlay.js';
import ConfirmDialog from '../../components/ui/confirm-dialog.js';
import LoadingView,{InlineStatus} from '../../components/loading-view.js';
import LoadErrorView from '../../components/load-error-view.js';
import StatusView from '../../components/ui/status-view.js';
import { api, restaurantBookingApi } from '../../lib/api.js';
import { logFailure } from '../../lib/user-message.js';
import {
  addDays,
  dayChips,
  dayReason,
  hasOpenSlot,
  lateRule,
  longDate,
  md,
  newRequestId,
  normalizePhone,
  noteProblem,
  phoneProblem,
  seatText,
  seatErrorMessage,
  upcomingBookings,
  waitlistEligibleSlots,
  weekday,
  zonedParts,
  zonedToday,
} from '../../lib/seat-reserve.js';
import DeferredSheet from '../../components/deferred-sheet.js';
import SeatPick, { type DaySlots } from './seat-pick.js';
import SeatCourse from './seat-course.js';
import SeatConfirm from './seat-confirm.js';
import SeatDone from './seat-done.js';
import SeatMine from './seat-mine.js';
import { EMPTY_ALLERGY_DRAFT, allergyInputProblem, allergyPayload, allergyRejected, type AllergyDraft } from '../../lib/allergy-choice.js';
const loadSeatWaitlistSheet = () => import('../../components/seat-waitlist-sheet.js');
const loadWaitlistOffer = () => import('../../components/waitlist-offer-content.js');
const RestaurantMenu = lazy(() => import('../restaurant-menu/menu.js'));
import { restaurantInitialOptions, restaurantLinkPath, type RestaurantInitialPrefetch } from '../../lib/restaurant-initial.js';
import { getLiffId } from '../../lib/liff-auth.js';
import { SEAT_UNCONFIRMED_TEXT, forgetUnconfirmedHold, readHold, rememberUnconfirmedHold, storedUnconfirmedHold } from '../../lib/seat-unconfirmed.js';

import type { View, Course, Store } from './seat-reserve-types.js';

/** 手順の帯。サロンの「メニュー・担当・日時・確認」と同じ形で、飲食は担当の代わりにコースを選ぶ。 */
const STEPS_WITH_COURSE = ['人数・日時', 'コース', '確認'];
/** 公開コースが無い店は選ぶ物が席のみなので、コースの段を出さない。 */
const STEPS_SEAT_ONLY = ['人数・日時', '確認'];
/** 日にちの帯の日数（承認された形は1週間）。 */
const STRIP_DAYS = 7;

type SubmittingKind = 'hold' | 'confirm' | 'reschedule' | 'cancel' | 'unwaitlist' | 'check';
const SUBMITTING_TITLES: Record<SubmittingKind, string> = {
  hold: 'お席を確保しています…',
  confirm: 'ご予約を送信しています…',
  reschedule: 'ご予約を変更しています…',
  cancel: 'ご予約を取り消しています…',
  unwaitlist: '登録を外しています…',
  check: 'ご予約を確かめています…',
};

/** 選んだ日が帯に入るよう、帯の始まりを最小限だけ動かす。今日より早い日は出さない。 */
/** アレルギーを聞く店だけ、その欄名（完了・自分の予約で答えを見せる）。 */
function allergyLabel(store: Store): string | undefined {
  const field = (store.reservationForm?.definition ?? defaultRestaurantReservationForm()).fields.find(item => item.id === 'allergy');
  return field?.enabled === false ? undefined : field?.label;
}

function stripStartFor(current: string, picked: string, today: string): string {
  const start = current || today;
  if (picked < start) return picked < today ? today : picked;
  if (picked > addDays(start, STRIP_DAYS - 1)) {
    const shifted = addDays(picked, -(STRIP_DAYS - 1));
    return shifted < today ? today : shifted;
  }
  return start;
}
/** 受付期間が分からないとき（設定を読めなかったとき）だけ使う、帯の長さ。 */
const BAND_FALLBACK_DAYS = 60;
/** 横に流せる帯の日。今日から、予約できる最後の日まで。選んだ日がその先でも（URLで開いた日など）必ず含む。 */
function bandOf(today: string, last: string | undefined, date: string): string[] {
  if (!today) return [];
  const wanted = [last ?? addDays(today, BAND_FALLBACK_DAYS), date].sort().at(-1)!;
  return dayChips(today, Math.round((Date.parse(wanted) - Date.parse(today)) / 86_400_000) + 1).map((c) => c.date);
}
const stripOf = (start: string): string[] => (start ? dayChips(start, STRIP_DAYS).map((c) => c.date) : []);

/**
 * 飲食店の席の予約 (★V8 sAnyy)。入口は ?page=restaurant&token=...。
 * token は管理画面の「LINE 予約の URL」から店を決める。?view=mine で変更・取り消しから開く。
 * 流れ：① 人数と日時 → ② コース（公開コースがある店だけ）→ 仮押さえ → ③ 確認 (残り時間) → 確定 → 受け付けました。
 * 変更は ①② で選び直して確認で「この内容に変える」(仮押さえなし・版を指定)。担当を選ぶ段は無い。
 */
export default function SeatReserve({ initialPrefetch, accountName }: { initialPrefetch?: RestaurantInitialPrefetch; accountName?: string } = {}) {
  const route = useParams();
  const [params, setParams] = useSearchParams();
  const legacy = window.location.pathname.match(/\/restaurant\/reserve\/([^/]+)$/)?.[1];
  let legacyToken='';try{legacyToken=legacy ? decodeURIComponent(legacy):'';}catch{}
  const token = route.token ?? params.get('token') ?? legacyToken;
  const defaultGuests = restaurantInitialOptions(params).guestCount;
  const initialRequest = useRef(initialPrefetch);
  const loadAttempt = useRef(0);
  const [courses,setCourses] = useState<Course[]>([]);
  const [courseId,setCourseId] = useState<string|null>(null);
  const courseRef = useRef<string|null>(null);
  const [referrals,setReferrals] = useState<import('@line-crm/shared').RestaurantReferralCandidate[]>([]);
  const [referralLoaded,setReferralLoaded] = useState(false);
  const [referralError,setReferralError] = useState(false);
  const [referralRetrying,setReferralRetrying] = useState(false);
  const referralRetryBusyRef = useRef(false);
  const [referringStoreId,setReferringStoreId] = useState<string | null>(null);
  const busyRef = useRef(false);
  const showMine = params.get('view') === 'mine';
  const [store, setStore] = useState<Store | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'error' | 'missing' | 'ready'>('loading');
  const navigationType = useNavigationType();
  const [view, setView] = useUrlStep<View>(params.get('view') === 'mine' ? 'mine' : 'pick', { search: params.toString(), write: (query, replace) => setParams(query, { replace }), navigationType });
  const [today, setToday] = useState('');
  /* 帯の始まり。帯は stripOf(stripStart) の7日。 */
  const [stripStart, setStripStart] = useState('');
  const strip = stripOf(stripStart);
  /* 予約できる最後の日。設定を読めなかったときは分からないので、止めない。 */
  const [lastDate, setLastDate] = useState<string | undefined>(undefined);
  /* 日を選んだ回数。同じ日を選んでも、流していた帯をその日へ送る。 */
  const [reveal, setReveal] = useState(0);
  /* 本人が日を選んだら、空きが無くても勝手に別の日へ替えない（はじめの自動選択だけ行う）。 */
  const dateTouched = useRef(false);
  const [days, setDays] = useState<Record<string, DaySlots>>({});
  const daysRef = useRef(days);
  daysRef.current = days;
  /* 空きが無い日の理由と、店の遅れたときの決まり（空きの口が返す）。 */
  const [reasons, setReasons] = useState<Record<string, RestaurantUnavailableReason | undefined>>({});
  const [late, setLate] = useState<RestaurantLateArrivalPolicy | null>(null);
  /* ご要望・電話・生年月日（任意）。確定の口へ送る。 */
  const [note, setNote] = useState('');
  const [phone, setPhone] = useState('');
  const [birthday, setBirthday] = useState('');
  /* アレルギーは選ぶ形（管理画面と同じ候補）。候補を確かめられない時だけ、選んだ物を「そのほか」で送る。 */
  const [allergy,setAllergy]=useState<AllergyDraft>(EMPTY_ALLERGY_DRAFT);
  const [allergyAsOther,setAllergyAsOther]=useState(false);
  const [allergyError,setAllergyError]=useState<string|null>(null);
  const allergyRejections=useRef(0);
  /* 確定がすでに受け付け済みで、あとから変えた内容が届かなかった時の知らせ。 */
  const [doneNotice,setDoneNotice]=useState<string|null>(null);
  const [guestCount, setGuestCount] = useState(defaultGuests);
  const [date, setDate] = useState('');
  const [startsAt, setStartsAt] = useState<string | null>(null);
  const [cancelMinutes, setCancelMinutes] = useState<number | null>(null);
  const [hold, setHold] = useState<RestaurantCustomerBooking | null>(null);
  const [holdMinutes, setHoldMinutes] = useState(0);
  const [expired, setExpired] = useState(false);
  const [target, setTarget] = useState<RestaurantCustomerBooking | null>(null);
  const [result, setResult] = useState<{ booking: RestaurantCustomerBooking; changed: boolean } | null>(null);
  const [mine, setMine] = useState<RestaurantCustomerBooking[]>([]);
  const [mineLoading, setMineLoading] = useState(false);
  const [mineRefreshFailed, setMineRefreshFailed] = useState(false);
  const mineLoadingRef = useRef(false);
  const mineReloadGenRef = useRef(0);
  const cancelledRowsRef = useRef<Map<string, RestaurantCustomerBooking>>(new Map());
  const [cancelling, setCancelling] = useState<RestaurantCustomerBooking | null>(null);
  const [myWaitlists, setMyWaitlists] = useState<CustomerSeatWaitlist[]>([]);
  const [myWaitlistLoading, setMyWaitlistLoading] = useState(false);
  const [myWaitlistError, setMyWaitlistError] = useState<string | null>(null);
  const [myWaitlistActionError, setMyWaitlistActionError] = useState<string | null>(null);
  const [myWaitlistActionNotice, setMyWaitlistActionNotice] = useState<string | null>(null);
  const [removingWaitlist, setRemovingWaitlist] = useState<CustomerSeatWaitlist | null>(null);
  const [removingWaitlistId, setRemovingWaitlistId] = useState<string | null>(null);
  const [waitlistOffer, setWaitlistOffer] = useState<{ id: string; decline: boolean } | null>(null);
  const [myWaitlistNow, setMyWaitlistNow] = useState(() => Date.now());
  const waitlistReloadGenRef = useRef(0);
  const waitlistLoadedStoreRef = useRef<string | null>(null);
  const waitlistRemoveBusyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [submittingKind, setSubmittingKind] = useState<SubmittingKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState('LINEのお客さま');
  /* 席のみの長さは、席のみで読んだ空きの実際の長さ（店の今の決まり）。決め打ちしない。 */
  const [seatOnlyMinutes, setSeatOnlyMinutes] = useState<number | null>(null);
  const [showMenu, setShowMenu] = useState(false);
  const menuButton = useRef<HTMLButtonElement | null>(null);
  const menuOrigin = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (menuOrigin.current === null) return;
    if (showMenu) {
      window.scrollTo(0, 0);
      return;
    }
    window.scrollTo(0, menuOrigin.current);
    menuOrigin.current = null;
    menuButton.current?.focus({ preventScroll: true });
  }, [showMenu]);

  // 再実行だけ同じ受付番号を使う。選び直したら新しくする。
  const requestId = useRef<string | null>(null);
  const unconfirmedRef = useRef<string | null>(null);
  const [unconfirmedId, setUnconfirmedId] = useState<string | null>(null);
  const reopenChecked = useRef<string | null>(null);
  const generation = useRef(0);
  // お取りしていた席を返している途中。返し終わるまで次の仮押さえを送らない（自分の席と取り合わない）。
  const releasing = useRef<Promise<void> | null>(null);

  const requestContext = JSON.stringify([token, store?.id, view, target?.id, date, guestCount, startsAt, courseId]);
  const mutation = useRequestGeneration(requestContext);
  useLayoutEffect(() => { busyRef.current = false; waitlistRemoveBusyRef.current = false; setBusy(false); setSubmittingKind(null); setRemovingWaitlistId(null); setReferringStoreId(null); }, [requestContext]);

  const [waitlistEnabled,setWaitlistEnabled]=useState(false);
  const [waitlistOpen, setWaitlistOpen] = useState(false);
  const currentSlots=Array.isArray(days[date]) ? days[date] as import('@line-crm/shared').RestaurantCustomerSlot[] : null;
  const eligibleWaitlistSlots = waitlistEnabled ? waitlistEligibleSlots(currentSlots, reasons[date]) : [];
  const fullStartsAt=currentSlots?.find(s=>!s.available)?.startsAt;
  // 受付終了・座れない人数の日は系列店の案内を出さない（「ほかの日を選んでください」と二重に言わない）。
  const canRefer=view!=='mine' && !!currentSlots && reasons[date] !== 'cutoff' && reasons[date] !== 'party_too_large' && (!!fullStartsAt || !hasOpenSlot(currentSlots));
  useEffect(()=>{
    if(!store || !canRefer){setReferrals([]);setReferralLoaded(false);return;}
    let live=true;setReferralLoaded(false);setReferralError(false);
    restaurantBookingApi.referrals(store.id,date,guestCount,fullStartsAt,courseId).then(r=>{if(live){setReferrals(r.data);setReferralLoaded(true);}}).catch(()=>{if(live)setReferralError(true);});
    return()=>{live=false;};
  },[store?.id,date,guestCount,courseId,fullStartsAt,canRefer]);
  /* コースの段で絞る時間帯。進んだときの枠の値を保ち、読み直し中や席のみの枠が消えたときも外さない。 */
  const [coursePeriod,setCoursePeriod]=useState<import('@line-crm/shared').RestaurantServicePeriod|null|undefined>(undefined);

  const fetchDay = useCallback(
    async (s: Store, d: string, guests: number, gen: number) => {
      setDays((prev) => ({ ...prev, [d]: 'loading' }));
      // お取りしていた席を返している間は、返し終わってから読む（自分の席を満席と見せない）。
      // 待つ間に人数・コースを選び直していたら（世代が進む）、古い条件では読まずに捨てる。
      if (releasing.current) {
        await releasing.current;
        if (gen !== generation.current) return;
      }
      const course = courseRef.current;
      try {
        const r = await restaurantBookingApi.availability(s.id, d, guests, course);
        if (gen !== generation.current) return;
        const first = r.data.slots[0];
        const stay = first ? Math.round((Date.parse(first.endsAt) - Date.parse(first.startsAt)) / 60000) : NaN;
        if (course === null && Number.isFinite(stay) && stay > 0) setSeatOnlyMinutes(stay);
        setCancelMinutes(r.data.cancelDeadlineMinutesBefore);
        setLate(r.data.lateArrivalPolicy ?? null);
        setReasons((prev) => ({ ...prev, [d]: hasOpenSlot(r.data.slots) ? undefined : dayReason(r.data.slots, r.data.unavailableReason) }));
        setDays((prev) => ({ ...prev, [d]: r.data.slots }));
      } catch (e) {
        if (gen !== generation.current) return;
        const status = (e as { status?: number }).status;
        // 400 は予約できる日の外・営業時間が無い日。休みと同じに扱う。
        if (status !== 400) logFailure('seat-availability', e);
        setDays((prev) => ({ ...prev, [d]: status === 400 ? 'closed' : 'error' }));
      }
    },
    [],
  );

  const loadDays = useCallback(
    async(s: Store, list: string[], guests: number, prefetched?:Array<import('@line-crm/shared').RestaurantCustomerAvailability|null|{error:'unavailable'}>) => {
      const gen = ++generation.current;
      setDays(Object.fromEntries(list.map(d=>[d,'loading' as const])));
      if(releasing.current){await releasing.current;if(gen!==generation.current)return;}
      const course=courseRef.current;
      try{
        const result=prefetched?{data:prefetched}:await restaurantBookingApi.availabilityWeek(s.id,list,guests,course);
        if(gen!==generation.current)return;
        if(!Array.isArray(result.data)||result.data.length!==list.length)throw new Error('Invalid availability week');
        for(const [index,d] of list.entries()){
          const day=result.data[index];
          if(!day){setDays(prev=>({...prev,[d]:'closed'}));continue;}
          if('error' in day){setDays(prev=>({...prev,[d]:'error'}));continue;}
          const first=day.slots[0],stay=first?(Date.parse(first.endsAt)-Date.parse(first.startsAt))/60000:NaN;
          if(course===null&&Number.isFinite(stay)&&stay>0)setSeatOnlyMinutes(stay);
          setCancelMinutes(day.cancelDeadlineMinutesBefore);setLate(day.lateArrivalPolicy??null);
          setReasons(prev=>({...prev,[d]:hasOpenSlot(day.slots)?undefined:dayReason(day.slots,day.unavailableReason)}));
          setDays(prev=>({...prev,[d]:day.slots}));
        }
      }catch(e){if(gen===generation.current){logFailure('seat-availability',e);setDays(Object.fromEntries(list.map(d=>[d,'error' as const])));}}
    },[],
  );

  /** まだ読んでいない日だけを1週ずつ読んで足す（読んだ日は消さない）。帯を流した先と、カレンダーの月で使う。 */
  const loadMissing = useCallback(async (s: Store, list: string[], guests: number) => {
    const missing = list.filter((d) => daysRef.current[d] === undefined || daysRef.current[d] === 'error');
    if (!missing.length) return;
    const gen = generation.current;
    const course = courseRef.current;
    setDays((prev) => ({ ...prev, ...Object.fromEntries(missing.map((d) => [d, 'loading' as const])) }));
    if (releasing.current) { await releasing.current; if (gen !== generation.current) return; }
    const weeks = Array.from({ length: Math.ceil(missing.length / STRIP_DAYS) }, (_, i) => missing.slice(i * STRIP_DAYS, (i + 1) * STRIP_DAYS));
    await Promise.all(weeks.map(async (week) => {
      try {
        const result = await restaurantBookingApi.availabilityWeek(s.id, week, guests, course);
        if (gen !== generation.current) return;
        if (!Array.isArray(result.data) || result.data.length !== week.length) throw new Error('Invalid availability week');
        const read = week.map((d, index) => {
          const day = result.data[index];
          return { d, slots: !day ? 'closed' as const : 'error' in day ? 'error' as const : day.slots, reason: day && !('error' in day) && !hasOpenSlot(day.slots) ? dayReason(day.slots, day.unavailableReason) : undefined };
        });
        // 店の決まり（取り消しの期限・遅れたとき）は日によらない。はじめの週で読めなかった店のために、ここでも受け取る。
        const rule = result.data.find((day): day is RestaurantCustomerAvailability => !!day && !('error' in day));
        if (rule) { setCancelMinutes(rule.cancelDeadlineMinutesBefore); setLate(rule.lateArrivalPolicy ?? null); }
        setReasons((prev) => ({ ...prev, ...Object.fromEntries(read.map((x) => [x.d, x.reason])) }));
        setDays((prev) => ({ ...prev, ...Object.fromEntries(read.map((x) => [x.d, x.slots])) }));
      } catch (e) {
        if (gen !== generation.current) return;
        logFailure('seat-availability', e);
        setDays((prev) => ({ ...prev, ...Object.fromEntries(week.map((d) => [d, 'error' as const])) }));
      }
    }));
  }, []);

  const applyMineRows = useCallback((rows: RestaurantCustomerBooking[]) => {
    const upcoming = upcomingBookings(rows);
    const serverById = new Map(rows.map((row) => [row.id, row]));
    const merged = [...upcoming];
    for (const [id, fallback] of cancelledRowsRef.current) {
      if (merged.some((row) => row.id === id)) continue;
      const fromServer = serverById.get(id);
      merged.push(fromServer ? { ...fromServer, status: 'cancelled' } : fallback);
    }
    merged.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    setMine(merged);
    setMineRefreshFailed(false);
  }, []);

  const loadMine = useCallback(async (s: Store) => {
    const gen = ++mineReloadGenRef.current;
    const r = await restaurantBookingApi.mine(s.id);
    if (gen !== mineReloadGenRef.current) return;
    applyMineRows(r.data);
  }, [applyMineRows]);

  const loadWaitlists = useCallback(async (s: Store, options?: { silent?: boolean }) => {
    const gen = ++waitlistReloadGenRef.current;
    waitlistLoadedStoreRef.current = s.id;
    if (!options?.silent) {
      setMyWaitlistLoading(true);
      setMyWaitlistError(null);
    }
    try {
      const r = await api.seatWaitlists({ active: true, storeId: s.id });
      if (gen !== waitlistReloadGenRef.current) return;
      if (!r || !Array.isArray(r.waitlist)) throw new Error('Invalid seat waitlist response');
      setMyWaitlists(r.waitlist);
      setMyWaitlistNow(Date.now());
      setMyWaitlistError(null);
    } catch (e) {
      if (gen !== waitlistReloadGenRef.current) return;
      logFailure('seat-waitlist-mine', e);
      if (!options?.silent) {
        setMyWaitlistError('空いたら知らせるの登録を読み込めませんでした。もう一度お試しください。');
      }
    } finally {
      if (gen === waitlistReloadGenRef.current && !options?.silent) {
        setMyWaitlistLoading(false);
      }
    }
  }, []);

  const load = useCallback(async () => {
    setLoadState('loading');
    setWaitlistEnabled(false);
    const attempt = ++loadAttempt.current;
    // 待ち受付の設定が読めるまではボタンを出さず、予約本体の描画は先に進める。
    const settingsPromise = api.bookingSettings().catch(cause=>{logFailure('seat-booking-settings',cause);return null;});
    void settingsPromise.then(settings=>{
      if (settings && attempt===loadAttempt.current) setWaitlistEnabled(settings.liff_show_full_slots!==false&&settings.liff_waitlist_enabled!==false);
    });
    try {
      const options = restaurantInitialOptions(params);
      const request = initialRequest.current;
      const prefetched = request && request.liffId===getLiffId() && request.path===restaurantLinkPath(token,options) ? await request.result : null;
      if(attempt!==loadAttempt.current)return;
      initialRequest.current = undefined;
      const link = prefetched ?? await restaurantBookingApi.link(token,options);
      if(attempt!==loadAttempt.current)return;
      const s = link.data;
      const t = zonedToday(s.timezone);
      const coursesPromise=s.initial?Promise.resolve(setCourses(s.initial.courses)):restaurantBookingApi.courses(s.id).then(cset=>setCourses(cset.data));
      setStore(s);
      setToday(t);
      void settingsPromise.then(settings=>{
        if (attempt===loadAttempt.current) setLastDate(Number.isInteger(settings?.booking_window_days) ? addDays(t, settings!.booking_window_days) : undefined);
      });
      const requested=params.get('date');
      const hasRequestedDate = Boolean(requested && /^\d{4}-\d{2}-\d{2}$/.test(requested) && requested >= t);
      if (hasRequestedDate) dateTouched.current = true;
      const selected = hasRequestedDate ? requested! : t;
      const start = stripStartFor(t, selected, t);
      setStripStart(start);
      setDate(selected);
      const list = stripOf(start);
      if (!list.includes(selected)) list.push(selected);
      const mineOnly = showMine && s.initial?.mineOnly === true;
      if(mineOnly) {
        if(typeof s.initial?.cancelDeadlineMinutesBefore!=='number')throw new Error('Invalid cancellation deadline');
        setCancelMinutes(s.initial.cancelDeadlineMinutesBefore);
        setDays({});
      }
      await Promise.all([coursesPromise,...(mineOnly?[]:[loadDays(s,list,defaultGuests,s.initial?.dates.join()===list.join()?s.initial.availability:undefined)]),...(showMine?[s.initial?.bookings?Promise.resolve(applyMineRows(s.initial.bookings)):loadMine(s),loadWaitlists(s)]:[])]);
      if(attempt===loadAttempt.current)setLoadState('ready');
    } catch (e) {
      logFailure('seat-link', e);
      if(attempt===loadAttempt.current)setLoadState((e as { status?: number }).status === 404 ? 'missing' : 'error');
    }
  }, [token, loadDays, loadMine, loadWaitlists, showMine]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    liff
      .getProfile()
      .then((p) => p.displayName && setCustomerName(p.displayName))
      .catch((e) => logFailure('seat-profile', e));
  }, []);

  useEffect(() => {
    if (view === 'mine' && store && waitlistLoadedStoreRef.current !== store.id) {
      void loadWaitlists(store);
    }
  }, [view, store, loadWaitlists]);

  useEffect(() => {
    if (view !== 'mine' || !myWaitlists.some((w) => w.status === 'invited')) return;
    const timer = window.setInterval(() => setMyWaitlistNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [view, myWaitlists]);

  // はじめに開いた日に空きが無ければ、帯で空きのある最初の日を選んでおく。本人が日を選んだ後は替えない。
  useEffect(() => {
    if (dateTouched.current || !strip.length || startsAt) return;
    const cur = days[date];
    if (Array.isArray(cur) && cur.some((x) => x.available)) return;
    if (strip.some((d) => days[d] === undefined || days[d] === 'loading')) return;
    const first = strip.find((d) => {
      const v = days[d];
      return Array.isArray(v) && v.some((x) => x.available);
    });
    if (first && first !== date && strip.includes(date)) setDate(first);
  }, [stripStart, days, date, startsAt]); // eslint-disable-line react-hooks/exhaustive-deps

  // 仮押さえの送信中は選び直させない（表示は B・確定は A の食い違いを作らない）。
  function pickGuests(n: number) {
    if (!store || busy || n === guestCount) return;
    setGuestCount(n);
    setWaitlistOpen(false);
    setReferrals([]);setReferralLoaded(false);
    setStartsAt(null);
    setError(null);
    requestId.current = null;
    const list = [...strip];
    if (!list.includes(date)) list.push(date);
    void loadDays(store, list, n);
  }

  /** 日を選ぶ（帯・左右・カレンダー）。帯を選んだ日が入るように動かし、まだ読んでいない帯の日の空きを読む。 */
  function pickDate(d: string) {
    if (!store || busy || d < today) return;
    dateTouched.current = true;
    setWaitlistOpen(false);
    setReveal((n) => n + 1);
    // 同じ日を選んだときは、時刻を消さずに帯だけその日へ送る。
    if (d === date && Array.isArray(days[d])) return;
    const start = stripStartFor(stripStart, d, today);
    setStripStart(start);
    setDate(d);
    setReferrals([]);setReferralLoaded(false);
    setStartsAt(null);
    setError(null);
    requestId.current = null;
    void loadMissing(store, stripOf(start), guestCount);
  }

  /** 帯を指で流した。選んだ日は変えず、見えた日の空きだけ読む。 */
  function moveStrip(start: string) {
    if (!store || start === stripStart) return;
    setStripStart(start);
    void loadMissing(store, stripOf(start), guestCount);
  }

  function pickTime(s: string | null) {
    if (busy) return;
    setStartsAt(s);
    setError(null);
    requestId.current = null;
  }

  const slot = (() => {
    const v = days[date];
    return Array.isArray(v) ? v.find((x) => x.startsAt === startsAt) ?? null : null;
  })();
  /* 時刻が同じでも、取得した空きで満席なら進めない（コースを替えたときなど）。 */
  const slotOpen = slot?.available === true;
  const hasCourses = courses.length > 0;

  /** 席を返す。前の席を返している途中なら、その後に続けて返す（返し終わるまで次の仮押さえ・空きの読み込みを待たせる）。 */
  function queueRelease(id: string, version: number) {
    const run = () => restaurantBookingApi.cancel(id, version).then(() => undefined, (e) => logFailure('seat-release', e));
    const pending = releasing.current ? releasing.current.then(run) : run();
    releasing.current = pending;
    void pending.finally(() => {
      if (releasing.current === pending) releasing.current = null;
    });
  }

  /** お取りしていた席を返す (ほかのお客さまが選べるように)。失敗しても期限で外れるので止めない。 */
  function releaseHold() {
    const current = hold;
    setHold(null);
    setExpired(false);
    requestId.current = null;
    if (!current || expired) return;
    queueRelease(current.id, current.version);
  }

  /** 確定の結果を確かめられていない仮押さえ（hold.id）。確かめるまでは新しい仮押さえを作らない。 */
  function setUnconfirmed(storeId: string, id: string | null) {
    const prev = unconfirmedRef.current;
    unconfirmedRef.current = id;
    setUnconfirmedId(id);
    if (id) void rememberUnconfirmedHold(storeId, id);
    else if (prev) void forgetUnconfirmedHold(storeId, prev);
  }

  /** 受付済みと確かめられた：受付済みの画面へ（2件目は作らない）。 */
  function showConfirmed(row: RestaurantCustomerBooking, notice: string | null) {
    setDoneNotice(notice);
    setResult({ booking: row, changed: false });
    setHold(null);
    setExpired(false);
    requestId.current = null;
    setError(null);
    setView('done');
  }

  /** 仮押さえを画面から外す（返すのは呼ぶ側）。 */
  function dropHold() {
    setHold(null);
    setExpired(false);
    requestId.current = null;
  }

  /**
   * 確かめられていない仮押さえがあれば、先に読み直す。続けてよい（新しい仮押さえ・選び直し）時だけ true。
   * 受付済み：onConfirmed が 'done' なら受付済みの画面へ（false）、'continue'（予約の一覧で見た後）なら続ける。
   * まだ仮押さえ：返してから続ける。取り消し済み・期限切れ：そのまま続ける。読めない：止めて「前のご予約が入っている可能性」。
   */
  async function settleUnconfirmed(onConfirmed: 'done' | 'continue'): Promise<boolean> {
    const id = unconfirmedRef.current;
    if (!id) return true;
    if (!store || busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    setSubmittingKind('check');
    try {
      const check = await readHold(store.id, id);
      if (unconfirmedRef.current !== id) return false;
      if (check.kind === 'unknown') {
        setError(SEAT_UNCONFIRMED_TEXT.blocked);
        return false;
      }
      setUnconfirmed(store.id, null);
      setError(null);
      if (check.kind === 'confirmed') {
        if (onConfirmed === 'done') { showConfirmed(check.row, null); return false; }
        // 受付済みの予約は返さない（画面から外すだけ）。
        dropHold();
        return true;
      }
      if (check.kind === 'held') queueRelease(check.row.id, check.row.version);
      dropHold();
      return true;
    } finally {
      busyRef.current = false;
      setBusy(false);
      setSubmittingKind(null);
    }
  }

  /** 確認の画面の「もう一度確かめる」（時間切れの時も）。確認の画面に留まったまま、その予約を読み直す。 */
  async function recheck() {
    const id = unconfirmedRef.current;
    if (!store || !id || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setSubmittingKind('check');
    setError(null);
    try {
      const check = await readHold(store.id, id);
      if (unconfirmedRef.current !== id) return;
      if (check.kind === 'unknown') {
        setError(SEAT_UNCONFIRMED_TEXT.unknown);
        return;
      }
      setUnconfirmed(store.id, null);
      if (check.kind === 'confirmed') showConfirmed(check.row, null);
      // まだ仮押さえ：受け付けていないと確かめられた。そのまま「予約する」を押し直せる。
      // お店の今の期限・版で持ち直す（時間切れの表示から読み直した時も、押し直せるように）。
      else if (check.kind === 'held') {
        setHold(check.row);
        setExpired(false);
        setError(seatErrorMessage({}));
      }
      else {
        setExpired(true);
        setError(SEAT_UNCONFIRMED_TEXT[check.kind]);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
      setSubmittingKind(null);
    }
  }

  // 端末の戻るなどで確認を離れたら、お取りしていた席を返す（古い席を抱えたまま別のコースで取り直さない）。
  // 空きは返し終わってから、今の日・人数・コースで読み直す。
  useEffect(() => {
    if ((view === 'pick' || view === 'course') && hold && !target) {
      // 確定の結果が分からないまま戻った：先にその予約を読み直す。読めなければ確認の画面へ戻す（新しい仮押さえを作らない）。
      if (unconfirmedRef.current) {
        void settleUnconfirmed('done').then((go) => {
          if (go) { if (store) void fetchDay(store, date, guestCount, generation.current); }
          else if (unconfirmedRef.current) setView('confirm', { replace: true });
        });
        return;
      }
      releaseHold();
      if (store) void fetchDay(store, date, guestCount, generation.current);
    }
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  // 開いた時：この店・この本人の確かめられていない仮押さえが端末に控えてあれば、先に照合する。
  useEffect(() => {
    if (loadState !== 'ready' || !store || reopenChecked.current === store.id) return;
    reopenChecked.current = store.id;
    const s = store;
    void (async () => {
      const id = await storedUnconfirmedHold(s.id);
      if (!id) return;
      unconfirmedRef.current = id;
      setUnconfirmedId(id);
      const check = await readHold(s.id, id);
      if (unconfirmedRef.current !== id) return;
      // 読めない：控えたまま。日時・コースの段に「前のご予約が入っている可能性」を出し続ける（pendingNotice）。
      if (check.kind === 'unknown') return;
      setUnconfirmed(s.id, null);
      if (check.kind === 'held') queueRelease(check.row.id, check.row.version);
      else if (check.kind === 'confirmed' && !showMine) showConfirmed(check.row, null);
    })();
  }, [loadState, store]); // eslint-disable-line react-hooks/exhaustive-deps

  // 日時の段で、選んでいた時刻が取得した空きで満席になっていたら外す（押せない「次へ」に理由が出るように）。
  useEffect(() => {
    const v = days[date];
    if (view === 'pick' && startsAt && v !== undefined && v !== 'loading' && v !== 'error' && !slotOpen && !busyRef.current) setStartsAt(null);
  }, [view, days, date, startsAt, slotOpen]);

  // 開けない段は前の段へ置き換える（端末の戻る・進むで、席を返した後の確認、変更中で時刻が無い・空いていない確認、
  // コースの無い店のコースの段を開いたとき）。変更中で時刻が無ければ日時の段、それ以外はコースの段（空いていない理由と選び直す道が出る）。
  useEffect(() => {
    if (loadState !== 'ready') return;
    if (view === 'confirm' && !busyRef.current && (target ? !slotOpen : !hold)) setView(!hasCourses || (target && !slot) ? 'pick' : 'course', { replace: true });
    else if (view === 'course' && !hasCourses) setView('pick', { replace: true });
  }, [view, hold, target, hasCourses, loadState, slotOpen, slot]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 日時の段の「次へ」。公開コースがある店はコースの段へ、無い店はそのまま仮押さえする。 */
  function goNext() {
    if (!slotOpen || busyRef.current) return;
    if (!target && unconfirmedRef.current) {
      void settleUnconfirmed('done').then((go) => { if (go) goNext(); });
      return;
    }
    if (!hasCourses) {
      void proceed();
      return;
    }
    setError(null);
    // 選んだ枠（店の営業時間の区切りで決めた昼・夜）に出さないコースを選んでいたら、席のみへ戻して選び直してもらう。
    setCoursePeriod(slot?.servicePeriod);
    const picked = courses.find((c) => c.id === courseId);
    if (picked && !restaurantCourseServesIn(picked, slot?.servicePeriod)) pickCourse(null);
    setView('course');
  }

  function pickCourse(id: string | null) {
    if (!store || busyRef.current || id === courseId) return;
    setReferrals([]);setReferralLoaded(false);
    courseRef.current = id;
    setCourseId(id);
    setError(null);
    requestId.current = null;
    // そのコースの長さで空きを読み直す。同じ時刻が空いていれば保ち、無ければ日時を選び直す道を出す。
    const list = [...strip];
    if (!list.includes(date)) list.push(date);
    void loadDays(store, list, guestCount);
  }

  /** コースの段から日時の段へ。空いていない時刻は外して選び直してもらう。 */
  function backToTime() {
    mutation.invalidate();
    busyRef.current = false;
    setBusy(false);
    setSubmittingKind(null);
    const v = days[date];
    if (v !== undefined && v !== 'loading' && v !== 'error' && !slotOpen) setStartsAt(null);
    setError(null);
    setView('pick');
  }

  async function proceed() {
    if (!store || !slot || !slotOpen || busyRef.current) return;
    // 前の確定の結果が分からないままなら、確かめられるまで新しい仮押さえを作らない。
    if (!target && unconfirmedRef.current && !(await settleUnconfirmed('done'))) return;
    const requestGeneration = mutation.begin();
    busyRef.current=true;
    setError(null);
    if (target) {
      setView('confirm');
      busyRef.current=false;
      return;
    }
    setBusy(true);
    setSubmittingKind('hold');
    requestId.current ??= newRequestId();
    const key = requestId.current;
    try {
      if (releasing.current) await releasing.current;
      if (!mutation.isCurrent(requestGeneration)) return;
      const r = await restaurantBookingApi.hold({
        storeId: store.id,
        startsAt: slot.startsAt,
        guestCount,
        requestId: key,
        courseId,
      });
      if (!mutation.isCurrent(requestGeneration)) {
        // 待つ間に段を離れた。取れた席は返し、同じ受付番号は使い直さない。
        if (requestId.current === key) requestId.current = null;
        queueRelease(r.data.id, r.data.version);
        return;
      }
      setHold(r.data);
      setHoldMinutes(
        r.data.holdExpiresAt ? Math.max(1, Math.round((Date.parse(r.data.holdExpiresAt) - Date.now()) / 60000)) : 0,
      );
      setExpired(false);
      setView('confirm');
    } catch (e) {
      if (!mutation.isCurrent(requestGeneration)) return;
      logFailure('seat-hold', e);
      setError(seatErrorMessage(e));
      // 届いたか分からない失敗 (通信・500) は、次の押下で同じ受付番号を送って二重にしない。
      // 断られた (409 など) ときだけ新しい番号にする。
      const status = (e as { status?: number }).status;
      if (status !== undefined && status < 500) requestId.current = null;
      if ((e as { body?: { error?: string } }).body?.error === 'slot_conflict') {
        setStartsAt(null);
        void fetchDay(store, date, guestCount, generation.current);
      }
      // 店がランチ／ディナーの境目を変えた直後など：コースを席のみへ戻し、空き（枠の時間帯）とコースを読み直して選び直してもらう。
      if ((e as { body?: { error?: string } }).body?.error === 'course_period_unavailable') {
        courseRef.current = null;
        setCourseId(null);
        setCoursePeriod(undefined);
        void fetchDay(store, date, guestCount, generation.current);
      }
    } finally {
      if (!mutation.isCurrent(requestGeneration)) return;
      busyRef.current=false;
      setBusy(false);
      setSubmittingKind(null);
    }
  }

  async function finish() {
    if (!store || busyRef.current) return;
    // 変更は、今の空きで時刻が空いている時だけ送る（端末の戻る・進むで開いた確認から満席の時刻を送らない）。
    if (target && !(slot && slotOpen)) return;
    const definition = store.reservationForm?.definition??defaultRestaurantReservationForm();
    const allergyOn = !target && definition.fields.find(field=>field.id==='allergy')?.enabled !== false;
    const allergyAnswer = allergyOn ? allergyPayload(allergy, store.allergyOptions, allergyAsOther) : null;
    const allergies = allergyAnswer?.ok ? allergyAnswer.allergies : undefined;
    // 必須の確かめは確定の口と同じ関数・同じ値（選んだ形）で行う。
    const allergyProblem = allergyAnswer && !allergyAnswer.ok ? allergyAnswer.problem
      : allergyOn ? restaurantReservationAnswerError({...definition,fields:definition.fields.filter(field=>field.id==='allergy')},{allergies}) : null;
    setAllergyError(allergyProblem || null);
    // 直す欄が見える所まで動かす。窓は勝手に開かない。
    if (allergyProblem) document.querySelector('[data-allergy-field]')?.scrollIntoView?.({block:'center'});
    // アレルギーの直す所は欄の下だけに出す（画面の下の知らせと二重にしない）。ほかの欄の直す所は今までどおり下に出す。
    const problem = target ? '' : restaurantReservationAnswerError({...definition,fields:definition.fields.filter(field=>field.id!=='allergy')},{customerName,customerPhone:phone,customerBirthday:birthday,note}) || noteProblem(note) || phoneProblem(phone);
    if (problem || allergyProblem) {
      setError(problem || null);
      return;
    }
    const requestGeneration = mutation.begin();
    busyRef.current=true;
    setBusy(true);
    setSubmittingKind(target ? 'reschedule' : 'confirm');
    setError(null);
    try {
      const r = target && slot
        ? await restaurantBookingApi.reschedule(target.id, {
            expectedVersion: target.version,
            startsAt: slot.startsAt,
            guestCount,
            courseId,
          })
        : await restaurantBookingApi.confirm(hold!.id, hold!.version, {
            note: note.trim() || null,
            customerPhone: normalizePhone(phone) || null,
            customerName:customerName.trim(),expectedFormVersion:store.reservationForm?.version??0,
            // アレルギーを聞く時は、未回答も空の配列で明示して送る（古い画面の省略と区別する）。
            ...(allergies ? {allergies} : {}),
            ...(birthday.trim() ? {customerBirthday:birthday.trim()} : {}),
            ...(params.get('referralId') ? {referralId:params.get('referralId')!} : {}),
          });
      if (!mutation.isCurrent(requestGeneration)) return;
      setDoneNotice(null);
      setResult({ booking: r.data, changed: !!target });
      setHold(null);
      setTarget(null);
      requestId.current = null;
      setView('done');
    } catch (e) {
      if (!mutation.isCurrent(requestGeneration)) return;
      logFailure(target ? 'seat-reschedule' : 'seat-confirm', e);
      setError(seatErrorMessage(e));
      // お店の候補が変わった・古い画面のままだった：候補を読み直す。2回目からは選んだ物を「そのほか」で送り、行き止まりにしない。
      // 書き方の直し・「なし」の矛盾：候補の変更と取り違えず、欄の下に理由を出す。
      const allergyFix = !target && allergies ? allergyInputProblem(e) : null;
      if (allergyFix) {
        setError(null);
        setAllergyError(allergyFix);
        document.querySelector('[data-allergy-field]')?.scrollIntoView?.({block:'center'});
      }
      if(!target && allergies?.length && allergyRejected(e)){
        setError('お店のアレルギーの選択肢が変わりました。内容を確かめて、もう一度「予約する」を押してください');
        if(allergyRejections.current++>0){setAllergyAsOther(true);}
        else{try{const fresh=await restaurantBookingApi.link(token);if(mutation.isCurrent(requestGeneration)){setStore(fresh.data);if(!fresh.data.allergyOptions)setAllergyAsOther(true);}}catch{if(mutation.isCurrent(requestGeneration))setAllergyAsOther(true);}}
      }
      // 送り直しより前の確定が届いていた（同時に送って版で負けた時も）：受け付けた内容（お店に届いた方）を見せる。
      // アレルギーが今送った内容と違えば、前の内容のままであることを、入っている内容を見せて伝える。
      const conflict = (e as {body?:{error?:string;savedAllergies?:RestaurantReservationAllergy[]|null;savedAllergyNote?:string|null}}).body;
      const failedStatus = (e as {status?:number}).status;
      const raced = conflict?.error==='request_conflict'||conflict?.error==='version_conflict';
      // 確定の結果が分からない（通信の失敗・お店の失敗・内容の競合）：「送信できませんでした」と言い切らず、その予約を読み直す。
      if(!target && hold && (failedStatus===undefined||failedStatus>=500||raced)){
        const notice = (saved: {allergies?: readonly RestaurantReservationAllergy[] | null; allergyNote?: string | null}) =>
          allergies && !sameRestaurantReservationAllergyAnswer(allergies, saved.allergies?.length ? saved.allergies : saved.allergyNote)
            ? `ご予約はすでに受け付けています。${allergyLabel(store) ?? 'アレルギー'}は前の内容（${restaurantReservationAllergyAnswer(saved).text ?? '未回答'}）のままです。変えたい時はお店へご連絡ください。`
            : 'ご予約はすでに受け付けています。あとから変えた内容はお店に届いていません。変える場合はお店へご連絡ください。';
        // 受付済みの予約へ送り直して内容が違った時だけ、お店が受付済みと答えている（保存済みの内容つき）。
        const accepted = conflict?.error==='request_conflict' && conflict.savedAllergies !== undefined;
        if (accepted) setError(notice({ allergies: conflict.savedAllergies, allergyNote: conflict.savedAllergyNote }));
        const check = await readHold(store.id, hold.id);
        if (!mutation.isCurrent(requestGeneration)) return;
        if (check.kind === 'confirmed') showConfirmed(check.row, raced ? notice(check.row) : null);
        else if (check.kind === 'cancelled' || check.kind === 'expired') { setExpired(true); setError(SEAT_UNCONFIRMED_TEXT[check.kind]); }
        else if (check.kind === 'unknown') {
          setUnconfirmed(store.id, hold.id);
          if (!accepted) setError(SEAT_UNCONFIRMED_TEXT.unknown);
        }
        // まだ仮押さえ：受け付けていないと確かめられたので、元の知らせのまま押し直せる。
      }
      if((e as {body?:{error?:string}}).body?.error==='reservation_form_changed'){
        try{const fresh=await restaurantBookingApi.link(token);if(mutation.isCurrent(requestGeneration))setStore(fresh.data);}catch{setError('予約フォームを読み直せませんでした。通信を確認して、もう一度お試しください');}
      }
      if ((e as { body?: { error?: string } }).body?.error === 'hold_expired') setExpired(true);
      // 確定・変更でコースの時間帯が合わなくなった：コースの段へ戻して読み直す（新規の仮押さえは段を離れると返す）。
      if ((e as { body?: { error?: string } }).body?.error === 'course_period_unavailable' && store) {
        courseRef.current = null;
        setCourseId(null);
        setCoursePeriod(undefined);
        setView('course');
        if (target) void fetchDay(store, date, guestCount, generation.current);
      }
    } finally {
      if (!mutation.isCurrent(requestGeneration)) return;
      busyRef.current=false;
      setBusy(false);
      setSubmittingKind(null);
    }
  }

  /** 確認から前の段へ。仮押さえは返してから戻る。空きは返し終わってから読み直す（fetchDay が待つ）。 */
  async function leaveConfirm(to: 'pick' | 'course') {
    // 確定の結果が分からないままなら、先にその予約を読み直す（受付済みなら受付済みの画面、読めなければ留まる）。
    // 確かめ終えた仮押さえは settleUnconfirmed が返している。
    const settled = !target && unconfirmedRef.current !== null;
    if (settled && !(await settleUnconfirmed('done'))) return;
    mutation.invalidate();
    busyRef.current = false;
    setBusy(false);
    setSubmittingKind(null);
    if (!settled) releaseHold();
    setError(null);
    if (store) void fetchDay(store, date, guestCount, generation.current);
    setView(to);
  }

  async function openMine() {
    if (!store || mineLoadingRef.current) return;
    cancelledRowsRef.current.clear();
    setMine([]);
    setMineRefreshFailed(false);
    setMyWaitlistActionError(null);
    setMyWaitlistActionNotice(null);
    setError(null);
    mineLoadingRef.current = true;
    setMineLoading(true);
    setView('mine');
    void loadWaitlists(store);
    try {
      await loadMine(store);
    } catch (e) {
      logFailure('seat-mine', e);
      setError('ご予約を読み込めませんでした。電波のよいところで、もう一度お試しください。');
    } finally {
      mineLoadingRef.current = false;
      setMineLoading(false);
    }
  }

  async function retryMine() {
    if (!store || mineLoadingRef.current) return;
    setError(null);
    setMineRefreshFailed(false);
    mineLoadingRef.current = true;
    setMineLoading(true);
    try {
      await loadMine(store);
    } catch (e) {
      logFailure('seat-mine', e);
      if (mine.length > 0) setMineRefreshFailed(true);
      else setError('ご予約を読み込めませんでした。電波のよいところで、もう一度お試しください。');
    } finally {
      mineLoadingRef.current = false;
      setMineLoading(false);
    }
  }

  function startChange(b: RestaurantCustomerBooking) {
    if (!store) return;
    const d = zonedParts(b.startsAt, store.timezone).date;
    setTarget(b);
    courseRef.current=b.courseId ?? null;
    setCourseId(courseRef.current);
    setGuestCount(b.guestCount);
    dateTouched.current = true;
    const start = stripStartFor(stripStart, d < today ? today : d, today);
    setStripStart(start);
    setDate(d);
    setStartsAt(null);
    setError(null);
    const list = stripOf(start);
    if (!list.includes(d)) list.push(d);
    void loadDays(store, list, b.guestCount);
    setView('pick');
  }

  async function doCancel() {
    if (!store || !cancelling || busyRef.current) return;
    const targetBooking = cancelling;
    busyRef.current = true;
    setBusy(true);
    setSubmittingKind('cancel');
    setError(null);
    setMineRefreshFailed(false);
    let cancelledRow: RestaurantCustomerBooking;
    try {
      const res = await restaurantBookingApi.cancel(targetBooking.id, targetBooking.version);
      cancelledRow = { ...targetBooking, ...(res?.data ?? {}), status: 'cancelled' };
    } catch (e) {
      logFailure('seat-cancel', e);
      setError(seatErrorMessage(e));
      busyRef.current = false;
      setBusy(false);
      setSubmittingKind(null);
      return;
    }
    cancelledRowsRef.current.set(targetBooking.id, cancelledRow);
    setCancelling(null);
    setMine((prev) => prev.map((row) => (row.id === targetBooking.id ? cancelledRow : row)));
    busyRef.current = false;
    setBusy(false);
    setSubmittingKind(null);

    const gen = ++mineReloadGenRef.current;
    void restaurantBookingApi.mine(store.id).then(
      (r) => {
        if (gen !== mineReloadGenRef.current) return;
        applyMineRows(r.data);
      },
      (e) => {
        if (gen !== mineReloadGenRef.current) return;
        logFailure('seat-mine', e);
        setMineRefreshFailed(true);
      },
    );
  }

  async function doRemoveWaitlist() {
    if (!store || !removingWaitlist || waitlistRemoveBusyRef.current || busyRef.current) return;
    const targetItem = removingWaitlist;
    waitlistRemoveBusyRef.current = true;
    busyRef.current = true;
    setBusy(true);
    setRemovingWaitlist(null);
    setRemovingWaitlistId(targetItem.id);
    setSubmittingKind('unwaitlist');
    setMyWaitlistActionError(null);
    setMyWaitlistActionNotice(null);
    ++waitlistReloadGenRef.current;
    setMyWaitlists((prev) => prev.filter((w) => w.id !== targetItem.id));

    try {
      await api.cancelSeatWaitlist(targetItem.id);
      waitlistRemoveBusyRef.current = false;
      busyRef.current = false;
      setBusy(false);
      setRemovingWaitlistId(null);
      setSubmittingKind(null);
      void loadWaitlists(store, { silent: true });
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 404) {
        const latest = await api.seatWaitlists(targetItem.id).catch(() => null);
        const own = latest?.waitlist?.find((w) => w.id === targetItem.id);
        if (own?.status === 'converted') {
          setMyWaitlistActionNotice('この待ちは予約が確定しています。上の予約一覧をご確認ください。');
          void loadMine(store).catch((err) => logFailure('seat-mine', err));
        } else if (own && (own.status === 'cancelled' || own.status === 'finished')) {
          setMyWaitlistActionNotice('この登録はすでに終了しています。');
        } else {
          logFailure('seat-waitlist-cancel', e);
          setMyWaitlists((prev) => (prev.some((w) => w.id === targetItem.id) ? prev : [...prev, targetItem]));
          setMyWaitlistActionError('登録を外せませんでした。通信を確認して、もう一度お試しください。');
        }
      } else {
        logFailure('seat-waitlist-cancel', e);
        setMyWaitlists((prev) => (prev.some((w) => w.id === targetItem.id) ? prev : [...prev, targetItem]));
        setMyWaitlistActionError('登録を外せませんでした。通信を確認して、もう一度お試しください。');
      }
      waitlistRemoveBusyRef.current = false;
      busyRef.current = false;
      setBusy(false);
      setRemovingWaitlistId(null);
      setSubmittingKind(null);
    }
  }

  async function newBooking() {
    // 前の確定の結果が分からないまま：予約の一覧で見た後なので、受付済みなら続けて別の時刻を取れる。読めなければ止める。
    if (unconfirmedRef.current && !(await settleUnconfirmed('continue'))) return;
    cancelledRowsRef.current.clear();
    setMineRefreshFailed(false);
    courseRef.current=null;
    setCourseId(null);
    setNote('');
    setPhone('');
    setBirthday('');
    setAllergy(EMPTY_ALLERGY_DRAFT);
    setAllergyAsOther(false);
    setAllergyError(null);
    allergyRejections.current=0;
    setDoneNotice(null);
    setTarget(null);
    setResult(null);
    setStartsAt(null);
    setError(null);
    if(store && Object.keys(days).length===0)void loadDays(store,stripOf(stripStart),guestCount);
    setView('pick');
  }

  if (loadState === 'loading') return (
    <LiffLookScope className="restaurant-fusion min-h-screen bg-canvas">
      <LiffHeader title={store?.reservationForm?.definition.title??'ご予約'} storeName={accountName} />
      <div className="mx-auto w-full max-w-md px-4 pt-3"><LoadingView /></div>
    </LiffLookScope>
  );
  if (loadState === 'missing')
    return (
      <LiffLookScope className="restaurant-fusion min-h-screen bg-canvas">
        <LiffHeader title={store?.reservationForm?.definition.title??'ご予約'} storeName={accountName} />
        <div className="mx-auto w-full max-w-md px-4 pt-3">
          <StatusView
            icon="calendar-x"
            title="予約のページが見つかりません"
            body="お店から届いたリンクを、もう一度開いてください。"
          />
        </div>
      </LiffLookScope>
    );
  if (loadState === 'error' || !store)
    return (
      <LiffLookScope className="restaurant-fusion min-h-screen bg-canvas">
        <LiffHeader title={store?.reservationForm?.definition.title??'ご予約'} storeName={accountName} />
        <div className="mx-auto w-full max-w-md px-4 pt-3">
          <LoadErrorView note="ご予約はなくなっていません。" onRetry={() => void load()} />
        </div>
      </LiffLookScope>
    );

  if (showMenu && (view === 'pick' || view === 'course')) {
    return <Suspense fallback={<LoadingView />}><RestaurantMenu storeId={store.id} onBack={() => setShowMenu(false)} /></Suspense>;
  }

  const minutes = cancelMinutes ?? 0;
  const steps = hasCourses ? STEPS_WITH_COURSE : STEPS_SEAT_ONLY;
  const stepped = view === 'pick' || view === 'course' || view === 'confirm';
  /* 確認を出せるのは、仮押さえがある時（新規）か、今の空きで時刻が空いている時（変更）だけ。 */
  const confirmReady = !!slot && (target ? slotOpen : !!hold);
  const stepIndex = view === 'pick' ? 0 : view === 'course' ? 1 : steps.length - 1;
  /* 上の × は、コース・確認の段では前の段へ戻る（サロンと同じ）。最初の段では LIFF を閉じる。 */
  const back = view === 'course'
    ? { label: '日時の段に戻る', run: backToTime }
    : view === 'confirm'
      ? hasCourses ? { label: 'コースの段に戻る', run: () => void leaveConfirm('course') } : { label: '日時の段に戻る', run: () => void leaveConfirm('pick') }
      : null;
  const dayState = days[date];
  const courseTime = dayState === undefined || dayState === 'loading' ? 'checking'
    : dayState === 'error' ? 'failed'
      : slotOpen ? 'open' : 'lost';
  const lostTime = startsAt ? (() => {
    const p = zonedParts(startsAt, store.timezone);
    return `このコースでは${md(p.date)}（${weekday(p.date)}）${p.hm}が空いていません。ほかのコースか日時を選んでください`;
  })() : '時刻を選び直してください';
  const courseStatus = courseTime === 'checking' ? '空きを確かめています…'
    : courseTime === 'failed' ? '空きを読み込めませんでした'
      : courseTime === 'lost' && !error ? lostTime : null;
  /* 確定の結果が分からない間は、日時・コースの段にその知らせを出し続ける（時刻を選び直しても消さない）。 */
  const pendingNotice = !target && unconfirmedId ? SEAT_UNCONFIRMED_TEXT.blocked : null;
  /* 確定の結果が分からない間の、予約の一覧へ進む道（そこで受付済みか確かめられる）。 */
  const unconfirmedCheckLink = (
    <Button variant="text" type="button" busy={mineLoading} disabled={busy || mineLoading} onClick={() => void openMine()}>
      {mineLoading ? '読み込んでいます…' : '予約の一覧で確かめる'}
    </Button>
  );
  const menuEntry = (
    <div className="flex justify-end">
      <Button ref={menuButton} variant="text-action"
        disabled={busy} onClick={() => {
          menuOrigin.current = window.scrollY;
          setShowMenu(true);
        }}>
        <Icon name="utensils" className="h-4 w-4" />メニューを見る
      </Button>
    </div>
  );
  return (
    <LiffLookScope className={`${stepped?'restaurant-fusion ':''}min-h-screen bg-canvas`}>
      <LiffHeader title={store.reservationForm?.definition.title??'ご予約'} storeName={accountName} onBack={back?.run} backLabel={back?.label} />
      {stepped && <Stepper steps={steps} current={stepIndex} />}
      <div className={`mx-auto w-full max-w-md ${view==='done'?'px-6 pt-0':'px-4 pt-3'}`}>
        <div key={view} className={`liff-step ${stepped?'space-y-3 pb-28':''}`}>
          {view === 'pick' && (
            <>
            <SeatPick
              guestLabel={store.reservationForm?.definition.fields.find(field=>field.id==='guestCount')?.label}
              dateLabel={store.reservationForm?.definition.fields.find(field=>field.id==='dateTime')?.label}
              timeZone={store.timezone}
              today={today}
              strip={strip}
              band={bandOf(today, lastDate, date)}
              lastDate={lastDate}
              reveal={reveal}
              onVisibleStart={moveStrip}
              onNeedDays={(list) => void loadMissing(store, list, guestCount)}
              days={days}
              reasons={reasons}
              guestCount={guestCount}
              date={date}
              startsAt={startsAt}
              error={error ?? pendingNotice}
              onGuest={pickGuests}
              onDate={pickDate}
              onTime={pickTime}
              onRetry={() => void fetchDay(store, date, guestCount, generation.current)}
              onOpenWaitlist={eligibleWaitlistSlots.length > 0 ? () => setWaitlistOpen(true) : undefined}
            />
            {waitlistEnabled && waitlistOpen && eligibleWaitlistSlots.length > 0 && (
              <DeferredSheet label="空いたら知らせる" load={loadSeatWaitlistSheet} onClose={() => setWaitlistOpen(false)}>
                {(SeatWaitlistSheet) => <SeatWaitlistSheet
                storeId={store.id}
                storeName={store.name}
                timeZone={store.timezone}
                date={date}
                slots={eligibleWaitlistSlots}
                allDaySlots={currentSlots ?? undefined}
                guestCount={guestCount}
                onClose={() => {
                  setWaitlistOpen(false);
                  waitlistLoadedStoreRef.current = null;
                }}
              />}
              </DeferredSheet>
            )}
            {canRefer && (!referralLoaded || referralError || referralRetrying || referrals.length > 0) && <section className="space-y-3" aria-label="系列店の案内">
              {referrals.length>0 && <h2 className="text-[13px] leading-5 font-bold text-ink">近くの系列店なら空いています</h2>}
              {!referralLoaded && !referralError && !submittingKind && (
                <InlineStatus>近くの系列店の空きを調べています…</InlineStatus>
              )}
              {(referralError || referralRetrying) && <>
                {referralError && !referralRetrying && <FieldError tone="inherit">空きを読み込めませんでした。</FieldError>}
                <Button variant="restaurant-control" busy={referralRetrying} disabled={busy || referralRetrying || referringStoreId !== null} onClick={async()=>{
                  if(referralRetryBusyRef.current)return;
                  referralRetryBusyRef.current=true;setReferralRetrying(true);
                  try{
                    const next=await restaurantBookingApi.referrals(store.id,date,guestCount,fullStartsAt,courseId);
                    setReferrals(next.data);setReferralError(false);setReferralLoaded(true);
                  }catch{setReferralError(true);}
                  finally{referralRetryBusyRef.current=false;setReferralRetrying(false);}
                }}>{referralRetrying ? '読み込んでいます…' : 'もう一度読み込む'}</Button>
              </>}
              {referrals.map(r=>{
                const isReferring = referringStoreId === r.storeId;
                return <Card key={r.storeId} className="space-y-4 p-6">
                  <div className="space-y-0.5"><h3 className="truncate text-[15px] leading-[23px] font-bold text-ink" title={r.storeName}>{r.storeName}</h3><p className="text-xs leading-[18px] text-liff-sub">{r.distanceKm.toFixed(1)}km</p></div>
                  <div className="space-y-2.5">
                    <Badge tone="confirmed" size="md">{`${zonedParts(r.startsAt,store.timezone).hm} 空きあり`}</Badge>
                    <div><Button variant="restaurant-control" busy={isReferring} disabled={busy || referringStoreId !== null} onClick={async()=>{
                      if(busyRef.current)return;busyRef.current=true;setBusy(true);setReferringStoreId(r.storeId);setReferralError(false);
                      try {const next=await restaurantBookingApi.referral({storeId:store.id,targetStoreId:r.storeId,date,startsAt:r.startsAt,guestCount,courseId});window.location.assign(next.data.bookingUrl);}
                      catch{setReferralError(true);}finally{busyRef.current=false;setBusy(false);setReferringStoreId(null);}
                    }}>{!isReferring && <Icon name="arrow-right" className="h-4 w-4 shrink-0" />}{isReferring ? '移動しています…' : 'この店で予約する'}</Button></div>
                  </div>
                </Card>;
              })}
            </section>}
            {/* 公開コースが無い店はコースの段が無いので、メニューの入口はこの段に置く。 */}
            {!hasCourses && menuEntry}
            </>
          )}
          {view === 'course' && (
            <SeatCourse courses={courses.filter((c) => restaurantCourseServesIn(c, slot ? slot.servicePeriod : coursePeriod))} value={courseId} seatOnlyMinutes={seatOnlyMinutes} disabled={busy} error={error ?? pendingNotice} onChange={pickCourse}>
              {menuEntry}
            </SeatCourse>
          )}
          {view === 'confirm' && confirmReady && slot && (
            <SeatConfirm
                timeZone={store.timezone}
                storeName={store.name}
                courseName={courses.find(c=>c.id===courseId)?.name ?? hold?.courseName ?? null}
                coursePrice={courses.find(c=>c.id===courseId)?.price ?? null}
                customerName={target?.customerName??customerName}
                definition={store.reservationForm?.definition}
                onName={setCustomerName}
                birthday={birthday}
                onBirthday={setBirthday}
                allergy={allergy}
                allergyOptions={store.allergyOptions ?? DEFAULT_ALLERGY_OPTIONS}
                savedAllergy={target ?? undefined}
                onAllergy={next=>{setAllergy(next);setAllergyError(null);}}
                allergyError={allergyError}
                busy={busy}
                // 確認は仮押さえした中身で出す（確定はこの仮押さえを送る）。
                startsAt={!target && hold ? hold.startsAt : slot.startsAt}
                endsAt={!target && hold ? hold.endsAt : slot.endsAt}
                guestCount={!target && hold ? hold.guestCount : guestCount}
                cancelDeadlineMinutesBefore={minutes}
                seat={seatText(target ? target.seatType : hold?.seatType, slot.seatTypes)}
                late={lateRule(late)}
                note={target ? (target.note ?? '') : note}
                phone={target ? (target.customerPhone ?? '') : phone}
                onNote={setNote}
                onPhone={setPhone}
                holdExpiresAt={target ? null : (hold?.holdExpiresAt ?? null)}
                holdMinutes={holdMinutes}
                reschedule={!!target}
                error={error}
                onBack={() => void leaveConfirm('pick')}
                onExpired={() => {
                  setExpired(true);
                  // 結果が分からないまま時間が切れた：その予約を読み直す（受付済みなら受付済みの画面へ）。
                  if (unconfirmedRef.current) void recheck();
                }}
              />
          )}
          {view === 'done' && result && (
            <SeatDone
              booking={result.booking} storeName={store.name}
              coursePrice={courses.find(c=>c.id===result.booking.courseId)?.price ?? null}
              timeZone={store.timezone}
              cancelDeadlineMinutesBefore={minutes}
              changed={result.changed}
              completionMessage={store.reservationForm?.definition.completionMessage}
              allergyLabel={allergyLabel(store)}
              notice={doneNotice}
            />
          )}
          {view === 'mine' && (
            <SeatMine
              rows={mine}
              allergyLabel={allergyLabel(store)}
              timeZone={store.timezone}
              cancelDeadlineMinutesBefore={minutes}
              loading={mineLoading}
              refreshFailed={mineRefreshFailed}
              error={error}
              onRetry={() => void retryMine()}
              onChange={startChange}
              onCancel={(b) => {
                setError(null);
                setCancelling(b);
              }}
              storeId={store.id}
              storeName={store.name}
              waitlists={myWaitlists}
              waitlistLoading={myWaitlistLoading}
              waitlistError={myWaitlistError}
              waitlistActionError={myWaitlistActionError}
              waitlistActionNotice={myWaitlistActionNotice}
              removingWaitlistId={removingWaitlistId}
              now={myWaitlistNow}
              onRetryWaitlist={() => void loadWaitlists(store)}
              onRemoveWaitlist={(w) => {
                setMyWaitlistActionError(null);
                setMyWaitlistActionNotice(null);
                setRemovingWaitlist(w);
              }}
              onOpenWaitlistOffer={(id, decline) => {
                setMyWaitlistActionError(null);
                setMyWaitlistActionNotice(null);
                setWaitlistOffer({ id, decline });
              }}
            />
          )}
        </div>
      </div>

      {view === 'pick' && (
        <BottomBar>
          {!slot && !busy && Array.isArray(currentSlots) && (hasOpenSlot(currentSlots)||reasons[date]==='party_too_large'||reasons[date]==='cutoff') ? (
            <p role="status" className="text-center text-xs leading-[18px] text-liff-sub">
              {reasons[date]==='party_too_large'?'この人数はお店へお電話でご相談ください':reasons[date]==='cutoff'?'この日の受付は終了しました。ほかの日を選んでください':'時刻を選んでください'}
            </p>
          ) : null}
          <Button variant="primary" busy={submittingKind === 'hold'} aria-label="この時刻で進む" disabled={!slotOpen || busy} onClick={goNext}>
            次へ
          </Button>
          {target && (
            <Button variant="text"
              type="button"
              busy={mineLoading}
              disabled={busy || mineLoading}
              onClick={() => void openMine()}
            >
              {mineLoading ? '読み込んでいます…' : 'キャンセル'}
            </Button>
          )}
          {!target && unconfirmedId && unconfirmedCheckLink}
        </BottomBar>
      )}
      {view === 'course' && (
        <BottomBar>
          {courseStatus && !submittingKind ? (
            <InlineStatus align="center" loading={courseTime==='checking'}>{courseStatus}</InlineStatus>
          ) : null}
          {courseTime === 'lost' ? (
            <Button variant="primary" onClick={backToTime}>日時を選び直す</Button>
          ) : courseTime === 'failed' ? (
            <Button variant="primary" onClick={() => void fetchDay(store, date, guestCount, generation.current)}>もう一度読み込む</Button>
          ) : (
            <Button variant="primary" busy={submittingKind === 'hold'} aria-label="このコースで進む" disabled={courseTime !== 'open' || busy} onClick={() => void proceed()}>
              次へ
            </Button>
          )}
          {target && (
            <Button variant="text"
              type="button"
              busy={mineLoading}
              disabled={busy || mineLoading}
              onClick={() => void openMine()}
            >
              {mineLoading ? '読み込んでいます…' : 'キャンセル'}
            </Button>
          )}
        </BottomBar>
      )}
      {view === 'confirm' && confirmReady && (
        <BottomBar>
          {/* 確定の結果が分からない間は送り直さず、その予約を確かめる。予約の一覧でも確かめられる。 */}
          {!target && unconfirmedId ? (
            <Button variant="primary" busy={submittingKind === 'check'} disabled={busy} onClick={() => void recheck()}>
              もう一度確かめる
            </Button>
          ) : (
            <Button
              variant="primary"
              busy={submittingKind === 'confirm' || submittingKind === 'reschedule'}
              aria-label={target ? 'この内容に変える' : '予約を確定する'}
              disabled={busy || expired}
              onClick={() => void finish()}
            >
              {target ? 'この内容に変える' : '予約する'}
            </Button>
          )}
          {!target && unconfirmedId && unconfirmedCheckLink}
        </BottomBar>
      )}
      {view === 'done' && (
        <BottomBar appearance="form">
          <Button variant="primary" onClick={() => liff.closeWindow()}>
            LINEに戻る
          </Button>
          <Button variant="secondary" busy={mineLoading} disabled={mineLoading} onClick={() => void openMine()}>
            {mineLoading ? '読み込んでいます…' : '予約を変える・取り消す'}
          </Button>
        </BottomBar>
      )}
      {view === 'mine' && (
        <BottomBar>
          <Button variant="primary" onClick={() => liff.closeWindow()}>
            LINEに戻る
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => void newBooking()}>
            新しく予約する
          </Button>
        </BottomBar>
      )}

      <ConfirmDialog
        open={!!cancelling}
        title="ご予約を取り消しますか"
        description={
          cancelling
            ? (() => {
                const p = zonedParts(cancelling.startsAt, store.timezone);
                return `${longDate(p.date)}${p.hm}〜・${cancelling.guestCount}名のご予約を取り消します。元に戻せません。`;
              })()
            : ''
        }
        confirmLabel="取り消す"
        busyLabel="取り消す"
        cancelLabel="閉じる"
        destructive
        busy={submittingKind === 'cancel'}
        error={cancelling ? (error ?? undefined) : undefined}
        onConfirm={() => void doCancel()}
        onCancel={() => {
          setCancelling(null);
          setError(null);
        }}
      />
      <ConfirmDialog
        open={!!removingWaitlist}
        title="お知らせの登録を外しますか"
        description={
          removingWaitlist
            ? (() => {
                const p = zonedParts(removingWaitlist.starts_at, store.timezone);
                const labelStore = removingWaitlist.store_name || store.name;
                return `${longDate(p.date)}${p.hm}〜・${removingWaitlist.guest_count}名（${labelStore}）の席が空いても、お知らせは届かなくなります。`;
              })()
            : ''
        }
        confirmLabel="登録を外す"
        busyLabel="登録を外す"
        cancelLabel="閉じる"
        destructive
        busy={submittingKind === 'unwaitlist'}
        onConfirm={() => void doRemoveWaitlist()}
        onCancel={() => setRemovingWaitlist(null)}
      />
      {waitlistOffer ? (
        <DeferredSheet label="空いたら知らせる" load={loadWaitlistOffer} onClose={() => setWaitlistOffer(null)}>
          {(WaitlistOfferContent) => <WaitlistOfferContent
          id={waitlistOffer.id}
          seat
          decline={waitlistOffer.decline}
          onClose={() => {
            setWaitlistOffer(null);
            void loadMine(store).catch((err) => logFailure('seat-mine', err));
            void loadWaitlists(store, { silent: true });
          }}
        />}
        </DeferredSheet>
      ) : null}
      <SubmittingOverlay open={submittingKind !== null} title={submittingKind ? SUBMITTING_TITLES[submittingKind] : ''} />
    </LiffLookScope>
  );
}
