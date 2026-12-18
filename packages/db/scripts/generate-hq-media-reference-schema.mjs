// bootstrapの実SQLiteスキーマを列挙する。新しい列の確認を省略して削除しないための検査材料。
import {createRequire} from 'node:module';
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const require=createRequire(new URL('../../../apps/worker/package.json',import.meta.url));
const Database=require('better-sqlite3');
const db=new Database(':memory:');
try {
  db.exec(readFileSync(new URL('../bootstrap.sql',import.meta.url),'utf8'));
  const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  const rows=tables.map(({name})=>[name,db.prepare(`PRAGMA table_xinfo("${name.replaceAll('"','""')}")`).all().map(c=>[c.name,c.type])]);
  const target=fileURLToPath(new URL('../../../apps/worker/src/services/hq-media-reference-schema.json',import.meta.url));
  const content='{\n'+rows.map(([name,columns])=>'  '+JSON.stringify(name)+':'+JSON.stringify(columns)).join(',\n')+'\n}\n';
  if(process.argv.includes('--check')){
    if(readFileSync(target,'utf8')!==content)throw new Error('HQ media reference schema differs from bootstrap; regenerate and review all columns');
  }else writeFileSync(target,content);
  process.stdout.write(`${rows.length} tables / ${rows.reduce((n,[,c])=>n+c.length,0)} columns\n`);
} finally {db.close();}
