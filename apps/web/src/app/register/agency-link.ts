const KEEP = 'musubo_agency_code'
const DAYS = 30

/** 代理店の登録リンク（/register?a=数字）を読む。画面を開き直しても30日は同じ代理店につなぐ。 */
export async function readAgency(): Promise<{ code: string; name: string } | null> {
  const code = currentCode()
  if (!code) return null
  try {
    const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/auth/register/agency?code=${code}`)
    const body = await response.json() as { success?: boolean; data?: { name: string } }
    if (!response.ok || !body.success || !body.data) return null
    return { code, name: body.data.name }
  } catch { return null }
}

function currentCode(): string | null {
  const fromUrl = new URLSearchParams(window.location.search).get('a')
  try {
    if (fromUrl && /^\d{10}$/.test(fromUrl)) {
      localStorage.setItem(KEEP, JSON.stringify({ code: fromUrl, until: Date.now() + DAYS * 86_400_000 }))
      return fromUrl
    }
    const kept = JSON.parse(localStorage.getItem(KEEP) ?? 'null') as { code: string; until: number } | null
    return kept && kept.until > Date.now() ? kept.code : null
  } catch { return fromUrl && /^\d{10}$/.test(fromUrl) ? fromUrl : null }
}
