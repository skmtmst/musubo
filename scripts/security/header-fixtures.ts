export const SAMPLE_ADMIN_HEADERS = [
  '# Enforced on every static response. Web bootstrap scripts are externalized by postbuild.',
  '/*',
  '  X-Robots-Tag: noindex, nofollow',
  '  X-Content-Type-Options: nosniff',
  '  Referrer-Policy: no-referrer',
  '  X-Frame-Options: DENY',
  '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
  "  Content-Security-Policy: default-src 'self'; script-src 'self' https://static.line-scdn.net https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' https: data: blob:; media-src 'self' https: blob:; connect-src 'self' https:; worker-src 'self' blob:; frame-src 'self' blob: https://challenges.cloudflare.com https://access.line.me; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; script-src-attr 'none'; form-action 'self'",
].join('\n');

export const SAMPLE_PREVIEW_HEADERS = "/customer-booking-preview/*\n  Access-Control-Allow-Origin: *\n  ! X-Frame-Options\n  X-Frame-Options: SAMEORIGIN\n  ! Content-Security-Policy\n  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-src 'none'; frame-ancestors 'self'; script-src-attr 'none'; form-action 'none'\n";
