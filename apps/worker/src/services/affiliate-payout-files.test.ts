import {describe,it,expect} from 'vitest';
import {deletePayoutCsvFiles} from './affiliate-payout-files.js';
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
