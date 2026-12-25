import { useCallback } from 'react'
import { drawStaticFace } from './character'
import styles from './musubot.module.css'

/** たたんだ窓や、引っこんだ時の印。 */
export function SmallFace() {
  const draw = useCallback((svg: SVGSVGElement | null) => { if (svg) drawStaticFace(svg) }, [])
  return <svg ref={draw} viewBox="0 0 64 64" aria-hidden="true" className={styles.smallFace} />
}
