import type {VisitStampIssuedCard} from '@line-crm/shared';
import type {StampHolderIdentity,StampMember} from './visit-stamp-members.js';
import type {CardRow} from './visit-stamp-definition-read.js';
export interface StampIssue {
 id:string;member_id:string;card_id:string;ordinal:number;slot_count:number;progress:number;
 status:VisitStampIssuedCard['status'];issued_at:string;first_awarded_at:string|null;last_awarded_at:string|null;full_at:string|null;goal_finalized_at:string|null;closed_at:string|null;expires_at:string|null;predecessor_id:string|null;revision:number;
}
export type StampHolder=StampHolderIdentity;
export interface StampIssueContext {holder:StampHolder;member:StampMember;card:CardRow;issue:StampIssue|null;programMember:{id:string;program_revision:number}}
