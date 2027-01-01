import sdk from '@line/liff';

/** 共用画面では、入口がすでに初期化した LIFF を使う。 */
export interface CustomerLiffRuntime {
  getProfile(): Promise<{ userId: string; displayName: string }>;
  getAccessToken(): string | null;
  closeWindow(): void;
  isInClient?(): boolean;
  openWindow?(params: { url: string; external?: boolean }): void;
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
  openWindow: (params: { url: string; external?: boolean }) => runtime?.openWindow ? runtime.openWindow(params) : sdk.openWindow(params),
};
