// 配備に使う本物のヘッダーで、生成済み見本を手元だけに配信する。
import {createServer} from 'node:http';
import {readFileSync,existsSync,statSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {securityHeaders,assertPreviewPolicy} from '../../security/csp-policy.mjs';
const root=resolve(process.env.PREVIEW_QA_ROOT??'apps/web/public'),headersSource=readFileSync(resolve(root,'_headers'),'utf8');
assertPreviewPolicy(securityHeaders(headersSource,'/customer-booking-preview/index.html'));
let writes=0;
const server=createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost');
 if(req.method!=='GET'){writes++;res.writeHead(405);return res.end()}
 const headers=securityHeaders(headersSource,url.pathname);
 if(process.env.PREVIEW_QA_PROBE==='1'&&url.pathname.startsWith('/customer-booking-preview/__qa-')){
  const name=url.pathname.endsWith('__qa-probe.js')?'sandbox-probe.js':url.pathname.endsWith('__qa-measure.js')?'measure.js':null;
  if(!name){res.writeHead(404);return res.end()}
  res.writeHead(200,{...headers,'content-type':'text/javascript'});return res.end(readFileSync(new URL(name,import.meta.url)));
 }
 if(url.pathname==='/__preview-counts'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({writes}))}
 if(url.pathname==='/__preview-policy'){
  res.writeHead(200,{...headers,'content-type':'text/html;charset=utf-8'});
  return res.end('<!doctype html><title>配備ヘッダーの見本検査</title><iframe title="隔離した見本" src="/customer-booking-preview/index.html" width="390" height="788" sandbox="allow-scripts"></iframe><script src="/__preview-policy.js"></script>');
 }
 if(url.pathname==='/__preview-policy.js'){
  res.writeHead(200,{...headers,'content-type':'text/javascript'});
  return res.end(`window.addEventListener('message',e=>{const f=document.querySelector('iframe');if(e.origin!=='null'||e.source!==f.contentWindow||e.data?.type!=='musubo:booking-preview:ready')return;f.contentWindow.postMessage({type:'musubo:booking-preview:config',kind:new URLSearchParams(location.search).get('kind')??'salon',accountName:'見本 本店',look:{preset:new URLSearchParams(location.search).get('preset')??'line',primaryColor:null,backgroundColor:null,headingFont:'default'}},'*')});`);
 }
 let file=resolve(root,`.${decodeURIComponent(url.pathname)}`);
 if(!existsSync(file)&&existsSync(file+'.html'))file+='.html';
 if(!file.startsWith(root+'/')||!existsSync(file)||!statSync(file).isFile()){res.writeHead(404);return res.end()}
 const type={'.html':'text/html;charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[extname(file)]??'application/octet-stream';
 res.writeHead(200,{...headers,'content-type':type});const body=readFileSync(file);res.end(process.env.PREVIEW_QA_PROBE==='1'&&url.pathname.startsWith('/customer-booking-preview/')&&extname(file)==='.html'?body.toString().replace('</body>','<script type="module" src="/customer-booking-preview/__qa-probe.js"></script></body>'):body);
});
server.listen(4194,'127.0.0.1',()=>console.log('preview policy QA http://127.0.0.1:4194/__preview-policy'));
