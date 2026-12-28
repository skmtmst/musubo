'use client'

import dynamic from 'next/dynamic'

// 欄を入れる部品は、このリンクから開いた時だけ読む。
export default dynamic(() => import('@/v8/ai-input/open'), { ssr: false })
