import { useCallback, useEffect, useState } from 'react'
import { loadAgencyHome, type AgencyHome } from './api'

export function useAgencyHome() {
  const [home, setHome] = useState<AgencyHome | null>(null)
  const [failed, setFailed] = useState(false)
  const load = useCallback(async () => {
    setFailed(false)
    try { setHome(await loadAgencyHome()) } catch { setFailed(true) }
  }, [])
  useEffect(() => { void load() }, [load])
  return { home, failed, load }
}
