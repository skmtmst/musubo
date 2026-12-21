// /booking の公開アプリと同じ文脈・部品・CSS。履歴だけ見本の中に閉じる。
import {createRoot} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import App from '../src/app.js';
import CustomerStyleScope from '../src/components/customer-style-scope.js';
import LiffLookScope from '../src/components/liff-look-scope.js';
import '../src/index.css';
export function mountConsultPreview(app:HTMLElement){
 createRoot(app).render(<MemoryRouter initialEntries={['/booking']}><LiffLookScope><CustomerStyleScope><App/></CustomerStyleScope></LiffLookScope></MemoryRouter>);
}
