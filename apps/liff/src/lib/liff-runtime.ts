import sdk from '@line/liff';

/** 共用画面では、入口がすでに初期化した LIFF を使う。 */
export interface CustomerLiffRuntime {
  getProfile(): Promise<{ userId: string; displayName: string }>;
  getAccessToken(): string | null;
  closeWindow(): void;
  isInClient?(): boolean;
  openWindow?(params: { url: string; external?: boolean }): void;
  isApiAvailable?(name: 'scanCodeV2'): boolean;
  scanCodeV2?(): Promise<{ value: string | null }>;
}

let runtime: CustomerLiffRuntime | null = null;
export function setCustomerLiffRuntime(value: CustomerLiffRuntime | null): void {
  runtime = value;
}

export default {
  getProfile: () => (runtime ?? sdk).getProfile(),
  getAccessToken: () => (runtime ?? sdk).getAccessToken(),
  closeWindow: () => (runtime ?? sdk).closeWindow(),
  isInClient: () => runtime?.isInClient ? runtime.isInClient() : (sdk.isInClient?.() ?? false),
  /** LINE の中で QR の読み取りを開けるか。LINE 側の設定がオフの店と、LINE の外のブラウザでは出さない（外のブラウザでも SDK は「使える」と返すので、LINE の中かも見る）。 */
  canScanCode: () => {
    const target: CustomerLiffRuntime = runtime ?? sdk;
    try { return Boolean(target.isInClient?.() && target.scanCodeV2 && target.isApiAvailable?.('scanCodeV2')); } catch { return false; }
  },
  scanCode: async (): Promise<string | null> => (await (runtime ?? sdk as CustomerLiffRuntime).scanCodeV2?.())?.value ?? null,
  openWindow: (params: { url: string; external?: boolean }) => runtime?.openWindow ? runtime.openWindow(params) : sdk.openWindow(params),
};
