// @vitest-environment happy-dom
import {afterEach,expect,test,vi} from 'vitest'
import {cleanup,fireEvent,render,screen} from '@testing-library/react'
import {useState} from 'react'
import {DEFAULT_CUSTOMER_LOOK,FORM_THEME_DEFAULT,type FormOptions} from '@line-crm/shared'
import {AppearanceTab} from './appearance-tab'
vi.mock('next/link',()=>({default:({children,...props}:React.ComponentProps<'a'>)=><a {...props}>{children}</a>}))
afterEach(cleanup)
function Editor({portable=false,readOnly=false}:{portable?:boolean;readOnly?:boolean}) {
 const [options,setOptions]=useState<FormOptions>({});return <AppearanceTab readOnly={readOnly} portable={portable} accountId={null} accountLook={{...DEFAULT_CUSTOMER_LOOK,preset:'natural'}} options={options} name="フォーム" nameError={null} description="" ogTitle="" ogDescription="" ogImageUrl="" onChangeOptions={patch=>setOptions(current=>({...current,...patch}))} onChangeName={()=>{}} onChangeDescription={()=>{}} onChangeOgTitle={()=>{}} onChangeOgDescription={()=>{}} onChangeOgImageUrl={()=>{}}/>
}
test('店に合わせる初期値・5型＋カスタム・カスタムだけ色の入力',()=>{
 render(<Editor/>);expect(screen.getByText('今：ナチュラル')).toBeTruthy();expect(screen.queryByRole('group',{name:'デザインの型'})).toBeNull();
 fireEvent.click(screen.getByRole('radio',{name:/このフォームだけ変更する/}));expect(screen.getAllByRole('radio')).toHaveLength(8);
  expect(screen.queryByText('おまかせで組む')).toBeNull();fireEvent.click(screen.getByRole('radio',{name:/^カスタム/}));expect(screen.getByText('おまかせで組む')).toBeTruthy();
 fireEvent.click(screen.getByRole('radio',{name:/モダン/}));expect(screen.queryByText('おまかせで組む')).toBeNull();
});
test('統括の初期値は配布先の店。固定すると優先の案内を示す',()=>{
 render(<Editor portable/>);expect(screen.getByRole('radio',{name:/配った先の店のデザインに合わせる/})).toBeTruthy();
 fireEvent.click(screen.getByRole('radio',{name:/色を決めて配る/}));expect(screen.getByText(/このフォームは色を固定して配ります/)).toBeTruthy();
});
test('閲覧だけの人には型・色の変更を出さない',()=>{render(<Editor readOnly/>);expect(screen.queryByRole('radio')).toBeNull()});

test('リンクの見え方の窓の「初期設定に戻す」はカードの見出し・説明・画像だけを戻し、色・書体・角の丸み・背景画像は変えない', () => {
  const onChangeOptionsSpy = vi.fn()
  function StatefulAppearance() {
    const [options, setOptions] = useState<FormOptions>({
      customerDesign: { mode: 'fixed', preset: 'custom' },
      theme: {
        ...FORM_THEME_DEFAULT,
        main: '#8b2635',
        fontFamily: 'serif',
        cornerRadius: 'round',
        backgroundImageUrl: 'https://example.test/bg.png',
      },
    })
    const [ogTitle, setOgTitle] = useState('春の見出し')
    const [ogDescription, setOgDescription] = useState('春の説明')
    const [ogImageUrl, setOgImageUrl] = useState('https://example.test/og.png')
    return (
      <AppearanceTab
        accountId="acc-1"
        accountLook={DEFAULT_CUSTOMER_LOOK}
        options={options}
        name="フォーム"
        nameError={null}
        description=""
        ogTitle={ogTitle}
        ogDescription={ogDescription}
        ogImageUrl={ogImageUrl}
        onChangeOptions={(patch) => {
          onChangeOptionsSpy(patch)
          setOptions((current) => ({ ...current, ...patch }))
        }}
        onChangeName={() => {}}
        onChangeDescription={() => {}}
        onChangeOgTitle={setOgTitle}
        onChangeOgDescription={setOgDescription}
        onChangeOgImageUrl={setOgImageUrl}
      />
    )
  }

  render(<StatefulAppearance />)
  fireEvent.click(screen.getByRole('button', { name: /リンクの見え方：見出し・説明・画像/ }))
  fireEvent.click(screen.getByRole('button', { name: '初期設定に戻す' }))

  expect((document.body.querySelector('#fe-og-title') as HTMLInputElement).value).toBe('')
  expect((document.body.querySelector('#fe-og-desc') as HTMLTextAreaElement).value).toBe('')
  expect(document.body.querySelector('img[alt="カードの画像"]')).toBeNull()

  fireEvent.click(screen.getAllByRole('button', { name: '閉じる' })[0]!)
  expect(screen.getByRole('button', { name: 'リンクの見え方：自動で作る' })).toBeTruthy()

  expect(onChangeOptionsSpy).not.toHaveBeenCalled()
  expect(screen.getByLabelText('書体').textContent).toContain('書体：明朝')
  expect(screen.getByLabelText('角の丸み').textContent).toContain('角の丸み：丸い')
  expect(screen.getByRole('button', { name: /^メイン（ボタン・見出し・選択中の枠）の色/ }).getAttribute('aria-label')?.toLowerCase()).toContain('#8b2635')
  expect(document.body.querySelector('img[alt="背景の画像"]')?.getAttribute('src')).toBe('https://example.test/bg.png')
})
