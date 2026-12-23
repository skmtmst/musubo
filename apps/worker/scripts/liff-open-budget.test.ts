import { expect, it } from 'vitest';
import type { Rollup } from 'vite';
import { assertRestaurantOpenBudget } from './liff-open-budget.js';

// Only fields read from Vite's bundle metadata are needed for the fixture.
function chunk(fileName: string, facadeModuleId: string, imports: string[] = [], code = 'export {};') {
  return { type:'chunk', fileName, facadeModuleId, imports, code, isEntry:facadeModuleId.endsWith('/index.html'), modules:{}, dynamicImports:[] } as unknown as Rollup.OutputChunk;
}
function fixture(): Rollup.OutputBundle {
  const entry = chunk('index.js','/app/index.html',['common.js']);
  const restaurant = chunk('restaurant.js','/app/src/client/restaurant/main.tsx',['common.js']);
  restaurant.dynamicImports=['unrelated.js'];
  return { 'index.js':entry,'restaurant.js':restaurant,'common.js':chunk('common.js','/app/common.ts'),'unrelated.js':chunk('unrelated.js','/app/form.ts',[],'x'.repeat(700000)) };
}
it('counts static dependencies once and excludes other screens',()=>{
  const result=assertRestaurantOpenBudget(fixture());
  expect(result.files).toBe(3);
  expect(result.bytes).toBe(30);
});
it('fails on adding large initial code, too many dependencies, or the duplicate SDK',()=>{
  const big=fixture();
  (big['common.js'] as Rollup.OutputChunk).code='x'.repeat(700000);
  expect(()=>assertRestaurantOpenBudget(big)).toThrow('budget exceeded');
  const many=fixture();
  for(let i=0;i<30;i++){
    const name=`new-${i}.js`;
    many[name]=chunk(name,`/app/${name}`);
    (many['restaurant.js'] as Rollup.OutputChunk).imports.push(name);
  }
  expect(()=>assertRestaurantOpenBudget(many)).toThrow('budget exceeded');
  const sdk=fixture();
  (sdk['common.js'] as Rollup.OutputChunk).modules={'/app/node_modules/@line/liff/index.js':{} as Rollup.RenderedModule};
  expect(()=>assertRestaurantOpenBudget(sdk)).toThrow('second LIFF SDK');
});
