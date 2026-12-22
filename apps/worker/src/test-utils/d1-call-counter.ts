/** Count binding executions, not prepare/bind or individual statements inside batch. */
export function countD1Calls(source:D1Database) {
  let count=0;
  const originals=new WeakMap<D1PreparedStatement,D1PreparedStatement>();
  const statement=(sourceStatement:D1PreparedStatement):D1PreparedStatement=>{
    const proxy=new Proxy(sourceStatement,{get(target,key){
      const value=Reflect.get(target,key,target);
      if(key==='bind')return(...args:unknown[])=>statement(value.apply(target,args));
      if(['first','all','run','raw'].includes(String(key)))return(...args:unknown[])=>{count++;return value.apply(target,args)};
      return typeof value==='function'?value.bind(target):value;
    }});
    originals.set(proxy,sourceStatement);return proxy;
  };
  const db=new Proxy(source,{get(target,key){
    if(key==='prepare')return(sql:string)=>statement(target.prepare(sql));
    if(key==='batch')return(items:D1PreparedStatement[])=>{count++;return target.batch(items.map(s=>originals.get(s)??s))};
    const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
  }});
  return {db,get count(){return count},reset(){count=0}};
}
