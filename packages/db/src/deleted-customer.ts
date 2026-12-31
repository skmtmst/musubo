const DELETED_CUSTOMER_PREFIX = 'deleted-customer:';
/** 店ごとに共用する金融記録の付け替え先。個人の番号を含めない。 */
export const deletedCustomerId = (accountId: string): string => `${DELETED_CUSTOMER_PREFIX}${accountId}`;
export const isDeletedCustomerId = (id: string): boolean => id.startsWith(DELETED_CUSTOMER_PREFIX);
/** 内部の金融記録を顧客操作の対象にしない。aliasは製品コードの識別子だけを許す。 */
export function liveCustomerCondition(alias: string): string {
 if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('invalid_customer_alias');
 return `substr(${alias}.id,1,${DELETED_CUSTOMER_PREFIX.length}) <> '${DELETED_CUSTOMER_PREFIX}'`;
}
