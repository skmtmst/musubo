import { Component, type ReactNode } from 'react'
import { createClientLogger } from '@line-crm/shared'

const clientLogger = createClientLogger('admin')

/** むすぼんの中の失敗を、ここで止める。むすぼんだけが消え、開いている画面と書きかけは残る。 */
export class QuietBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch() {
    clientLogger.error('musubot_failed')
  }

  render() {
    return this.state.failed ? null : this.props.children
  }
}
