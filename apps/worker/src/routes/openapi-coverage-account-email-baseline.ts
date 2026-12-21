/** 店メールの受信専用API。全経路に店IDを含める。 */
export const ACCOUNT_EMAIL_BASELINE = [
  'GET /api/account-email/{accountId}/connection',
  'POST /api/account-email/{accountId}/connection',
  'DELETE /api/account-email/{accountId}/connection',
  'POST /api/account-email/{accountId}/connection/verify',
  'GET /api/account-email/{accountId}/inbox',
  'GET /api/account-email/{accountId}/threads/{id}',
  'PATCH /api/account-email/{accountId}/threads/{id}/status',
  'POST /api/account-email/{accountId}/threads/{id}/read',
  'POST /api/account-email/{accountId}/read-all',
  'GET /api/account-email/{accountId}/attachments/{id}',
];
