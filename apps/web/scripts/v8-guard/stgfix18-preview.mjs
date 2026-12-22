/** 実際の設定入口から固定予約見本・履歴・色変更を確認。保存・実予約はしない。 */
import {chromium} from '@playwright/test'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {openPage,WIDTHS} from './browser-env.mjs'
import {customerPalette,DEFAULT_CUSTOMER_LOOK} from '../../../../packages/shared/dist/customer-look.js'
const [base,out]=process.argv.slice(2)
mkdirSync(out,{recursive:true})
const browser=await chromium.launch(),results=[]
const checkpoint=error=>writeFileSync(join(out,'results.json'),`${JSON.stringify({complete:results.length===WIDTHS.length&&!error,error,results},null,2)}\n`)
checkpoint()
try {
 for(const width of WIDTHS) {
  const errors=[]
  const page=await openPage(browser,{baseUrl:base,route:'/settings/customer-look',width,theme:'v8',stable:true,requireSuccess:true,onPageError:error=>errors.push(error.message)})
  try {
   const tabs=page.getByRole('tablist',{name:'見本の画面',includeHidden:true})
   await tabs.waitFor({state:'attached'})
   if(!await tabs.isVisible()) {
    if(width>1152) throw new Error('広い幅で予約見本が表示されません')
    await page.screenshot({path:join(out,`${width}.png`)})
    if(errors.length) throw new Error(`見本の実行時エラー: ${errors.join(' / ')}`)
    results.push({width,previewCollapsed:true});checkpoint();continue
   }
   const preview=page.getByRole('complementary',{name:'プレビュー',exact:true}).locator(':scope > [class*="customer-look-preview_preview"]')
   if(await preview.count()!==1) throw new Error('見本の外枠を一意に取得できません')
   const check=async(preset)=>{
    const frame=preview.frameLocator('iframe')
    await frame.getByText('カット',{exact:true}).waitFor()
    // 設定本文を下へ送り、電話の下端まで画面内へ出してから実際に押す。
    await preview.locator('iframe').scrollIntoViewIfNeeded()
    if(preset) {
     const actual=await frame.locator('html').getAttribute('data-customer-design')
     if(actual!==preset) throw new Error(`見本の色が替わりません: ${actual} / ${preset}`)
     const expected=customerPalette({...DEFAULT_CUSTOMER_LOOK,preset})
     const colors=await frame.locator('body').evaluate((body,expected)=>{
      const swatch=document.createElement('span');body.append(swatch)
      const rgb=hex=>{swatch.style.color=hex;return getComputedStyle(swatch).color}
      const actual=getComputedStyle(body)
      const values={background:actual.backgroundColor,text:actual.color,expectedBackground:rgb(expected.background),expectedText:rgb(expected.text)}
      swatch.remove();return values
     },expected)
     if(colors.background!==colors.expectedBackground||colors.text!==colors.expectedText) throw new Error(`見本に選んだ配色が出ません: ${JSON.stringify(colors)}`)
    }
    await frame.locator('li button').first().click()
    await preview.locator('iframe').scrollIntoViewIfNeeded()
    await frame.getByRole('button',{name:'担当を選ぶ',exact:true}).click()
    await frame.getByText('担当スタッフ',{exact:true}).waitFor()
    await frame.locator('li button').first().click()
    await preview.locator('iframe').scrollIntoViewIfNeeded()
    await frame.getByRole('button',{name:'日時を選ぶ',exact:true}).click()
    const time=frame.getByRole('button',{name:'13:00',exact:true})
    await time.click()
    const selected=frame.getByRole('group',{name:'日付',exact:true}).getByRole('button',{pressed:true})
    const chosenDay=await selected.getAttribute('aria-label')
    const monthDay=chosenDay?.match(/\d+月\d+日/)?.[0]
    const weekday=(await selected.innerText()).match(/[日月火水木金土]/)?.[0]
    const date=monthDay&&weekday?`${monthDay}（${weekday}）`:null
    if(!date) throw new Error(`日付を選べません: ${chosenDay}`)
    const summary=`${date}13:00〜14:00`
    if(!(await frame.locator('body').innerText()).includes(`${date} 13:00〜14:00`)) throw new Error('日時の段のまとめが選択と一致しません')
    await preview.locator('iframe').scrollIntoViewIfNeeded()
    await frame.getByRole('button',{name:'次へ',exact:true}).click()
    if(!(await frame.locator('body').innerText()).includes(summary)) throw new Error(`確認の日付が一致しません: ${summary}`)
    return summary
   }
   const summary=await check()
   await tabs.getByRole('tab',{name:'予約の履歴'}).click()
   // 履歴は今日の別の固定例。操作中の架空予約は登録・送信しない。
   if(await preview.locator('[class*="sample"] strong').innerText()!=='10月1日（木）13:00') throw new Error('履歴の日本時間の日付が一致しません')
   await tabs.getByRole('tab',{name:'予約',exact:true}).click()
   await page.getByRole('radio',{name:/モダン/}).click()
   const modern=await check('modern')
   await page.getByRole('radio',{name:/ナチュラル/}).click()
   const natural=await check('natural')
   if(summary!==modern||summary!==natural) throw new Error('見た目の変更で日時が変わりました')
   await preview.screenshot({path:join(out,`${width}.png`)})
   if(errors.length) throw new Error(`見本の実行時エラー: ${errors.join(' / ')}`)
   results.push({width,summary,tabRoundtrip:true,paletteChanged:true})
   checkpoint()
  } finally {await page.close()}
 }
} catch(error) {checkpoint(error.message);console.error(error);process.exitCode=1}
finally {await browser.close()}
