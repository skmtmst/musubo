import { describe, expect, it } from 'vitest';
import { simplePdf } from './affiliate-statement-pdf.js';

const text = (over: Partial<Parameters<typeof simplePdf>[0]>) => new TextDecoder().decode(simplePdf({
  affiliateCode: 'tanaka', periodFrom: '2026-10-01', periodTo: '2026-10-31', totalAmount: 1000, currency: 'JPY', ...over,
}));

describe('支払明細の金額の行', () => {
  it('返す額を、差し引いた月と一緒に分けて出す', () => {
    const pdf = text({ totalAmount: 1200, grossAmount: 1000, deductionAmount: 100, returnedAmount: 300, returnedFrom: ['2026-08', '2026-09'] });
    for (const line of ['Gross: JPY 1000', 'Adjustment: -JPY 100', 'Adjustment returned for 2026-08, 2026-09: +JPY 300', 'Amount: JPY 1200']) expect(pdf).toContain(`(${line})`);
  });
  it('返す額が無い明細は、内訳を増やさない', () => {
    expect(text({ grossAmount: 1000, deductionAmount: 0 })).not.toMatch(/Gross|Adjustment/);
    expect(text({ totalAmount: 700, grossAmount: 1000, deductionAmount: 300 })).not.toContain('returned');
  });
});
