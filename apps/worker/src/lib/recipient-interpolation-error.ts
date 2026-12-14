/** 値や顧客本文を含めず、参照した項目と解決できない理由だけを返す。 */
export class RecipientInterpolationError extends Error {
  constructor(readonly failures:ReadonlyArray<{token:string;reason:string}>) {
    super('recipient_interpolation_unresolved');this.name='RecipientInterpolationError';
  }
}
