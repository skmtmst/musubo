import {describe,it,expect} from 'vitest';
import {deletePayoutCsvFiles,deleteAccountPayoutCsvFiles} from './affiliate-payout-files.js';
describe('振込CSVの削除',()=>{
 it('千件を超える旧名も消し、別バッチ・別店舗・PDFを残す',async()=>{
  const prefix='affiliate-payouts/store/batch-';
  const files=new Set(Array.from({length:1005},(_,i)=>`${prefix}${String(i).padStart(4,'0')}.csv`));
  const kept=[`${prefix}statement.pdf`,'affiliate-payouts/store/other-x.csv','affiliate-payouts/other/batch-x.csv'];kept.forEach(key=>files.add(key));
  let pages=0;
  const bucket={async list({prefix,cursor}: {prefix?:string;cursor?:string}){pages++;const keys=[...files].filter(key=>key.startsWith(prefix!)&&(!cursor||key>cursor)).sort();const page=keys.slice(0,1000);return {objects:page.map(key=>({key})),truncated:keys.length>1000,cursor:page.at(-1)};},async delete(keys:string|string[]){[keys].flat().forEach(key=>files.delete(key));}};
  await deletePayoutCsvFiles(bucket as never,'store','batch');
  expect(pages).toBe(2);expect([...files].sort()).toEqual(kept.sort());
 });
 it('一覧が使えなければ成功を返さない',async()=>{await expect(deletePayoutCsvFiles({delete:async()=>{}},'a','b')).rejects.toThrow('payout_csv_listing_unavailable');});
});

it.each([500,1100])('退会のCSV%s件を店単位で消して似た店番号とPDFを残す',async count=>{
 const files=new Set(Array.from({length:count},(_,i)=>`affiliate-payouts/store/${String(i).padStart(5,'0')}.csv`));
 const keep=['affiliate-payouts/store/statement.pdf','affiliate-payouts/store-extra/one.csv'];keep.forEach(key=>files.add(key));
 let pages=0;
 const bucket={async list({prefix,cursor,limit}:any){expect(prefix).toBe('affiliate-payouts/store/');expect(limit).toBe(1000);pages++;const keys=[...files].filter(key=>key.startsWith(prefix)&&(!cursor||key>cursor)).sort();const page=keys.slice(0,limit);return {objects:page.map(key=>({key})),truncated:keys.length>limit,cursor:page.at(-1)};},async delete(keys:string|string[]){[keys].flat().forEach(key=>files.delete(key));}};
 await deleteAccountPayoutCsvFiles(bucket as never,'store');
 expect(pages).toBe(Math.ceil((count+1)/1000));expect([...files].sort()).toEqual(keep.sort());
});
it('一覧の取得中に版が変わったら何も消さない',async()=>{
 let deleted=false;
 const result=await deletePayoutCsvFiles({list:async()=>({objects:[{key:'affiliate-payouts/store/batch-a.csv'}],truncated:false}),delete:async()=>{deleted=true}} as never,'store','batch',async()=>false);
 expect(result).toBe(false);expect(deleted).toBe(false);
});
