export type HeaderOperation = { name: string; remove: true; value?: never } | { name: string; value: string; remove?: never };
export const PREVIEW_HEADERS_PATH: string;
export const PREVIEW_HEADERS_URL: string;
export function parseSecurityHeaders(document: string): Map<string, HeaderOperation[]>;
export function securityHeaders(document: string, pathname?: string): Record<string, string>;
export function assertPreviewPolicy(headers: Record<string, string | undefined>): void;
export function assertEnforcedPolicy(headers: Record<string, string | undefined>, target: string): void;
