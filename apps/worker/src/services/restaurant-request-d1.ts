/** One HTTP request only. Independent SELECTs share one D1 batch and repeated
 * reads share a snapshot until the next write. Never cache across customers. */
export function restaurantRequestD1(source:D1Database):D1Database {
 type Job={statement:D1PreparedStatement;resolve:(row:D1Result)=>void;reject:(error:unknown)=>void};
 let pending:Job[]=[];
 const originals=new WeakMap<D1PreparedStatement,D1PreparedStatement>();
 const cache=new Map<string,Promise<D1Result>>();
 const flush=async()=>{
  const jobs=pending;pending=[];
  if(!jobs.length)return;
  try{for(let start=0;start<jobs.length;start+=50){const group=jobs.slice(start,start+50),rows=await source.batch(group.map(job=>job.statement));group.forEach((job,i)=>{if(!rows[i]||(rows[i] as {success?:boolean}).success===false||!Array.isArray(rows[i].results))job.reject(new Error('D1 read batch failed'));else job.resolve(rows[i]);});}}
  catch(error){jobs.forEach(job=>job.reject(error));}
 };
 const write=async<T>(fn:()=>Promise<T>)=>{
  await flush();cache.clear();
  try{return await fn();}finally{cache.clear();}
 };
 const statement=(sql:string,bindings:unknown[]=[],target=source.prepare(sql)):D1PreparedStatement=>{
  const readonly=/^\s*(SELECT|WITH)\b/i.test(sql)&&! /\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|PRAGMA)\b/i.test(sql);
  const read=()=>{
   const cacheable=bindings.every(v=>v===null||['string','number','boolean'].includes(typeof v));
   const key=JSON.stringify([sql,bindings]);
   let result=cacheable?cache.get(key):undefined;
   if(!result){
    result=new Promise<D1Result>((resolve,reject)=>{pending.push({statement:target,resolve,reject});if(pending.length===1)void Promise.resolve().then(flush);});
    if(cacheable)cache.set(key,result);
    void result.catch(()=>cache.delete(key));
   }
   return result.then(row=>structuredClone(row));
  };
  const proxy=new Proxy(target,{get(item,key){
   if(key==='bind')return(...values:unknown[])=>statement(sql,values,item.bind(...values));
   if(readonly&&key==='all')return()=>read();
   if(readonly&&key==='first')return async(column?:string)=>{const row=(await read()).results[0] as Record<string,unknown>|undefined;if(column&&row&&!Object.hasOwn(row,column))throw new Error('D1 column not found');return column?row?.[column]??null:row??null;};
   const value=Reflect.get(item,key,item);
   if(['all','first','run','raw'].includes(String(key)))return(...args:unknown[])=>write(()=>value.apply(item,args));
   return typeof value==='function'?value.bind(item):value;
  }});
  originals.set(proxy,target);return proxy;
 };
 return new Proxy(source,{get(item,key){
  if(key==='prepare')return(sql:string)=>statement(sql);
  if(key==='batch')return(items:D1PreparedStatement[])=>write(()=>source.batch(items.map(s=>originals.get(s)??s)));
  if(key==='exec')return(sql:string)=>write(()=>source.exec(sql));
  const value=Reflect.get(item,key,item);return typeof value==='function'?value.bind(item):value;
 }});
}
