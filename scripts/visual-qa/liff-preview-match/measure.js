/** ブラウザ内で呼ぶ。見本と独立入口の390pxに対し、実DOM・実CSSを比べる。 */
export function measureBooking(rootDocument) {
 const doc=rootDocument??document,win=doc.defaultView;
 const properties=['display','position','color','backgroundColor','borderRadius','borderColor','borderWidth','fontFamily','fontSize','fontWeight','lineHeight','paddingTop','paddingRight','paddingBottom','paddingLeft','marginTop','marginBottom','gap'];
 return [...doc.querySelectorAll('#app *')].filter(el=>el.namespaceURI==='http://www.w3.org/1999/xhtml').map(el=>{
  const css=win.getComputedStyle(el),rect=el.getBoundingClientRect();
  return {tag:el.tagName,text:el.childElementCount?null:el.textContent?.trim().replace(/残り \d+:\d+/,'残り TIME'),x:Math.round(rect.x*10)/10,y:Math.round(rect.y*10)/10,width:Math.round(rect.width*10)/10,height:Math.round(rect.height*10)/10,...Object.fromEntries(properties.map(key=>[key,css[key]]))};
 });
}
