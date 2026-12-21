/** 外部へ配る目的で読み、必要な公開記録を済ませたR2ストリームだけ。 */
const delivered=new WeakSet<object>();
export function registeredDeliveryStream<T extends object>(stream:T):T{if(stream&&typeof stream==='object')delivered.add(stream);return stream;}
export function isRegisteredDeliveryStream(stream:object):boolean{return delivered.has(stream);}
