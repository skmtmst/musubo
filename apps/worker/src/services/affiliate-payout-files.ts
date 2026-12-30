/** DBに記録されなかった旧版のCSVも、対象バッチの範囲だけ消す。 */
export async function deletePayoutCsvFiles(bucket: Pick<R2Bucket,'delete'> & Partial<Pick<R2Bucket,'list'>>, accountId:string, batchId:string):Promise<void> {
  if (!bucket.list) throw new Error('payout_csv_listing_unavailable');
  let cursor:string|undefined;
  do {
    const page=await bucket.list({prefix:`affiliate-payouts/${accountId}/${batchId}-`,cursor});
    const keys=page.objects.map(object=>object.key).filter(key=>key.endsWith('.csv'));
    for(let offset=0;offset<keys.length;offset+=100) await bucket.delete(keys.slice(offset,offset+100));
    cursor=page.truncated?page.cursor:undefined;
  } while(cursor);
}
