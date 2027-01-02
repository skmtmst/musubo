import { BOOKING_NOTICE_KINDS } from '@line-crm/shared';

const noticeAccountParameter = [{ name: 'account_id', in: 'query', required: true, schema: { type: 'string' } }];
const noticeTemplateIds = {
  type: 'object', additionalProperties: false,
  description: '未指定の種類はいつもの文面を使用する。通常予約の取消通知を新設するものではない。',
  properties: Object.fromEntries(BOOKING_NOTICE_KINDS.map(kind => [kind, { type: 'string', minLength: 1, maxLength: 200 }])),
};
const noticeReadResponses = {
  '200': { description: 'お知らせ設定（version、templates、unavailable、names、defaultPreviews、usesApprovedRestaurantFollowup）' },
  '400': { description: 'account_id が未指定' },
  '401': { description: '認証が必要' },
  '403': { description: '予約の閲覧権限がない、または他店' },
  '503': { description: '設定を取得できない' },
};

const hotelOmakaseResponse = {
  description: '「おまかせ」に使う部屋と、受け付けるかどうか',
  content: { 'application/json': { schema: { type: 'object', required: ['success', 'data'], properties: {
    success: { type: 'boolean', const: true },
    data: { type: ['object', 'null'], required: ['omakaseStaffId', 'enabled'], properties: {
      omakaseStaffId: { type: 'string' }, enabled: { type: 'boolean' },
    } },
  } } } },
};

