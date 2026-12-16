// @vitest-environment happy-dom
import React from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {render,screen,fireEvent,cleanup} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import TapExtrasField from './tap-extras-field'
import TapSideEffects from './tap-side-effects'
import ChoiceExtrasRows from './tap-extras-rows'
afterEach(cleanup)
it('入口の形を指定しない呼び出しは従来の文字ボタンと同じDOMを保つ',()=>{
 for(const extra of [{},{value:{scoreChange:1}},{readOnly:true},{unavailable:'選べません'}]){
  const props={name:'案内',onChange:()=>{},accountId:null,...extra}
  expect(renderToStaticMarkup(<TapExtrasField {...props}/>)).toBe(renderToStaticMarkup(<TapExtrasField {...props} addButtonVariant="text"/>))
 }
})
it('カードの枠付き入口でも開く・スコアを出さない・外すを保つ',()=>{
 const onChange=vi.fn();render(<TapExtrasField name="案内" onChange={onChange} accountId={null} addButtonVariant="secondary"/>)
 const add=screen.getByRole('button',{name:'押されたときにあわせて行うことを足す'});expect(add.getAttribute('data-variant')).toBe('secondary');fireEvent.click(add)
 expect(screen.queryByText('スコアを足す')).toBeNull()
 expect(screen.queryByLabelText('案内の足すスコア')).toBeNull()
 expect(screen.getByText('タグを付ける')).toBeTruthy()
 fireEvent.click(screen.getByRole('button',{name:'案内の追加処理を外す'}));expect(onChange).toHaveBeenLastCalledWith({tagIds:[],scoreChange:null})
 expect(screen.getByRole('button',{name:'押されたときにあわせて行うことを足す'})).toBeTruthy()
})

it('入口の文言を指定しても開く・外すを保ち、未指定の入口には影響しない',()=>{
 render(<TapExtrasField name="クーポン" accountId={null} onChange={()=>{}} actionLabel="タグ"/>)
 fireEvent.click(screen.getByRole('button',{name:'タグを足す'}))
 expect(screen.queryByLabelText('クーポンの足すスコア')).toBeNull()
 expect(screen.getByRole('group',{name:'クーポンのタグ'})).toBeTruthy()
 expect(screen.queryByText('押されたときに、あわせて行うこと')).toBeNull()
 fireEvent.click(screen.getByRole('button',{name:'クーポンの追加処理を外す'}))
 expect(screen.getByRole('button',{name:'タグを足す'})).toBeTruthy()
 expect(screen.queryByRole('button',{name:'押されたときにあわせて行うことを足す'})).toBeNull()
})

it('共通の追加処理部品では新しくスコアを足せないが、保存済みのスコアだけ読む形で出して外せる',()=>{
 const tags=[{id:'t1',name:'VIP'}]

 const onField=vi.fn()
 const fieldView=render(<TapExtrasField name="案内" value={{tagIds:['t1'],scoreChange:-17}} tags={tags} onChange={onField} accountId={null}/>)
 expect(screen.queryByRole('spinbutton')).toBeNull()
 expect(screen.getByText('保存済みのスコア')).toBeTruthy()
 expect(screen.getByText('-17 点（新しく足せません）')).toBeTruthy()
 fireEvent.click(screen.getByRole('button',{name:'案内の保存済みスコアを外す'}))
 expect(onField).toHaveBeenLastCalledWith({tagIds:['t1'],scoreChange:null})
 fieldView.unmount()

 const onSide=vi.fn()
 const sideView=render(<TapSideEffects tags={tags} tagIds={['t1']} score={5} onChange={onSide}/>)
 expect(screen.queryByRole('spinbutton')).toBeNull()
 expect(screen.getByText('保存済みのスコア')).toBeTruthy()
 expect(screen.getByText('+5 点（新しく足せません）')).toBeTruthy()
 fireEvent.click(screen.getByRole('button',{name:'保存済みスコアを外す'}))
 expect(onSide).toHaveBeenLastCalledWith({tagIds:['t1'],scoreChange:null})
 sideView.unmount()

 const sideEmpty=render(<TapSideEffects tags={tags} tagIds={[]} score={null} onChange={()=>{}}/>)
 fireEvent.click(screen.getByRole('button',{name:/行うことを足す/}))
 expect(screen.queryByText('スコアを足す')).toBeNull()
 expect(screen.getByText('タグを付ける')).toBeTruthy()
 sideEmpty.unmount()

 const onChoice=vi.fn()
 render(<ChoiceExtrasRows name="選択肢1" value={{tagIds:['t1'],scoreChange:10}} tags={tags} onChange={onChoice}/>)
 expect(screen.queryByRole('spinbutton')).toBeNull()
 expect(screen.getByText('保存済みのスコア')).toBeTruthy()
 expect(screen.getByText('+10 点（新しく足せません）')).toBeTruthy()
 fireEvent.click(screen.getByRole('button',{name:/行うことを足す/}))
 expect(screen.queryByText('スコアを足す')).toBeNull()
 expect(screen.getByRole('menuitem',{name:'タグを付ける'})).toBeTruthy()
 fireEvent.click(screen.getByRole('button',{name:'選択肢1の保存済みスコアを外す'}))
 expect(onChoice).toHaveBeenLastCalledWith({tagIds:['t1'],scoreChange:null})
})
