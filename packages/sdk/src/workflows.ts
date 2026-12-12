import type { FriendsResource } from './resources/friends.js'
import type { ScenariosResource } from './resources/scenarios.js'
import type { BroadcastsResource } from './resources/broadcasts.js'
import type { StepDefinition, ScenarioTriggerType, ScenarioWithSteps, Broadcast, BroadcastSendOptions, MessageType, SegmentCondition } from './types.js'
import { parseDelay } from './delay.js'

export class Workflows {
  constructor(
    private readonly friends: FriendsResource,
    private readonly scenarios: ScenariosResource,
    private readonly broadcasts: BroadcastsResource,
  ) {}

  /** Creates an inactive scenario. After reviewing the steps, activate with scenarios.update(id, { isActive: true }) using publish permission. */
  async createStepScenario(
    name: string,
    triggerType: ScenarioTriggerType,
    steps: StepDefinition[],
  ): Promise<ScenarioWithSteps> {
    const scenario = await this.scenarios.create({ name, triggerType })

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]
      await this.scenarios.addStep(scenario.id, {
        stepOrder: i + 1,
        delayMinutes: parseDelay(step.delay),
        messageType: step.type,
        messageContent: step.content,
      })
    }

    return this.scenarios.get(scenario.id)
  }

  async broadcastText(text: string, options?: BroadcastSendOptions): Promise<Broadcast> {
    const broadcast = await this.broadcasts.create({
      title: text.slice(0, 50),
      messageType: 'text',
      messageContent: text,
      targetType: 'all',
    })
    return options ? this.broadcasts.send(broadcast.id, options) : this.broadcasts.send(broadcast.id)
  }

  async broadcastToTag(
    tagId: string,
    messageType: MessageType,
    content: string,
    options?: BroadcastSendOptions,
  ): Promise<Broadcast> {
    const broadcast = await this.broadcasts.create({
      title: content.slice(0, 50),
      messageType,
      messageContent: content,
      targetType: 'tag',
      targetTagId: tagId,
    })
    return options ? this.broadcasts.send(broadcast.id, options) : this.broadcasts.send(broadcast.id)
  }

  async broadcastToSegment(
    messageType: MessageType,
    content: string,
    conditions: SegmentCondition,
    options?: BroadcastSendOptions,
  ): Promise<Broadcast> {
    const broadcast = await this.broadcasts.create({
      title: content.slice(0, 50),
      messageType,
      messageContent: content,
      targetType: 'all',
    })
    return options ? this.broadcasts.sendToSegment(broadcast.id, conditions, options) : this.broadcasts.sendToSegment(broadcast.id, conditions)
  }

  async sendTextToFriend(friendId: string, text: string, options?: { idempotencyKey?: string }): Promise<{ messageId: string }> {
    return this.friends.sendMessage(friendId, text, 'text', undefined, options)
  }

  async sendFlexToFriend(friendId: string, flexJson: string, options?: { idempotencyKey?: string }): Promise<{ messageId: string }> {
    return this.friends.sendMessage(friendId, flexJson, 'flex', undefined, options)
  }
}
