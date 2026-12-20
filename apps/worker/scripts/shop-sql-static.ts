import ts from 'typescript';
/** SQL識別子の有限な候補だけを展開する。値や未知の入力をSQLと推測しない。 */
export function staticSql(node:ts.Node,file:ts.SourceFile):string[]{
 const unknown=['__DYNAMIC__'];
 const cart=(a:string[],b:string[])=>a.flatMap(x=>b.map(y=>x+y)).slice(0,1000);
 const initializer=(name:string,at:ts.Node):ts.Expression|undefined=>{
  let found:ts.Expression|undefined,position=-1;
  const visit=(n:ts.Node)=>{if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.name.text===name&&n.initializer&&n.pos<at.pos&&n.pos>position){found=n.initializer;position=n.pos;}ts.forEachChild(n,visit);};visit(file);return found;
 };
 const evaluate=(n:ts.Node,locals:Map<string,string[]>,seen:Set<ts.Node>):string[]=>{
  if(seen.has(n))return unknown;seen=new Set(seen).add(n);
  const ev=(child:ts.Node,l=locals)=>evaluate(child,l,seen);
  if(ts.isStringLiteralLike(n))return [n.text];
  if(ts.isAsExpression(n)||ts.isParenthesizedExpression(n)||ts.isNonNullExpression(n))return ev(n.expression);
  if(ts.isConditionalExpression(n))return [...ev(n.whenTrue),...ev(n.whenFalse)];
  if(ts.isTemplateExpression(n)){let values=[n.head.text];for(const span of n.templateSpans)values=cart(values,ev(span.expression).map(x=>x+span.literal.text));return values;}
  if(ts.isBinaryExpression(n)&&n.operatorToken.kind===ts.SyntaxKind.PlusToken)return cart(ev(n.left),ev(n.right));
  if(ts.isArrayLiteralExpression(n))return n.elements.flatMap(x=>ev(x));
  if(ts.isIdentifier(n)){
   if(locals.has(n.text))return locals.get(n.text)!;
   let parent:ts.Node|undefined=n.parent;
   while(parent){if(ts.isForOfStatement(parent)&&parent.initializer.getText(file).match(new RegExp(`\\b${n.text}\\b`)))return ev(parent.expression);parent=parent.parent;}
   const source=initializer(n.text,n);if(source)return ev(source);
   return unknown;
  }
  if(ts.isElementAccessExpression(n)){
   const source=ts.isIdentifier(n.expression)?initializer(n.expression.text,n):n.expression;
   if(source&&ts.isObjectLiteralExpression(source))return source.properties.flatMap(p=>ts.isPropertyAssignment(p)?ev(p.initializer):unknown);
  }
  if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)){
   const owner=n.expression.expression,method=n.expression.name.text;
   if(method==='filter')return ev(owner);
   if(method==='map'&&n.arguments[0]&&ts.isArrowFunction(n.arguments[0])){
    const fn=n.arguments[0],parameter=fn.parameters[0]?.name.getText(file);
    return ev(owner).flatMap(value=>ev(fn.body,new Map(locals).set(parameter,[value])));
   }
   if(method==='join'){
    let parts=ev(owner);
    if(parts.length===0&&ts.isIdentifier(owner)){
     const name=owner.text;parts=[];
     const visit=(child:ts.Node)=>{if(ts.isCallExpression(child)&&ts.isPropertyAccessExpression(child.expression)&&child.expression.expression.getText(file)===name&&child.expression.name.text==='push')parts.push(...child.arguments.flatMap(arg=>ev(arg)));ts.forEachChild(child,visit);};
     let scope:ts.Node=n;while(scope.parent&&!ts.isFunctionLike(scope))scope=scope.parent;visit(scope);
    }
    return [parts.join(n.arguments[0]&&ts.isStringLiteralLike(n.arguments[0])?n.arguments[0].text:',')];
   }
   if(owner.getText(file)==='Object'&&method==='keys'&&n.arguments[0]){
    const object=n.arguments[0],source=ts.isIdentifier(object)?initializer(object.text,n):object;
    if(source&&ts.isObjectLiteralExpression(source))return source.properties.flatMap(p=>{
     if(ts.isPropertyAssignment(p))return [p.name.getText(file).replace(/['"]/g,'')];
     if(ts.isSpreadAssignment(p)&&ts.isCallExpression(p.expression)&&p.expression.expression.getText(file)==='Object.fromEntries'){
      const map=p.expression.arguments[0];if(ts.isCallExpression(map)&&ts.isPropertyAccessExpression(map.expression)&&map.expression.name.text==='map')return ev(map.expression.expression);
     }return unknown;
    });
   }
  }
  return unknown;
 };
 return [...new Set(evaluate(node,new Map(),new Set()))];
}
