const MONTHS_PER_LINE = 6;
const MONTHS_SHOWN = 24;
/** 返した分を差し引いた月。1行が紙の幅を越えないように分け、多い時は残りの数だけを書く。 */
function returnedMonthLines(months: string[]): string[] {
  const shown = months.slice(0, MONTHS_SHOWN);
  const lines: string[] = [];
  for (let at = 0; at < shown.length; at += MONTHS_PER_LINE) lines.push(`${at === 0 ? 'Returned for: ' : '  '}${shown.slice(at, at + MONTHS_PER_LINE).join(', ')}`);
  return months.length > shown.length ? [...lines, `  and ${months.length - shown.length} more months`] : lines;
}

export function simplePdf(snapshot: {
  affiliateCode: string; periodFrom: string; periodTo: string; totalAmount: number; currency: string;
  grossAmount?: number; deductionAmount?: number; returnedAmount?: number; returnedFrom?: string[]; exportedBy?: string; exportedAt?: string;
}): Uint8Array {
  const ascii = (value: string) => value.replace(/[^\x20-\x7E]/g, '?').replace(/[()\\]/g, '\\$&');
  const deduction = snapshot.deductionAmount ?? 0;
  const returned = snapshot.returnedAmount ?? 0;
  const lines = [
    'Affiliate payment statement',
    ...(snapshot.exportedBy && snapshot.exportedAt ? [`Exported by: ${ascii(snapshot.exportedBy)}`, `Exported at: ${ascii(snapshot.exportedAt)}`] : []),
    `Affiliate: ${ascii(snapshot.affiliateCode)}`,
    `Period: ${ascii(snapshot.periodFrom)} - ${ascii(snapshot.periodTo)}`,
    // 取消の差し引きか、差し引いた分を返す額があるときだけ内訳を分けて出す。
    ...(deduction > 0 || returned > 0 ? [`Gross: ${snapshot.currency} ${snapshot.grossAmount ?? snapshot.totalAmount + deduction - returned}`] : []),
    ...(deduction > 0 ? [`Adjustment: -${snapshot.currency} ${deduction}`] : []),
    ...(returned > 0 ? [`Adjustment returned: +${snapshot.currency} ${returned}`, ...returnedMonthLines(snapshot.returnedFrom ?? []).map(ascii)] : []),
    `Amount: ${snapshot.currency} ${snapshot.totalAmount}`,
  ];
  const stream = `BT /F1 14 Tf 72 760 Td ${lines.map((line, index) => `${index ? '0 -24 Td ' : ''}(${line}) Tj`).join(' ')} ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let document = '%PDF-1.4\n';
  const offsets = [0];
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(new TextEncoder().encode(document).byteLength);
    document += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xref = new TextEncoder().encode(document).byteLength;
  document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) document += `${String(offset).padStart(10, '0')} 00000 n \n`;
  document += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(document);
}
