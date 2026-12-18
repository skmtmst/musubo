import {readFileSync,writeFileSync} from 'node:fs';
import {referenceSchema,REFERENCE_TABLE_EXCLUSIONS} from '../../../apps/worker/src/services/hq-media-reference-plan.js';
import {referenceDirtyScope} from '../../../apps/worker/src/services/hq-media-reference-scan.js';

const url=new URL('../migrations/816_hq_media_cleanup.sql',import.meta.url);
const marker='-- Generated reference invalidation guards';
const core=readFileSync(url,'utf8').split(marker)[0].trimEnd();
const quote=(value:string)=>`"${value.replaceAll('"','""')}"`;
const guards:string[]=[];
for(const table of Object.keys(referenceSchema)){
  if(REFERENCE_TABLE_EXCLUSIONS[table])continue;
  for(const event of ['INSERT','UPDATE','DELETE'] as const){
    const aliases=event==='UPDATE'?['OLD','NEW'] as const:[event==='DELETE'?'OLD':'NEW'] as const;
    const inserts=aliases.map(alias=>`INSERT OR IGNORE INTO hq_media_reference_dirty(job_id,table_name,source_rowid)
      SELECT j.id,'${table}',${alias}.rowid FROM hq_media_cleanup_jobs j WHERE j.state IN('scanning','deleting')
      AND (${referenceDirtyScope(table,alias)}) AND NOT EXISTS(SELECT 1 FROM hq_media_cleanup_checks c WHERE c.job_id=j.id AND c.lease_token=j.lease_token AND c.code='COMMIT');`).join(' ');
    guards.push(`CREATE TRIGGER ${quote('hq_media_ref_'+table+'_'+event.toLowerCase())} AFTER ${event} ON ${quote(table)} BEGIN ${inserts} END;`);
  }
}
const generated=core+'\n\n'+marker+'\n'+guards.join('\n')+'\n';
if(process.argv.includes('--check')){
  if(readFileSync(url,'utf8')!==generated){process.stderr.write('HQ media reference guards are out of date\n');process.exitCode=1;}
}else writeFileSync(url,generated);
process.stdout.write(`${guards.length} reference invalidation guards\n`);
