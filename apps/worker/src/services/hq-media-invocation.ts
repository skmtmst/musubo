/** D1公式のinvocation枠を、batchのstatement数と分けて数える。 */
export function purgeInvocationBudget(native:D1Database,plan:'free'|'paid'='free'){
  const maximum=plan==='paid'?400:20;
  let used=0,statements=0,r2Used=0;
  const r2Maximum=plan==='paid'?100:10;
  const nativeStatements=new WeakMap<object,D1PreparedStatement>();
  const charge=(count:number)=>{
    if(used>=maximum)throw new Error('HQ_MEDIA_INVOCATION_BUDGET');
    used++;statements+=count;
  };
  const wrap=(statement:D1PreparedStatement):D1PreparedStatement=>{
    const proxy=new Proxy(statement,{get(target,property){
      if(property==='bind')return (...args:unknown[])=>wrap(target.bind(...args));
      if(['first','all','run','raw'].includes(String(property)))return async(...args:unknown[])=>{
        charge(1);return Reflect.apply(Reflect.get(target,property),target,args);
      };
      return Reflect.get(target,property);
    }});
    nativeStatements.set(proxy,statement);return proxy;
  };
  const db=new Proxy(native,{get(target,property){
    if(property==='prepare')return (sql:string)=>wrap(target.prepare(sql));
    if(property==='batch')return async(values:D1PreparedStatement[])=>{
      charge(values.length);return target.batch(values.map(value=>nativeStatements.get(value)??value));
    };
    if(property==='exec')return async(sql:string)=>{charge(1);return target.exec(sql);};
    return Reflect.get(target,property);
  }});
  const bucket=(nativeBucket:R2Bucket)=>new Proxy(nativeBucket,{get(target,property){
    if(['get','put','head','delete','list'].includes(String(property)))return async(...args:unknown[])=>{
      if(r2Used>=r2Maximum)throw new Error('HQ_MEDIA_INVOCATION_R2_BUDGET');
      r2Used++;return Reflect.apply(Reflect.get(target,property),target,args);
    };
    return Reflect.get(target,property);
  }});
  return {db,bucket,maximum,r2Maximum,get used(){return used;},get statements(){return statements;},get remaining(){return maximum-used;},get r2Used(){return r2Used;},get r2Remaining(){return r2Maximum-r2Used;}};
}
export type HqMediaInvocation=ReturnType<typeof purgeInvocationBudget>;
