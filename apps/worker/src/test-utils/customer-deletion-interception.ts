/** 製品の最後のbatchだけへ、並行書込や末尾失敗を注入する。DB・取引は本物のD1を使う。 */
export function interceptCustomerDeletion(db:D1Database, beforeFinal:()=>Promise<void>, failAtEnd=false):D1Database {
 const queries=new WeakMap<object,string>();
 const wrap=(statement:D1PreparedStatement,sql:string):D1PreparedStatement=>{
  const proxy=new Proxy(statement,{get(st,key){if(key==='bind')return (...args:unknown[])=>wrap(st.bind(...args),sql);return Reflect.get(st,key);}});
  queries.set(proxy,sql);return proxy;
 };
 return new Proxy(db,{get(native,key){
  if(key==='prepare')return (sql:string)=>wrap(native.prepare(sql),sql);
  if(key==='batch')return async (statements:D1PreparedStatement[])=>{
   if(statements.some(st=>queries.get(st)?.startsWith('DELETE FROM "friends"'))) {
    await beforeFinal();
    if(failAtEnd)return native.batch([...statements,native.prepare("SELECT json_extract('invalid-json','$')")]);
   }
   return native.batch(statements);
  };
  return Reflect.get(native,key);
 }});
}
