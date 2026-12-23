/** Count binding executions, not prepare/bind or individual statements inside batch. */
export function countD1Calls(source:D1Database, latencyMs=0) {
  const methods={prepare:0,first:0,all:0,run:0,raw:0,batch:0};
  const execute=async<T>(fn:()=>Promise<T>)=>{if(latencyMs)await new Promise(resolve=>setTimeout(resolve,latencyMs));return fn()};
  let count=0;
  const queries:string[]=[];
  const sqls=new WeakMap<D1PreparedStatement,string>();
  const originals=new WeakMap<D1PreparedStatement,D1PreparedStatement>();
  const statement=(sourceStatement:D1PreparedStatement,sql:string):D1PreparedStatement=>{
    const proxy=new Proxy(sourceStatement,{get(target,key){
      const value=Reflect.get(target,key,target);
      if(key==='bind')return(...args:unknown[])=>statement(value.apply(target,args),sql);
      if(['first','all','run','raw'].includes(String(key)))return(...args:unknown[])=>{queries.push(sql);count++;methods[key as 'first'|'all'|'run'|'raw']++;return execute(()=>value.apply(target,args))};
      return typeof value==='function'?value.bind(target):value;
    }});
    originals.set(proxy,sourceStatement);sqls.set(proxy,sql);return proxy;
  };
  const db=new Proxy(source,{get(target,key){
    if(key==='prepare')return(sql:string)=>{methods.prepare++;return statement(target.prepare(sql),sql)};
    if(key==='batch')return(items:D1PreparedStatement[])=>{queries.push(items.map(s=>sqls.get(s)??'?').join(' | '));count++;methods.batch++;return execute(()=>target.batch(items.map(s=>originals.get(s)??s)))};
    const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
  }});
  return {db,methods,queries,get count(){return count},reset(){count=0;queries.length=0;for(const k of Object.keys(methods) as Array<keyof typeof methods>)methods[k]=0}};
}
