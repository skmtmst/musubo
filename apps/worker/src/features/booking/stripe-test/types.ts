export type Kind='customer'|'setup'|'checkout'|'charge'|'refund';
export interface Operation {
 id:string;line_account_id:string;tenant_id:string;friend_id:string;connected_account:string;connection_identity:string;
 kind:Kind;target_id:string;economic_key:string;request_key:string;request_json:string;amount:number;currency:'jpy';
 active_slot:number;retired_at:string|null;review_required:number;status:string;provider_object_id:string|null;provider_payment_id:string|null;checkout_url:string|null;created_at:string;
}
export interface RequestSnapshot {
 expectedVersion?:number;reason?:string;confirmed?:boolean;confirmedIrreversible?:boolean;policyAccepted?:boolean;
 paidTotal?:number;chargeTotal?:number;expiresAt?:number;returnOrigin?:string;policySnapshot?:string;customer?:string;paymentMethod?:string;paymentIntent?:string;paymentId?:string;bookingId?:string;
 actorId:string;actorLabel:string;targetType:'booking'|'charge'|'payment'|'customer'|'restaurant_payment';
}
export interface ProviderResult {id:string;status:string;customer:string|null;paymentMethod:string|null;paymentIntent:string|null;url:string|null;setupIntent?:string;}
export const operationRef=(o:Operation)=>({scopeId:'line:'+o.line_account_id,processKind:'booking_stripe_test',subjectId:o.id,stepKey:'execute'});
export function operationDto(o:Operation){return {id:o.id,kind:o.kind,status:o.status,amount:o.amount,currency:'JPY',providerObjectId:o.provider_object_id,
 checkoutUrl:o.checkout_url,testMode:true,simulation:false,reviewRequired:Boolean(o.review_required),notification:{dryRun:true,sent:false},createdAt:o.created_at};}

export interface Target {friend:string;amount:number;economicKey:string;snapshot:Partial<RequestSnapshot>;}
