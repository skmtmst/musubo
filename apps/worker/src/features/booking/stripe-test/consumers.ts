import { GapError } from '../../../services/gap-common.js';
import type { Kind, Operation, ProviderResult, RequestSnapshot, Target } from './types.js';

/** Business consumers supply transactional SQL; C4 owns transport, fencing, receipts and retries. */
export interface StripeTestConsumer {
 load(db:D1Database,account:string,kind:Kind,id:string,input:Record<string,unknown>):Promise<Target>;
 start(db:D1Database,operation:Operation,snapshot:RequestSnapshot):D1PreparedStatement[];
 result(db:D1Database,operation:Operation,snapshot:RequestSnapshot,result:ProviderResult):Promise<D1PreparedStatement[]>;
 authorizeStatements(db:D1Database,operation:Operation,snapshot:RequestSnapshot):D1PreparedStatement[];
 authorize(db:D1Database,operation:Operation,snapshot:RequestSnapshot):Promise<boolean>;
 retire(db:D1Database,operation:Operation,snapshot:RequestSnapshot,input:Record<string,unknown>,actorId:string):D1PreparedStatement[];
}
let restaurant:StripeTestConsumer|undefined;
export function registerRestaurantPaymentConsumer(consumer:StripeTestConsumer):void { restaurant=consumer; }
export function restaurantPaymentConsumer():StripeTestConsumer {
 if(!restaurant)throw new GapError('restaurant_payment_consumer_unavailable',503);
 return restaurant;
}