// 実行時の副作用を混ぜず定義だけを置き、ハンドラは各機能の経路に保つ。
export const bookingSettingsPaths = {
  '/api/booking/admin/notice-templates': {
    get: {
      tags: ['Booking'], summary: '予約のお知らせのテンプレート設定と既定文の見本を取得',
      description: '既存の予約設定GETと同じ予約閲覧権限で取得する。設定がない場合はversion=0。取得で設定を作成しない。飲食店の承認済み来店フォローは対象外。',
      parameters: noticeAccountParameter, responses: noticeReadResponses,
    },
    put: {
      tags: ['Booking'], summary: '予約のお知らせのテンプレート設定を版付きで保存',
      description: 'booking.settings の編集権限が必要。同じ店の公開済み・未削除のテンプレートのみ。質問・クーポン・タップ後処理を伴う素材は拒否する。未指定の種類はいつもの文面へ戻す。',
      parameters: noticeAccountParameter,
      requestBody: { required: true, content: { 'application/json': { schema: {
        type: 'object', additionalProperties: false, required: ['expectedVersion', 'templates'],
        properties: { expectedVersion: { type: 'integer', minimum: 0 }, templates: noticeTemplateIds },
      } } } },
      responses: { ...noticeReadResponses,
        '400': { description: '版やテンプレートIDが不正、他店・下書き・削除済み、またはLINE送信に使えない素材' },
        '403': { description: 'booking.settings の編集権限がない、閲覧のみ、または他店' },
        '409': { description: 'version_conflict。最新の設定を読み直してから再編集する' },
        '503': { description: '設定を保存できない' },
      },
    },
  },
  '/api/booking/admin/notice-templates/candidates': {
    get: {
      tags: ['Booking'], summary: '予約のお知らせ用に同じ店の公開テンプレートとフォルダを取得',
      description: '予約閲覧権限で取得し、テンプレート管理権限は要求しない。data.templates は公開列の id/name/accountId/publishedVersion/folderId/messageType/messageContent/messageBubbles、data.folders は同じ店のテンプレートフォルダの id/name/color のみ。下書き・他店・削除済みの内容は返さない。選択時はvalidateで再検査する。',
      parameters: noticeAccountParameter,
      responses: { '200': { description: 'templates と folders' }, '400': { description: 'account_id が未指定' },
        '401': { description: '認証が必要' }, '403': { description: '予約の閲覧権限がない、または他店' },
        '500': { description: '候補を取得できない' } },
    },
  },
  '/api/booking/admin/notice-templates/validate': {
    post: {
      tags: ['Booking'], summary: '予約のお知らせ用テンプレートを選択前に検査',
      description: 'booking.settings の編集権限が必要。同じ店の公開済み・未削除の内容を検査し、LINE送信に使える本文の詳細だけを返す。設定は保存しない。',
      parameters: noticeAccountParameter,
      requestBody: { required: true, content: { 'application/json': { schema: {
        type: 'object', required: ['templateId'], properties: { templateId: { type: 'string' } },
      } } } },
      responses: { '200': { description: 'id/name/messageType/messageContent/messageBubbles の公開内容' },
        '400': { description: 'IDが不正、非公開・他店・削除済み、質問・タップ後処理、またはLINE形式が不正' },
        '401': { description: '認証が必要' }, '403': { description: 'booking.settings の編集権限がない、閲覧のみ、または他店' } },
    },
  },
  '/api/booking/admin/hotel-omakase-setting': {
    get: {
      tags: ['Booking'],
      summary: 'ホテルの「おまかせ」に使う部屋の設定を取得',
      description: '予約メニューの権限が必要。まだ設定していない店舗は data が null。Cache-Control: no-store。',
      parameters: noticeAccountParameter,
      responses: {
        '200': hotelOmakaseResponse,
        '400': { description: 'account_id が未指定' },
        '401': { description: '認証が必要' },
        '403': { description: '予約メニューの権限がない、または他店' },
        '409': { description: 'style_not_hotel。店舗の業種がホテルではない' },
      },
    },
    put: {
      tags: ['Booking'],
      summary: 'ホテルの「おまかせ」に使う部屋の設定を保存',
      description: '予約メニューの権限が必要。閲覧のみの担当者と代理ログイン中は保存できない。omakaseStaffId は同じ店舗の削除していない部屋、または「使わない」を表す __none__。保存すると予約設定の版が進む。',
      parameters: noticeAccountParameter,
      requestBody: { required: true, content: { 'application/json': { schema: {
        type: 'object', required: ['omakaseStaffId', 'enabled'],
        properties: { omakaseStaffId: { type: 'string', minLength: 1 }, enabled: { type: 'boolean' } },
      } } } },
      responses: {
        '200': hotelOmakaseResponse,
        '400': { description: 'account_id が未指定' },
        '401': { description: '認証が必要' },
        '403': { description: '予約メニューの権限がない、閲覧のみ、代理ログイン中、または他店' },
        '409': { description: 'style_not_hotel（ホテルではない）、unassigned_bookings_remaining（部屋が決まっていない予約が残っている）、setting_changed（保存の直前に条件が変わった）' },
        '422': { description: 'invalid_omakase_staff_id または invalid_enabled' },
      },
    },
  },
  // ── Booking settings  ────────────────────────────────────────
  '/api/booking/admin/settings': {
    get: {
      tags: ['Booking'],
      summary: '店舗共通の予約ルールを取得',
      description: '設定行がまだ無い店舗は、表示と初回保存に使う version=0 の既定値を返す。この取得ではDB行を作成しない。businessHoursConfigured=false の0行曜日は後方互換で営業時間制限なし、true の0行曜日は休業。',
      parameters: [
        { name: 'account_id', in: 'query', required: true, schema: { type: 'string' } },
      ],
      responses: {
        '200': { description: '店舗共通ルール、メニュー件数、営業時間、例外日' },
        '403': { description: 'このLINEアカウントを表示する権限がない' },
        '404': { description: 'LINEアカウントが存在しない' },
        '503': { description: '設定を取得できない' },
      },
    },
    put: {
      tags: ['Booking'],
      summary: '店舗共通の予約ルールを版付きで作成・更新',
      description: 'expectedVersion=0 は設定行が無い実在店舗だけに初回行を作る。既存行は版一致時だけ更新する。businessHoursを指定した場合は7曜日を原子的に置換し、0行曜日を休業として明示設定する。',
      parameters: [
        { name: 'account_id', in: 'query', required: true, schema: { type: 'string' } },
      ],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: [
                'expectedVersion', 'timeZone', 'bookingWindowDays',
                'cutoffMinutesBefore', 'cancelDeadlineMinutesBefore',
                'maxActiveBookingsPerFriend', 'approvalMode', 'holdMinutes',
                'slotGranularityMinutes',
              ],
              properties: {
                expectedVersion: { type: 'integer', minimum: 0 },
                timeZone: { type: 'string', minLength: 1, maxLength: 100 },
                bookingWindowDays: { type: 'integer', minimum: 1, maximum: 365 },
                cutoffMinutesBefore: { type: 'integer', minimum: 0, maximum: 43200 },
                cancelDeadlineMinutesBefore: { type: 'integer', minimum: 0, maximum: 43200 },
                maxActiveBookingsPerFriend: { type: 'integer', minimum: 1, maximum: 100 },
                approvalMode: { type: 'string', enum: ['automatic', 'manual'] },
                holdMinutes: { type: 'integer', minimum: 1, maximum: 1440 },
                slotGranularityMinutes: { type: 'integer', enum: [5, 10, 15, 30, 60] },
                businessHours: {
                  type: 'array', minItems: 7, maxItems: 7,
                  description: 'weekday 0（日曜）〜6（土曜）を各1回。空のintervalsは休業。24:00と日またぎは不可。',
                  items: {
                    type: 'object',
                    required: ['weekday', 'intervals'],
                    properties: {
                      weekday: { type: 'integer', minimum: 0, maximum: 6 },
                      intervals: {
                        type: 'array', maxItems: 8,
                        items: {
                          type: 'object', required: ['start', 'end', 'capacity'],
                          properties: {
                            start: { type: 'string', pattern: '^(?:[01]\\d|2[0-3]):[0-5]\\d$' },
                            end: { type: 'string', pattern: '^(?:[01]\\d|2[0-3]):[0-5]\\d$' },
                            capacity: { type: 'integer', minimum: 1, maximum: 1000 },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      responses: {
        '200': { description: 'Updated' },
        '201': { description: 'Created' },
        '400': { description: 'Invalid request' },
        '403': { description: 'Owner or admin role required, or account is outside access scope' },
        '404': { description: 'LINE account not found' },
        '409': { description: 'Version conflict' },
        '503': { description: 'Settings unavailable' },
      },
    },
  },
  '/api/booking/admin/exceptions/{id}': {
    delete: {
      tags: ['Booking'],
      summary: '予約の例外日（休業日・臨時営業）を版付きで削除',
      description: '消す直前の版を expectedVersion で確認し、先に別の変更が入っていたら409で止める。別アカウントのIDは404として隠す。',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'account_id', in: 'query', required: true, schema: { type: 'string' } },
      ],
      requestBody: { required: true, content: { 'application/json': { schema: {
        type: 'object', additionalProperties: false, required: ['expectedVersion'],
        properties: { expectedVersion: { type: 'integer', minimum: 1 } },
      } } } },
      responses: {
        '200': { description: 'Deleted' },
        '400': { description: 'Invalid request' },
        '403': { description: 'Owner or admin role required, or account is outside access scope' },
        '404': { description: '例外日が存在しない' },
        '409': { description: '版競合' },
        '503': { description: '例外日を削除できない' },
      },
    },
  },
  '/api/booking/admin/resources': {
    get: {
      tags: ['Booking'], summary: '予約設備を利用状況と版付きで一覧取得',
      parameters: [{ name: 'account_id', in: 'query', required: true, schema: { type: 'string' } }],
      responses: {
        '200': { description: '設備、版、更新日時、メニュー・予約・例外日の参照件数' },
        '403': { description: 'このLINEアカウントを表示する権限がない' },
        '503': { description: '設備を取得できない' },
      },
    },
    post: {
      tags: ['Booking'], summary: '予約設備を作成',
      parameters: [{ name: 'account_id', in: 'query', required: true, schema: { type: 'string' } }],
      requestBody: { required: true, content: { 'application/json': { schema: {
        type: 'object', additionalProperties: false, required: ['name', 'type', 'capacity'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 100 },
          type: { type: 'string', minLength: 1, maxLength: 50 },
          capacity: { type: 'integer', minimum: 1, maximum: 1000 },
          isActive: { type: 'boolean', default: true },
        },
      } } } },
      responses: {
        '201': { description: '作成済み設備' }, '400': { description: 'Invalid request' },
        '403': { description: 'Owner or admin role required, or account is outside access scope' },
        '503': { description: '設備を作成できない' },
      },
    },
  },
  '/api/booking/admin/resources/{id}': {
    patch: {
      tags: ['Booking'], summary: '予約設備を版付きで変更・停止・再開',
      description: '稼働中の設備は、将来予約の最大同時使用量またはメニュー割当の必要数を下回るcapacityへ縮小できない。メニュー割当が競合する場合は、先にメニュー側の設備割当を変更する。停止は既存予約を残して新規受付だけを閉じる。',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'account_id', in: 'query', required: true, schema: { type: 'string' } },
      ],
      requestBody: { required: true, content: { 'application/json': { schema: {
        type: 'object', additionalProperties: false, required: ['expectedVersion'],
        anyOf: [
          { required: ['name'] },
          { required: ['type'] },
          { required: ['capacity'] },
          { required: ['isActive'] },
        ],
        properties: {
          expectedVersion: { type: 'integer', minimum: 1 },
          name: { type: 'string', minLength: 1, maxLength: 100 },
          type: { type: 'string', minLength: 1, maxLength: 50 },
          capacity: { type: 'integer', minimum: 1, maximum: 1000 },
          isActive: { type: 'boolean' },
        },
      } } } },
      responses: {
        '200': { description: '変更済み設備' }, '400': { description: 'Invalid request' },
        '403': { description: 'Owner or admin role required, or account is outside access scope' },
        '404': { description: '設備が存在しない' },
        '409': { description: '版競合、予約使用量を下回る縮小、またはメニュー割当の必要数を下回る縮小（先にメニュー割当を変更）' },
        '503': { description: '設備を変更できない' },
      },
    },
    delete: {
      tags: ['Booking'], summary: '未参照の予約設備を版付きで削除',
      description: 'メニュー、予約時点の消費snapshot、資源例外日から参照中なら削除せず、停止を案内する。',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'account_id', in: 'query', required: true, schema: { type: 'string' } },
      ],
      requestBody: { required: true, content: { 'application/json': { schema: {
        type: 'object', additionalProperties: false, required: ['expectedVersion'],
        properties: { expectedVersion: { type: 'integer', minimum: 1 } },
      } } } },
      responses: {
        '200': { description: 'Deleted' }, '400': { description: 'Invalid request' },
        '403': { description: 'Owner or admin role required, or account is outside access scope' },
        '404': { description: '設備が存在しない' },
        '409': { description: '版競合または参照中' },
        '503': { description: '設備を削除できない' },
      },
    },
  },
  '/api/booking/admin/menus/{id}/resources': {
    put: {
      tags: ['Booking'], summary: '予約メニューへ必要な設備と数量を版付きで一括割当',
      description: '割当全体を原子的に置換する。停止中・別アカウント・不存在の設備は同じエラーで拒否し、既存予約の設備snapshotは変更しない。',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'account_id', in: 'query', required: true, schema: { type: 'string' } },
      ],
      requestBody: { required: true, content: { 'application/json': { schema: {
        type: 'object', additionalProperties: false, required: ['expectedVersion', 'resources'],
        properties: {
          expectedVersion: { type: 'integer', minimum: 1 },
          resources: {
            type: 'array', maxItems: 30, uniqueItems: true,
            items: {
              type: 'object', additionalProperties: false, required: ['resourceId', 'quantity'],
              properties: {
                resourceId: { type: 'string', minLength: 1 },
                quantity: { type: 'integer', minimum: 1, maximum: 1000 },
              },
            },
          },
        },
      } } } },
      responses: {
        '200': { description: '更新後のメニュー版と、この保存で確定した割当' },
        '400': { description: '入力不備、または設備を利用できない' },
        '403': { description: 'Owner or admin role required, or account is outside access scope' },
        '404': { description: '対象アカウントにメニューが存在しない' },
        '409': { description: 'メニュー版が更新済み' },
        '503': { description: '設備割当を保存できない' },
      },
    },
  },
  // ── Booking menu versions / snapshots (T: 予約の設定の版と予約の写し) ──
  '/api/booking/admin/menus/{id}/versions': {
    get: {
      tags: ['Booking'], summary: '予約メニューの版の履歴',
      description: '保存するたびに増える版を新しい順に返す。いちばん新しい版だけ status が in_use。過去の版は変えない。',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'account_id', in: 'query', required: true, schema: { type: 'string' } },
      ],
      responses: {
        '200': { description: '版の一覧（版番号・見出し・札・ひとこと・中身の行）' },
        '400': { description: 'account_id 未指定' },
        '404': { description: '対象アカウントにメニューが存在しない' },
      },
    },
  },
  '/api/booking/admin/menus/{id}/versions/{version}': {
    get: {
      tags: ['Booking'], summary: '予約メニューの指定版の中身',
      description: '比べる画面に行の一覧で返す。',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'version', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        { name: 'account_id', in: 'query', required: true, schema: { type: 'string' } },
      ],
      responses: {
        '200': { description: '指定版の中身（版番号・見出し・札・ひとこと・中身の行）' },
        '400': { description: 'account_id 未指定' },
        '404': { description: '対象アカウントにメニューまたは版が存在しない' },
      },
    },
  },
  '/api/booking/admin/menus/{id}/versions/{version}/revert': {
    post: {
      tags: ['Booking'], summary: '予約メニューを指定版に戻す',
      description: '昔の版は変えず、その中身で新しい版を作る。読み直さずに送った古い版は 409 で止める。',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'version', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        { name: 'account_id', in: 'query', required: true, schema: { type: 'string' } },
      ],
      requestBody: { required: true, content: { 'application/json': { schema: {
        type: 'object', additionalProperties: false, required: ['expectedVersion'],
        properties: { expectedVersion: { type: 'integer', minimum: 1 } },
      } } } },
      responses: {
        '200': { description: '新しい版の番号' },
        '400': { description: 'expectedVersion の不足または形式不正' },
        '403': { description: 'メニューを保存する権限がない' },
        '404': { description: '対象アカウントにメニューまたは版が存在しない' },
        '409': { description: 'メニュー版が更新済み' },
      },
    },
  },
  '/api/booking/admin/availability-check': {
    get: {
      tags: ['Booking'],
      summary: '指定した日時に予約を受けられるかと、受けられない場合の理由を確認',
      description: '予約設定画面の「この日時はなぜ取れないか」用。読み取り専用で予約は作らない。判定は実際の空き枠計算と同じ入力・同じ手順を使い、受けられない場合は理由コード（勤務外・休業日・所要時間超過・既存予約との重複・外部カレンダーの予定・定員・設備不足など）を返す。他担当の非公開予定の件名・相手など詳細は含めない。',
      parameters: [
        { name: 'account_id', in: 'query', required: true, schema: { type: 'string' } },
        { name: 'menu_id', in: 'query', required: true, schema: { type: 'string' } },
        { name: 'staff_id', in: 'query', required: false, schema: { type: 'string' } },
        { name: 'date', in: 'query', required: true, schema: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } },
        { name: 'time', in: 'query', required: true, schema: { type: 'string', pattern: '^\\d{2}:\\d{2}$' } },
      ],
      responses: {
        '200': { description: 'bookable（受けられるか）、reasons（理由コードの一覧）、per_staff（担当ごとの可否・残数・理由）' },
        '400': { description: 'account_id・menu_id・date・time の不足または形式不正' },
        '403': { description: 'このLINEアカウントを表示する権限がない' },
      },
    },
  },
};
