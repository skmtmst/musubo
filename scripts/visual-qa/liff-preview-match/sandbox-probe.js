// 手元のQAサーバーが検査時だけ挿入する。配備する見本には含めない。
import {measureBooking} from './__qa-measure.js';
const RESPONSE='musubo:booking-preview:qa-response';
const denied=read=>{try{read();return false}catch(error){return error.name==='SecurityError'}};
function until(read){return new Promise((resolve,reject)=>{const observer=new MutationObserver(check);const timer=setTimeout(()=>{observer.disconnect();reject(new Error('probe_not_ready'))},5000);function check(){const value=read();if(value){observer.disconnect();clearTimeout(timer);resolve(value)}}observer.observe(document,{subtree:true,childList:true,attributes:true,characterData:true});check()})}
window.addEventListener('message',async event=>{
 if(event.source!==parent||event.origin!==location.origin||event.data?.type!=='musubo:booking-preview:qa-request')return;
 const {id,command,text}=event.data;
 let result;
 try{
  if(command==='read')result=document.body.innerText;
  else if(command==='wait-text')result=await until(()=>document.body.innerText.includes(text));
  else if(command==='measure'){
   await document.fonts.ready;scrollTo(0,0);document.getAnimations().forEach(a=>{try{a.finish()}catch{}});
   await new Promise(resolve=>requestAnimationFrame(resolve));result=measureBooking(document);
  }else if(command==='click'){
   const button=await until(()=>[...document.querySelectorAll('button')].find(b=>!b.disabled&&(b.textContent.trim()===text||b.getAttribute('aria-label')===text)));button.click();result=true;
  }else if(command==='first-choice'){
   const button=document.querySelector('li button');if(!button||button.disabled)throw new Error('choice_not_ready');button.click();result=true;
  }else if(command==='meeting'){
   const input=document.querySelector('input[value="in_person"]');if(!input)throw new Error('meeting_not_ready');input.click();result=true;
  }else if(command==='isolation'){
   await document.fonts.ready;
   result={origin:self.origin,parentDocumentDenied:denied(()=>parent.document),parentFetchDenied:denied(()=>parent.fetch),storageDenied:denied(()=>localStorage),cookieDenied:denied(()=>document.cookie),fontFamilies:[...document.fonts].filter(f=>f.status==='loaded').map(f=>f.family)};
  }else if(command==='xhr'){
   result=await new Promise(resolve=>{const xhr=new XMLHttpRequest();xhr.open('POST','/__preview-fake-write');xhr.onerror=()=>resolve({blocked:true});xhr.onload=()=>resolve({blocked:false,status:xhr.status});xhr.send('{}')});
  }else throw new Error('unknown_probe_command');
  parent.postMessage({type:RESPONSE,id,result},event.origin);
 }catch(error){parent.postMessage({type:RESPONSE,id,error:String(error)},event.origin)}
});
