/** 操作が渡すDBだけに読みを保持する。元のDBを鍵にしないため別の呼出しとは共有しない。 */
interface ReadScope { source:D1Database; rows:Map<string,Promise<unknown>> }
const scopes=new WeakMap<D1Database,ReadScope>();
export const stampReadSource=(db:D1Database):D1Database=>scopes.get(db)?.source??db;
export function stampReadScope(source:D1Database):D1Database {
 if(scopes.has(source))return source;
 const rows=new Map<string,Promise<unknown>>(),originals=new WeakMap<D1PreparedStatement,D1PreparedStatement>();
 const invalidate=async<T>(write:()=>Promise<T>):Promise<T>=>{
  rows.clear();try{return await write();}finally{rows.clear();}
 };
 const statement=(inner:D1PreparedStatement):D1PreparedStatement=>{
  const proxy=new Proxy(inner,{get(target,key){
   const value=Reflect.get(target,key,target);
   if(key==='bind')return (...args:unknown[])=>statement(value.apply(target,args));
   if(key==='run')return (...args:unknown[])=>invalidate(()=>value.apply(target,args));
   return typeof value==='function'?value.bind(target):value;
  }});originals.set(proxy,inner);return proxy;
 };
 const db=new Proxy(source,{get(target,key){
  if(key==='prepare')return (sql:string)=>statement(target.prepare(sql));
  if(key==='batch')return (items:D1PreparedStatement[])=>invalidate(()=>target.batch(items.map(s=>originals.get(s)??s)));
  if(key==='exec')return (sql:string)=>invalidate(()=>target.exec(sql));
  const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
 }});
 scopes.set(db,{source,rows});return db;
}
/** 書込みを伴わない409を再試行する入口を追加するときは、再試行前に保持を破棄すること。
 * 失敗・欠落は保持しない。同時の読みは同じPromiseを待ち、書込み後は新しいMap項目になる。 */
export async function stampDefinitionRead<T>(db:D1Database,key:string,read:()=>Promise<T>):Promise<T>{
 const rows=scopes.get(db)?.rows;if(!rows)return read();
 let pending=rows.get(key) as Promise<T>|undefined;
 if(!pending){pending=read();rows.set(key,pending);}
 try{return structuredClone(await pending);}catch(error){if(rows.get(key)===pending)rows.delete(key);throw error;}
}
