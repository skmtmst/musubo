import { GapError } from './gap-common.js';
/** Convert historical stored content without treating a plain image URL as JSON. */
export function legacyCorrectionContent(type:string,content:string){
 if(type==='text')return {text:content};
 if(type==='flex')return {flexJson:content};
 if(type==='carousel')return {columnsJson:content};
 if(type==='image'&&content.startsWith('https://'))return {originalContentUrl:content,previewImageUrl:content};
 let parsed:Record<string,unknown>;
 try{parsed=JSON.parse(content);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error();}catch{throw new GapError('correction_legacy_content_unavailable',409);}
 if(type==='location'||type==='sticker')return {state:{[type]:parsed}};
 if(type==='audio')return {state:{audio:{...parsed,duration:Number(parsed.duration)/1000}}};
 return parsed;
}
