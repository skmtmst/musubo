/** Count binding executions, not prepare/bind or individual statements inside batch. */
export function countRestaurantAdminD1Calls(source:D1Database, delayMs=0, onExecute?:(sql:string,method:string)=>void) {
  let count=0;
  let tail:Promise<unknown>=Promise.resolve();
  const execute=(sql:string,method:string,work:()=>unknown)=>{
    count++;onExecute?.(sql,method);
    if(!delayMs)return work();
    // 同じDBを表と裏で共有する場合も、先に来た通信の完了を待つ対照。
    const result=tail.then(async()=>{await new Promise(resolve=>setTimeout(resolve,delayMs));return work()});
    tail=result.catch(()=>undefined);return result;
  };
  const originals=new WeakMap<D1PreparedStatement,D1PreparedStatement>();
  const statement=(sourceStatement:D1PreparedStatement,sql:string):D1PreparedStatement=>{
    const proxy=new Proxy(sourceStatement,{get(target,key){
      const value=Reflect.get(target,key,target);
      if(key==='bind')return(...args:unknown[])=>statement(value.apply(target,args),sql);
      if(['first','all','run','raw'].includes(String(key)))return(...args:unknown[])=>execute(sql,String(key),()=>value.apply(target,args));
      return typeof value==='function'?value.bind(target):value;
    }});
    originals.set(proxy,sourceStatement);return proxy;
  };
  const db=new Proxy(source,{get(target,key){
    if(key==='prepare')return(sql:string)=>statement(target.prepare(sql),sql);
    if(key==='batch')return(items:D1PreparedStatement[])=>execute('<batch>','batch',()=>target.batch(items.map(s=>originals.get(s)??s)));
    const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
  }});
  return {db,get count(){return count},reset(){count=0}};
}
