import BookingPayment from './booking-payment.js';
import WaitlistOfferContent from './waitlist-offer-content.js';

/** 前払いまで続けられる空きの案内。飲食店の席だけの画面は WaitlistOfferContent を直接使う。 */
export default function WaitlistOfferSheet(props: { id: string; seat?: boolean; decline?: boolean; onClose: () => void }) {
  return <WaitlistOfferContent {...props} Payment={BookingPayment} />;
}
