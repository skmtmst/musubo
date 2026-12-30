import { describe, expect, it } from 'vitest';
import { simplePdf } from './affiliate-statement-pdf.js';

const text = (over: Partial<Parameters<typeof simplePdf>[0]>) => new TextDecoder().decode(simplePdf({
  affiliateCode: 'tanaka', periodFrom: '2026-10-01', periodTo: '2026-10-31', totalAmount: 1000, currency: 'JPY', ...over,
}));

describe('支払明細の金額の行', () => {
  it('返す額を、差し引いた月と一緒に分けて出す', () => {
    const pdf = text({ totalAmount: 1200, grossAmount: 1000, deductionAmount: 100, returnedAmount: 300, returnedFrom: ['2026-08', '2026-09'] });
    for (const line of ['Gross: JPY 1000', 'Adjustment: -JPY 100', 'Adjustment returned: +JPY 300', 'Returned for: 2026-08, 2026-09', 'Amount: JPY 1200']) expect(pdf).toContain(`(${line})`);
  });
  /** Helvetica 14pt の幅（紙の幅から左右の余白を引くと468）。月の行に出る字だけ。 */
  const width = (line: string) => [...line].reduce((sum, char) => sum + (/[0-9]/.test(char) ? 7.78 : /[-]/.test(char) ? 4.67 : /[, .:]/.test(char) ? 3.9 : 8.5), 0);
  it.each([[12, 2, null], [24, 4, null], [30, 4, '  and 6 more months']])('差し引いた月が%iか月でも、額と月が紙からはみ出さない', (count, monthLines, rest) => {
    const returnedFrom = Array.from({ length: count }, (_, at) => `${2024 + Math.floor(at / 12)}-${String(at % 12 + 1).padStart(2, '0')}`);
    const pdf = text({ totalAmount: 9_999_999_999, grossAmount: 0, returnedAmount: 9_999_999_999, returnedFrom });
    const lines = [...pdf.matchAll(/\(([^()]*)\) Tj/g)].map((match) => match[1]!);
    expect(lines).toContain('Adjustment returned: +JPY 9999999999');
    expect(lines.filter((line) => /\d{4}-\d{2}(,|$)/.test(line) && !line.startsWith('Period'))).toHaveLength(monthLines);
    for (const month of returnedFrom.slice(0, 24)) expect(lines.some((line) => line.includes(month))).toBe(true);
    expect(lines.filter((line) => line.includes('more months'))).toEqual(rest ? [rest] : []);
    for (const line of lines) expect(width(line)).toBeLessThan(468);
    expect(lines.length * 24).toBeLessThan(700);
  });
  it('返す額が無い明細は、内訳を増やさない', () => {
    expect(text({ grossAmount: 1000, deductionAmount: 0 })).not.toMatch(/Gross|Adjustment/);
    expect(text({ totalAmount: 700, grossAmount: 1000, deductionAmount: 300 })).not.toContain('returned');
  });
});
it('登録名を日本語の文字として記録し、名前をPDFの命令にしない',()=>{
 const pdf=text({affiliateName:'坂本(株)',statementId:'statement-1',issuedAt:'2026-12-30'});
 expect(pdf).toContain('<5742672c0028682a0029> Tj');
 expect(pdf).toContain('UniJIS-UTF16-H');
 expect(pdf).toContain('(Statement: statement-1)');
 expect(pdf).toContain('(Issued at: 2026-12-30)');
});
