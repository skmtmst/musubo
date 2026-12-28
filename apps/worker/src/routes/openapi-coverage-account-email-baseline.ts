/** 店メールのAPI。全経路に店IDを含める。 */
export const ACCOUNT_EMAIL_BASELINE = [
  'GET /api/account-email/{accountId}/connection',
  'POST /api/account-email/{accountId}/connection',
  'DELETE /api/account-email/{accountId}/connection',
  'POST /api/account-email/{accountId}/connection/login',
  'POST /api/account-email/{accountId}/connection/verify',
  'GET /api/account-email/{accountId}/inbox',
  'GET /api/account-email/{accountId}/threads/{id}',
  'POST /api/account-email/{accountId}/threads/{id}/replies',
  'PATCH /api/account-email/{accountId}/threads/{id}/status',
  'POST /api/account-email/{accountId}/threads/{id}/read',
  'POST /api/account-email/{accountId}/read-all',
  'GET /api/account-email/{accountId}/attachments/{id}',
  'GET /api/account-email/{accountId}/attachments/{id}/view',
];
