/** 参照面は固定snapshotから生成。適用済みmigrationは変更しない。 */
import {readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {shopFenceReferences,shopFenceSql} from '../../apps/worker/src/services/shop-media-plan.js';
const option=process.argv.indexOf('--migration');
const path=option<0?'packages/db/migrations/817_shop_media_retention.sql':process.argv[option+1];
if(!/^packages\/db\/migrations\/\d+_[a-z0-9_]+\.sql$/.test(path??''))throw new Error('migration path required');
execFileSync('git',['rev-parse','--verify','origin/codex/development'],{stdio:'pipe'});
let shared=false;
try{execFileSync('git',['show',`origin/codex/development:${path}`],{stdio:'pipe'});shared=true;}catch{}
if(shared)throw new Error('Use an owner-approved NEW migration; never rewrite a shared migration');
const marker='-- Generated shop reference fences';
const text=readFileSync(path,'utf8');
if(!text.includes(marker))throw new Error('migration must include the generation marker');
const source=text.split(marker)[0].split('\n').map(line=>line.trimEnd()).join('\n');
const generated=shopFenceReferences.flatMap(row=>['INSERT','UPDATE'].map(op=>shopFenceSql(row.table,row.columns,op as 'INSERT'|'UPDATE'))).join('\n');
writeFileSync(path,source+marker+'\n'+generated+'\n');

const guards=[...source.matchAll(/CREATE TRIGGER [\s\S]*? END;/g),...source.matchAll(/^CREATE INDEX [^\n]+/gm)].map(match=>{
 const sql=match[0].trim().replace(/;$/,'');
 const name=/^CREATE (?:TRIGGER|INDEX) (?:IF NOT EXISTS )?(\w+)/.exec(sql)?.[1];
 const table=/\bON ["`]?([a-z_][a-z0-9_]*)["`]?/i.exec(sql)?.[1];
 if(!name||!table)throw new Error('guard definition cannot be classified');
 return {name,table,sql};
});
writeFileSync('apps/worker/src/services/shop-media-guards.json',JSON.stringify(guards,null,2)+'\n');
