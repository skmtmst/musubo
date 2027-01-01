import { expect, it } from 'vitest'
import { isMediaReplacementImpact, isResponseArray } from './response-shapes'
const impact = { replacement: {id:'id',filename:'photo.png'},revision:'1',canReplace:true,canPartiallyReplace:false,replaceableCount:1,blockedCount:0,references:[] }
it('一覧の応答は配列だけ受け入れる',()=>{
  expect(isResponseArray([])).toBe(true)
  for(const value of [null,undefined,{},'[]',0])expect(isResponseArray(value)).toBe(false)
})
it('差し替えの応答は型と有限の件数、止める理由を確かめる',()=>{
  expect(isMediaReplacementImpact(impact)).toBe(true)
  for(const value of [null,{}, {...impact,replacement:null},{...impact,revision:1},{...impact,canReplace:'true'},{...impact,canPartiallyReplace:null},{...impact,replaceableCount:NaN},{...impact,blockedCount:Infinity},{...impact,references:{}},{...impact,blockedCount:1}])expect(isMediaReplacementImpact(value)).toBe(false)
  expect(isMediaReplacementImpact({...impact,blockedCount:1,blockedByKind:{form:1}})).toBe(true)
})
