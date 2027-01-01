import { initialRestaurantFollowupParts, type BroadcastBubble, type RestaurantFollowupTrigger } from '@line-crm/shared'

/** 来店フォローの初期のカード。文面は shared の正本から作る。 */
export function initialFollowupBubbles(trigger: RestaurantFollowupTrigger, reviewUrl?: string | null): BroadcastBubble[] {
  return initialRestaurantFollowupParts(trigger, { reviewUrl })
    .map((part, index) => ({ id: `initial-${trigger}-${index}`, type: 'flex', content: { flexJson: part.messageContent } }))
}
