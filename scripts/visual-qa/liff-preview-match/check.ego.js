// ego-browser nodejs 用。SPACE_ID/HOST_PAGE/REFERENCE_PAGE/OUTPUT/MEASURE_SOURCEを冒頭で定義する。
// PREVIEW_QA_PROBE=1 の手元サーバーだけが固定検査用probeを追加する。配備物には入れない。
const fs=await import('node:fs/promises'),assert=(await import('node:assert/strict')).default;
const task=await taskSpace(SPACE_ID),host=task.page(HOST_PAGE),reference=task.page(REFERENCE_PAGE);
assert.match(await host.url(),/^http:\/\/127\.0\.0\.1:4194\/__preview-policy/);
assert.match(await reference.url(),/^http:\/\/127\.0\.0\.1:4193\//);
const preset=typeof PREVIEW_PRESET==='string'?PREVIEW_PRESET:'line';
const source=await fs.readFile(MEASURE_SOURCE,'utf8'),measure=source.slice(source.indexOf('function measureBooking'));
await fs.mkdir(OUTPUT,{recursive:true});
async function probe(command,text){return host.evaluate(({command,text})=>new Promise((resolve,reject)=>{
 const frame=document.querySelector('iframe'),id=crypto.randomUUID();
 const cleanup=()=>{clearTimeout(timer);window.removeEventListener('message',receive)};
 const receive=event=>{if(event.source!==frame.contentWindow||event.origin!=='null'||event.data?.type!=='musubo:booking-preview:qa-response'||event.data.id!==id)return;cleanup();event.data.error?reject(new Error(event.data.error)):resolve(event.data.result)};
 const timer=setTimeout(()=>{cleanup();reject(new Error('probe_response_timeout'))},7000);
 window.addEventListener('message',receive);frame.contentWindow.postMessage({type:'musubo:booking-preview:qa-request',id,command,text},'*');
}),{command,text})}
async function click(page,text){
 if(page===host)return probe('click',text);
 const expression=`[...document.querySelectorAll('button')].find(b=>!b.disabled&&(b.textContent.trim()===${JSON.stringify(text)}||b.getAttribute('aria-label')===${JSON.stringify(text)}))`;
 await page.waitForFunction(`${expression}!=null`);await page.evaluate(`${expression}.click()`);
}
async function wait(page,text){if(page===host)return probe('wait-text',text);await page.waitForFunction(text=>document.body.innerText.includes(text),text)}
async function first(page){if(page===host)return probe('first-choice');await page.evaluate(()=>document.querySelector('li button').click())}
const rows=[],isolation=[];
async function select(kind){
 await host.goto(`http://127.0.0.1:4194/__preview-policy?kind=${kind}&preset=${preset}`);await host.waitForLoadState();
 await host.cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1100,deviceScaleFactor:1,mobile:false});
 await reference.goto(`http://127.0.0.1:4193/?kind=${kind}&preset=${preset}`);await reference.cdp('Emulation.setDeviceMetricsOverride',{width:390,height:788,deviceScaleFactor:1,mobile:true});
}
async function isolationCheck(kind){
 const child=await probe('isolation');
 assert.equal(child.origin,'null');for(const key of ['parentDocumentDenied','parentFetchDenied','storageDenied','cookieDenied'])assert.equal(child[key],true,`${kind}/${key}`);
 const font=kind==='restaurant'?'Noto Sans JP':{natural:'Shippori Mincho',night:'Shippori Mincho',gentle:'Zen Maru Gothic',line:'Noto Sans JP',modern:'Noto Sans JP'}[preset];
 assert.ok(child.fontFamilies.some(name=>name.includes(font)),'selected public font must load');
 const parentDenied=await host.evaluate(()=>{try{document.querySelector('iframe').contentWindow.document;return false}catch(error){return error.name==='SecurityError'}});
 assert.equal(parentDenied,true);assert.equal((await probe('xhr')).blocked,true);
 isolation.push({kind,parentDenied,...child});console.log({kind,isolation:'PASS'});
}
async function capture(kind,step){
 await reference.evaluate(async()=>{await document.fonts.ready;scrollTo(0,0);document.getAnimations().forEach(a=>{try{a.finish()}catch{}});await new Promise(resolve=>requestAnimationFrame(resolve))});
 const a=await probe('measure'),b=await reference.evaluate(`(${measure})(document)`);
 const diff=a.flatMap((row,i)=>JSON.stringify(row)===JSON.stringify(b[i])?[]:[{i,preview:row,actual:b[i]}]);if(a.length!==b.length)diff.push({count:[a.length,b.length]});
 await fs.writeFile(`${OUTPUT}/${kind}-${step}-diff.json`,JSON.stringify(diff,null,2));
 const saved=await host.evaluate(()=>{const f=document.querySelector('iframe'),saved=f.getAttribute('style');f.style.cssText='position:fixed;left:16px;top:16px;border:0;width:390px;height:788px';return saved});
 await host.screenshot({path:`${OUTPUT}/${kind}-${step}-preview.png`,clip:{x:16,y:16,width:390,height:788}});
 await host.evaluate(saved=>{const frame=document.querySelector('iframe');if(saved===null)frame.removeAttribute('style');else frame.setAttribute('style',saved)},saved);
 await reference.screenshot({path:`${OUTPUT}/${kind}-${step}-actual.png`,clip:{x:0,y:0,width:390,height:788}});
 rows.push({kind,step,elements:a.length,differences:diff.length});console.log(rows.at(-1));assert.equal(diff.length,0,`${kind}/${step}: real CSS mismatch`);
}
for(const kind of ['salon','consult']){
 await select(kind);for(const p of [host,reference])await wait(p,kind==='salon'?'カット':'個別相談');await isolationCheck(kind);await capture(kind,'menu');
 for(const p of [host,reference]){await first(p);await click(p,'担当を選ぶ');await wait(p,kind==='salon'?'担当スタッフ':'相談担当')}await capture(kind,'staff');
 for(const p of [host,reference]){await first(p);await click(p,'日時を選ぶ');await wait(p,'13:00')}await capture(kind,'datetime');
 for(const p of [host,reference]){await click(p,'13:00');await click(p,'内容を確かめる');await wait(p,'この内容で予約を確定する')}await capture(kind,'confirm');
 for(const p of [host,reference]){if(kind==='consult'){if(p===host)await probe('meeting');else await p.evaluate(()=>document.querySelector('input[value="in_person"]').click())}await click(p,'この内容で予約を確定する');await wait(p,'予約が確定しました')}await capture(kind,'done');
}
await select('restaurant');for(const p of [host,reference])await wait(p,'18:00');await isolationCheck('restaurant');await capture('restaurant','pick');
for(const p of [host,reference]){await click(p,'18:00 空きあり');await click(p,'この時刻で進む');await wait(p,'ご予約の内容')}await capture('restaurant','confirm');
for(const p of [host,reference]){await click(p,'予約を確定する');await wait(p,'ご予約を受け付けました')}await capture('restaurant','done');
await select('event');for(const p of [host,reference])await wait(p,'体験イベント');await isolationCheck('event');await capture('event','detail');
for(const p of [host,reference]){await first(p);await wait(p,'予約内容のご確認')}await capture('event','confirm');
for(const p of [host,reference]){await click(p,'予約をリクエスト');await wait(p,'予約が確定しました')}await capture('event','done');
const writes=await(await fetch('http://127.0.0.1:4194/__preview-counts')).json();assert.equal(writes.writes,0);
await fs.writeFile(`${OUTPUT}/measurements.json`,JSON.stringify(rows,null,2));await fs.writeFile(`${OUTPUT}/isolation.json`,JSON.stringify({isolation,...writes},null,2));
