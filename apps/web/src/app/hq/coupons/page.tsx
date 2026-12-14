'use client'

import HqTemplatesV8 from '@/v8/hq-templates/console'
import TemplateDefinitionEditor from '../templates/template-definition-editor'

/** 統括のクーポン（Pen hq-coupon H7-1）。テンプレートのクーポンを、店と同じく左メニューで独立させた画面。 */
export default function HqCouponsPage() {
  return <HqTemplatesV8 type="template" couponOnly DefinitionEditor={TemplateDefinitionEditor} />
}
