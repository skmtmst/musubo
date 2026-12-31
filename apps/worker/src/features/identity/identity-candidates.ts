import { mileageSnapshotSql, recordMileageBefore, prepareMileageUndo, mileageUndoMessage } from './identity-mileage-undo.js';
import { mileageIdentityTransferStatements, settleOpenShortfalls } from '@line-crm/db';
import { containsText } from '@line-crm/db/src/text-search.js';
import { sqlIdSet } from '@line-crm/db/id-queries';
import type {
  DecideIdentityCandidateRequest,
  IdentityCandidateDetail,
  IdentityCandidateEvidence,
  IdentityCandidateImpactMetric,
  IdentityCandidateKind,
  IdentityCandidateList,
  IdentityCandidateListItem,
  IdentityCandidateStatus,
  IdentityCandidateSubject,
  IdentityConfidenceLabel,
  IdentityReprocessMode,
} from '@line-crm/shared';
import { resolveFriendProfileSelections } from '../friends/friend-profile-candidates/index.js';

type CandidateRow = {
  id: string;
  tenant_id: string;
  kind: IdentityCandidateKind;
  status: IdentityCandidateStatus;
  version: number;
  confidence_score: number;
  detector_version: string;
  left_subject_kind: 'friend' | 'ec_event';
  left_subject_id: string;
  left_line_account_id: string;
  left_shop_key: string | null;
  left_snapshot_json: string;
  right_subject_kind: 'friend';
  right_subject_id: string;
  right_line_account_id: string;
  right_shop_key: string | null;
  right_snapshot_json: string;
  source_key: string | null;
  external_customer_id: string | null;
  evidence_fingerprint: string;
  evidence_json: string;
  impact_json: string;
  detected_at: string;
  reviewed_at: string | null;
};

type DecisionRow = {
  id: string;
  from_status: IdentityCandidateStatus;
  to_status: IdentityCandidateStatus;
  actor_name: string;
  reason: string;
  decided_at: string;
  reprocess_scope_json: string | null;
};

export type IdentityCandidateDraft = {
  id?: string;
  tenantId: string;
  kind: IdentityCandidateKind;
  confidenceScore: number;
  detectorVersion: string;
  left: IdentityCandidateSubject;
  right: IdentityCandidateSubject & { kind: 'friend' };
  evidence: IdentityCandidateEvidence[];
  impact: IdentityCandidateImpactMetric[];
  detectedAt: string;
  sourceKey?: string;
  externalCustomerId?: string;
};

export type IdentityActor = { id: string; name: string; tenantId: string };

export class IdentityCandidateError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409 | 422,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const DECIDABLE = new Set<IdentityCandidateStatus>(['pending', 'deferred', 'invalidated']);
const REPROCESS_MODES = new Set<IdentityReprocessMode>([
  'future_only',
  'analytics_snapshot',
  'non_delivery_actions',
]);

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function confidenceLabel(score: number): IdentityConfidenceLabel {
  if (score >= 90) return 'very_high';
  if (score >= 75) return 'high';
  if (score >= 50) return 'medium';
  return 'low';
}

function isoNow(): string {
  return new Date().toISOString();
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function canonicalDraft(draft: IdentityCandidateDraft): IdentityCandidateDraft {
  if (draft.kind !== 'friend_duplicate' || draft.left.id < draft.right.id) return draft;
  return {
    ...draft,
    left: { ...draft.right, kind: 'friend' },
    right: { ...draft.left, kind: 'friend' },
  };
}

const MASK_MARKER = /[*\u2022\u25cf\u2026]/;
const RAW_EMAIL = /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/i;
const RAW_PHONE = /(?:\+?\d[\s().-]*){10,15}/;
const SENSITIVE_LABEL = /(e-?mail|mail|\u30e1\u30fc\u30eb|phone|tel|\u96fb\u8a71)/i;

function containsRawSensitiveValue(label: string, preview: string | null): boolean {
  if (!preview) return false;
  if (RAW_EMAIL.test(preview) && !MASK_MARKER.test(preview)) return true;
  if (RAW_PHONE.test(preview) && !MASK_MARKER.test(preview)) return true;
  if (!SENSITIVE_LABEL.test(label)) return false;
  const digits = preview.replace(/\D/g, '');
  return digits.length >= 7 && !MASK_MARKER.test(preview);
}

function assertMaskedDraft(draft: IdentityCandidateDraft): void {
  for (const subject of [draft.left, draft.right]) {
    if (containsRawSensitiveValue('detail', subject.detail)) {
      throw new IdentityCandidateError(422, 'UNMASKED_IDENTITY_VALUE', '\u30e1\u30fc\u30eb\u30a2\u30c9\u30ec\u30b9\u3084\u96fb\u8a71\u756a\u53f7\u306f\u30de\u30b9\u30af\u3057\u3066\u304f\u3060\u3055\u3044');
    }
    for (const attribute of subject.attributes) {
      if (containsRawSensitiveValue(attribute.label, attribute.valuePreview)) {
        throw new IdentityCandidateError(422, 'UNMASKED_IDENTITY_VALUE', '\u30e1\u30fc\u30eb\u30a2\u30c9\u30ec\u30b9\u3084\u96fb\u8a71\u756a\u53f7\u306f\u30de\u30b9\u30af\u3057\u3066\u304f\u3060\u3055\u3044');
      }
    }
  }
  for (const evidence of draft.evidence) {
    if (containsRawSensitiveValue(`${evidence.key} ${evidence.label}`, evidence.valuePreview)) {
      throw new IdentityCandidateError(422, 'UNMASKED_IDENTITY_VALUE', '\u30e1\u30fc\u30eb\u30a2\u30c9\u30ec\u30b9\u3084\u96fb\u8a71\u756a\u53f7\u306f\u30de\u30b9\u30af\u3057\u3066\u304f\u3060\u3055\u3044');
    }
  }
}

async function assertLineAccountTenant(
  db: D1Database,
  tenantId: string,
  lineAccountId: string | null,
): Promise<void> {
  if (!lineAccountId) {
    throw new IdentityCandidateError(422, 'ACCOUNT_REQUIRED', 'LINEアカウントが確定していません');
  }
  const account = await db.prepare(
    `SELECT id FROM line_accounts
      WHERE id = ? AND COALESCE(tenant_id, '00000000-0000-4000-8000-000000000001') = ?`,
  ).bind(lineAccountId, tenantId).first<{ id: string }>();
  if (!account) {
    throw new IdentityCandidateError(403, 'ACCOUNT_SCOPE_MISMATCH', '別の統括の候補は扱えません');
  }
}

async function assertFriendScope(
  db: D1Database,
  tenantId: string,
  friendId: string,
  expectedAccountId: string | null,
): Promise<void> {
  const friend = await db.prepare(
    `SELECT f.id, f.line_account_id
       FROM friends f
       JOIN line_accounts la ON la.id = f.line_account_id
      WHERE f.id = ?
        AND COALESCE(la.tenant_id, '00000000-0000-4000-8000-000000000001') = ?`,
  ).bind(friendId, tenantId).first<{ id: string; line_account_id: string }>();
  if (!friend || friend.line_account_id !== expectedAccountId) {
    throw new IdentityCandidateError(403, 'FRIEND_SCOPE_MISMATCH', '候補の友だちの所属を確認できません');
  }
}

/**
 * 候補検出器が使う追記口。公開HTTP APIにはせず、検出元が安全なマスク済み
 * snapshotと根拠を渡す。根拠が変わった組は同じcandidate IDのまま再確認へ戻す。
 */
export async function upsertIdentityCandidate(
  db: D1Database,
  rawDraft: IdentityCandidateDraft,
): Promise<string> {
  const draft = canonicalDraft(rawDraft);
  if (!Number.isInteger(draft.confidenceScore) || draft.confidenceScore < 0 || draft.confidenceScore > 100) {
    throw new IdentityCandidateError(422, 'INVALID_CONFIDENCE', '確からしさは0から100で指定してください');
  }
  if (draft.evidence.length === 0) {
    throw new IdentityCandidateError(422, 'EVIDENCE_REQUIRED', '根拠の無い候補は作れません');
  }
  assertMaskedDraft(draft);
  await assertLineAccountTenant(db, draft.tenantId, draft.left.lineAccountId);
  await assertLineAccountTenant(db, draft.tenantId, draft.right.lineAccountId);
  await assertFriendScope(db, draft.tenantId, draft.right.id, draft.right.lineAccountId);
  if (draft.kind === 'friend_duplicate') {
    if (draft.left.kind !== 'friend') {
      throw new IdentityCandidateError(422, 'INVALID_SUBJECT_PAIR', '友だち同士の候補ではありません');
    }
    await assertFriendScope(db, draft.tenantId, draft.left.id, draft.left.lineAccountId);
  } else {
    if (draft.left.kind !== 'ec_event' || !draft.left.shopKey || !draft.sourceKey || !draft.externalCustomerId) {
      throw new IdentityCandidateError(422, 'EC_SCOPE_REQUIRED', 'ECの接続元・店舗・会員を確定してください');
    }
    if (draft.left.lineAccountId !== draft.right.lineAccountId) {
      throw new IdentityCandidateError(422, 'EC_ACCOUNT_MISMATCH', '別のLINEアカウントへ自動で結び付けられません');
    }
    const event = await db.prepare(
      'SELECT id, source, customer_id, line_account_id FROM ec_events WHERE id = ?',
    ).bind(draft.left.id).first<{
      id: string;
      source: string;
      customer_id: string | null;
      line_account_id: string | null;
    }>();
    if (
      !event
      || event.source !== draft.sourceKey
      || event.customer_id !== draft.externalCustomerId
      || event.line_account_id !== draft.left.lineAccountId
    ) {
      throw new IdentityCandidateError(422, 'EC_EVENT_MISMATCH', 'ECのできごとと会員情報が一致しません');
    }
  }

  const fingerprint = await sha256(JSON.stringify(draft.evidence));
  const existing = await db.prepare(
    `SELECT id, status, version, evidence_fingerprint
       FROM identity_candidates
      WHERE tenant_id = ? AND kind = ?
        AND left_subject_kind = ? AND left_subject_id = ?
        AND right_subject_kind = 'friend' AND right_subject_id = ?`,
  ).bind(draft.tenantId, draft.kind, draft.left.kind, draft.left.id, draft.right.id)
    .first<{ id: string; status: IdentityCandidateStatus; version: number; evidence_fingerprint: string }>();
  const now = isoNow();
  if (!existing) {
    const id = draft.id ?? crypto.randomUUID();
    await db.prepare(
      `INSERT INTO identity_candidates (
        id, tenant_id, kind, status, version, confidence_score, detector_version,
        left_subject_kind, left_subject_id, left_line_account_id, left_shop_key, left_snapshot_json,
        right_subject_kind, right_subject_id, right_line_account_id, right_shop_key, right_snapshot_json,
        source_key, external_customer_id, evidence_fingerprint, evidence_json, impact_json,
        detected_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'pending', 1, ?, ?, ?, ?, ?, ?, ?, 'friend', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id, draft.tenantId, draft.kind, draft.confidenceScore, draft.detectorVersion,
      draft.left.kind, draft.left.id, draft.left.lineAccountId, draft.left.shopKey,
      JSON.stringify(draft.left), draft.right.id, draft.right.lineAccountId, draft.right.shopKey,
      JSON.stringify(draft.right), draft.sourceKey ?? null, draft.externalCustomerId ?? null,
      fingerprint, JSON.stringify(draft.evidence), JSON.stringify(draft.impact),
      draft.detectedAt, now, now,
    ).run();
    return id;
  }

  if (existing.evidence_fingerprint === fingerprint) {
    await db.prepare(
      `UPDATE identity_candidates
          SET confidence_score = ?, detector_version = ?, left_snapshot_json = ?,
              right_snapshot_json = ?, impact_json = ?, detected_at = ?, updated_at = ?
        WHERE id = ? AND tenant_id = ?`,
    ).bind(
      draft.confidenceScore, draft.detectorVersion, JSON.stringify(draft.left),
      JSON.stringify(draft.right), JSON.stringify(draft.impact), draft.detectedAt, now,
      existing.id, draft.tenantId,
    ).run();
    return existing.id;
  }

  const nextVersion = existing.version + 1;
  await db.batch([
    db.prepare(
      `INSERT INTO identity_candidate_decisions (
        id, candidate_id, candidate_version, from_status, to_status, actor_staff_id,
        actor_name, reason, evidence_fingerprint, impact_snapshot_json, decided_at
      ) VALUES (?, ?, ?, ?, 'invalidated', NULL, 'システム', ?, ?, ?, ?)`,
    ).bind(
      crypto.randomUUID(), existing.id, nextVersion, existing.status,
      '根拠が変わったため、もう一度確認してください', fingerprint,
      JSON.stringify(draft.impact), now,
    ),
    db.prepare(
      `UPDATE identity_candidates
          SET status = 'invalidated', version = ?, confidence_score = ?, detector_version = ?,
              left_snapshot_json = ?, right_snapshot_json = ?, evidence_fingerprint = ?,
              evidence_json = ?, impact_json = ?, detected_at = ?, reviewed_by = NULL,
              reviewed_at = NULL, reason = NULL, updated_at = ?
        WHERE id = ? AND tenant_id = ? AND version = ?`,
    ).bind(
      nextVersion, draft.confidenceScore, draft.detectorVersion,
      JSON.stringify(draft.left), JSON.stringify(draft.right), fingerprint,
      JSON.stringify(draft.evidence), JSON.stringify(draft.impact), draft.detectedAt, now,
      existing.id, draft.tenantId, existing.version,
    ),
  ]);
  return existing.id;
}

async function findRow(db: D1Database, tenantId: string, id: string): Promise<CandidateRow> {
  const row = await db.prepare(
    'SELECT * FROM identity_candidates WHERE id = ? AND tenant_id = ?',
  ).bind(id, tenantId).first<CandidateRow>();
  if (!row) throw new IdentityCandidateError(404, 'CANDIDATE_NOT_FOUND', '候補が見つかりません');
  return row;
}

async function hasActiveLink(db: D1Database, row: CandidateRow): Promise<boolean> {
  const table = row.kind === 'friend_duplicate' ? 'friend_identity_links' : 'ec_identity_links';
  const found = await db.prepare(
    `SELECT 1 AS found FROM ${table} WHERE candidate_id = ? AND unlinked_at IS NULL LIMIT 1`,
  ).bind(row.id).first<{ found: number }>();
  return Boolean(found);
}

function listItem(row: CandidateRow): IdentityCandidateListItem {
  const evidence = parseJson<IdentityCandidateEvidence[]>(row.evidence_json, []);
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    version: row.version,
    confidence: { score: row.confidence_score, label: confidenceLabel(row.confidence_score) },
    left: parseJson<IdentityCandidateSubject>(row.left_snapshot_json, {
      kind: row.left_subject_kind, id: row.left_subject_id, label: '表示できません', detail: null,
      lineAccountId: row.left_line_account_id, lineAccountName: null,
      shopKey: row.left_shop_key, attributes: [],
    }),
    right: parseJson<IdentityCandidateSubject>(row.right_snapshot_json, {
      kind: 'friend', id: row.right_subject_id, label: '表示できません', detail: null,
      lineAccountId: row.right_line_account_id, lineAccountName: null,
      shopKey: row.right_shop_key, attributes: [],
    }),
    evidenceSummary: evidence.map((item) => item.label),
    detectedAt: row.detected_at,
    reviewedAt: row.reviewed_at,
  };
}

/**
 * 候補の名前・一致した根拠をサーバー側で絞る。
 * 取得済みの先頭ページだけを画面内検索すると、51件目以降にしか
 * 無い名前へ辿れない。スナップショットの label と根拠の label を対象にする。
 */
export async function listIdentityCandidates(
  db: D1Database,
  input: {
    tenantId: string;
    kind: IdentityCandidateKind;
    /** 'all' は状態で絞らない（画面の「すべて」）。 */
    status: IdentityCandidateStatus | 'all';
    allowedAccountIds: string[];
    limit: number;
    offset: number;
    q?: string;
  },
): Promise<IdentityCandidateList> {
  if (input.allowedAccountIds.length === 0) {
    return {
      items: [], total: 0, limit: input.limit, offset: input.offset,
      statusCounts: {}, lowConfidenceCount: 0,
    };
  }
  const placeholders = sqlIdSet(input.allowedAccountIds).sql;
  const scopeSql = `left_line_account_id IN (${placeholders}) AND right_line_account_id IN (${placeholders})`;
  const baseBindings = [
    input.tenantId, input.kind,
    ...sqlIdSet(input.allowedAccountIds).binds, ...sqlIdSet(input.allowedAccountIds).binds,
  ];
  const baseWhere = `tenant_id = ? AND kind = ? AND ${scopeSql}`;

  const needle = input.q?.trim() ?? '';
  const searchSql = needle
    ? ` AND (
        ${containsText("json_extract(left_snapshot_json, '$.label')")}
        OR ${containsText("json_extract(right_snapshot_json, '$.label')")}
        OR EXISTS (
          SELECT 1 FROM json_each(identity_candidates.evidence_json) je
          WHERE ${containsText("json_extract(je.value, '$.label')")}
        )
      )`
    : '';
  const searchBindings = needle ? [needle, needle, needle] : [];

  const statusSql = input.status === 'all' ? '' : ' AND status = ?';
  const statusBindings = input.status === 'all' ? [] : [input.status];

  const [rows, count, countRows] = await Promise.all([
    db.prepare(
      `SELECT * FROM identity_candidates
        WHERE ${baseWhere}${statusSql}${searchSql}
        ORDER BY detected_at DESC, id ASC LIMIT ? OFFSET ?`,
    ).bind(...baseBindings, ...statusBindings, ...searchBindings, input.limit, input.offset).all<CandidateRow>(),
    db.prepare(
      `SELECT COUNT(*) AS count FROM identity_candidates
        WHERE ${baseWhere}${statusSql}${searchSql}`,
    ).bind(...baseBindings, ...statusBindings, ...searchBindings).first<{ count: number }>(),
    /*
      集計カードは「同じ検索条件・全状態」の母数で出す。
      状態の絞り込み自体は含めない。含めると「確認済み」を選んだ画面で
      確認待ちの件数が 0 に見えてしまう。
    */
    db.prepare(
      `SELECT status, COUNT(*) AS count,
              SUM(CASE WHEN confidence_score < 50 THEN 1 ELSE 0 END) AS low_confidence
         FROM identity_candidates
        WHERE ${baseWhere}${searchSql}
        GROUP BY status`,
    ).bind(...baseBindings, ...searchBindings).all<{ status: IdentityCandidateStatus; count: number; low_confidence: number }>(),
  ]);
  const statusCounts: Partial<Record<IdentityCandidateStatus, number>> = {};
  let lowConfidenceCount = 0;
  for (const row of countRows.results) {
    statusCounts[row.status] = row.count;
    lowConfidenceCount += row.low_confidence;
  }
  return {
    items: rows.results.map(listItem),
    total: count?.count ?? 0,
    limit: input.limit,
    offset: input.offset,
    statusCounts,
    lowConfidenceCount,
  };
}

export async function getIdentityCandidate(
  db: D1Database,
  tenantId: string,
  id: string,
): Promise<IdentityCandidateDetail> {
  const row = await findRow(db, tenantId, id);
  const historyRows = await db.prepare(
    `SELECT id, from_status, to_status, actor_name, reason, decided_at, reprocess_scope_json
       FROM identity_candidate_decisions WHERE candidate_id = ?
      ORDER BY candidate_version DESC`,
  ).bind(id).all<DecisionRow>();
  const activeLink = await hasActiveLink(db, row);
  const summary = listItem(row);
  return {
    id: summary.id,
    kind: summary.kind,
    status: summary.status,
    version: summary.version,
    confidence: summary.confidence,
    left: summary.left,
    right: summary.right,
    evidence: parseJson<IdentityCandidateEvidence[]>(row.evidence_json, []),
    impact: parseJson<IdentityCandidateImpactMetric[]>(row.impact_json, []),
    history: historyRows.results.map((item) => ({
      id: item.id,
      fromStatus: item.from_status,
      toStatus: item.to_status,
      actorName: item.actor_name,
      reason: item.reason,
      decidedAt: item.decided_at,
      reprocessMode: parseJson<{ mode?: IdentityReprocessMode } | null>(
        item.reprocess_scope_json ?? 'null', null,
      )?.mode ?? null,
    })),
    detectedAt: summary.detectedAt,
    reviewedAt: summary.reviewedAt,
    canDecide: DECIDABLE.has(row.status) && !activeLink,
    canUndo: activeLink || row.status === 'different' || row.status === 'deferred',
    undoNote: activeLink
      ? '元の記録を消さず、現在の結び付けだけを解除できます。'
      : '判定を取り消すと、根拠を確認する候補へ戻ります。',
  };
}

function validateReprocess(
  row: CandidateRow,
  request: DecideIdentityCandidateRequest,
): string | null {
  if (row.kind !== 'ec_member') {
    if (request.reprocess) {
      throw new IdentityCandidateError(422, 'REPROCESS_NOT_ALLOWED', '友だち同士の判定に再処理は指定できません');
    }
    return null;
  }
  if (request.decision !== 'linked') {
    if (request.reprocess) {
      throw new IdentityCandidateError(422, 'REPROCESS_NOT_ALLOWED', '結び付ける場合だけ再処理を指定できます');
    }
    return null;
  }
  const scope = request.reprocess ?? { mode: 'future_only' as const, from: null, to: null };
  if (!REPROCESS_MODES.has(scope.mode)) {
    throw new IdentityCandidateError(422, 'INVALID_REPROCESS_MODE', '再処理の範囲が正しくありません');
  }
  if (scope.mode === 'future_only' && (scope.from || scope.to)) {
    throw new IdentityCandidateError(422, 'INVALID_REPROCESS_RANGE', '今後だけの場合は過去の期間を指定しません');
  }
  if (scope.from && scope.to && scope.from > scope.to) {
    throw new IdentityCandidateError(422, 'INVALID_REPROCESS_RANGE', '再処理の開始と終了が逆です');
  }
  return JSON.stringify(scope);
}

async function linkedUserId(db: D1Database, row: CandidateRow): Promise<string> {
  const friends = await db.prepare(
    `SELECT id, user_id, display_name FROM friends WHERE id IN (?, ?) ORDER BY id`,
  ).bind(row.left_subject_id, row.right_subject_id)
    .all<{ id: string; user_id: string | null; display_name: string | null }>();
  if (friends.results.length !== 2) {
    throw new IdentityCandidateError(422, 'FRIEND_NOT_FOUND', '結び付ける友だちを確認できません');
  }
  const userIds = [...new Set(friends.results.map((item) => item.user_id).filter(Boolean))] as string[];
  if (userIds.length > 1) {
    throw new IdentityCandidateError(
      409, 'IDENTITY_USER_CONFLICT',
      'それぞれが別の統合ユーザーへ結び付いています。先に現在の結び付きを確認してください',
    );
  }
  return userIds[0] ?? crypto.randomUUID();
}

/*
 * 同時実行で負けた側は競合409にする。版ガードで大半は0件更新になるが、
 * 実D1で書込みが重なったときの一意制約違反はここで409へ言い換える。
 * DB本来の障害はそのまま投げ、500と区別する。
 */
function mapCandidateWriteError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('friend_identity_links.friend_id')) {
    return new IdentityCandidateError(
      409,
      'IDENTITY_LINK_CONFLICT',
      '別の人が先にこの友だちを結び付けました。最新の状態を読み直してください',
    );
  }
  if (message.includes('identity_candidate_decisions')) {
    return new IdentityCandidateError(
      409,
      'STALE_CANDIDATE',
      '別の人が先に判定しました。最新の状態を読み直してください',
    );
  }
  return error instanceof Error ? error : new Error(message);
}

/*
 * 候補の確定文がすべて効いたか。判定の記録1件・最終の版更新1件は必須で、
 * 友だち結びの文（friends更新・link追加）は結び付ける判定のときだけ必須。
 * 版ガードで0件になった文がある＝別の人が先に変えた＝409にする。
 * ガード付きで0件の文は何も書いていないので、409で変更0が成り立つ。
 */
function candidateBatchApplied(
  results: Array<{ meta?: { changes?: number } }>,
  friendUpdateIndexes: number[],
  linkInsertIndexes: number[],
): boolean {
  const applied = (index: number): boolean =>
    Number(results[index]?.meta?.changes ?? 0) === 1;
  if (!applied(0)) return false;
  if (!applied(results.length - 1)) return false;
  return friendUpdateIndexes.every(applied) && linkInsertIndexes.every(applied);
}

export async function decideIdentityCandidate(
  db: D1Database,
  actor: IdentityActor,
  id: string,
  request: DecideIdentityCandidateRequest,
): Promise<IdentityCandidateDetail> {
  const row = await findRow(db, actor.tenantId, id);
  await assertLineAccountTenant(db, actor.tenantId, row.left_line_account_id);
  await assertLineAccountTenant(db, actor.tenantId, row.right_line_account_id);
  await assertFriendScope(db, actor.tenantId, row.right_subject_id, row.right_line_account_id);
  if (row.kind === 'friend_duplicate') {
    await assertFriendScope(db, actor.tenantId, row.left_subject_id, row.left_line_account_id);
  }
  if (row.version !== request.expectedVersion) {
    throw new IdentityCandidateError(409, 'STALE_CANDIDATE', '別の人が先に判定しました。最新の状態を読み直してください');
  }
  if (!DECIDABLE.has(row.status) || await hasActiveLink(db, row)) {
    throw new IdentityCandidateError(409, 'CANDIDATE_ALREADY_DECIDED', 'この候補はすでに判定されています');
  }
  const reason = request.reason.trim();
  if (reason.length < 3 || reason.length > 500) {
    throw new IdentityCandidateError(422, 'REASON_REQUIRED', '理由を3文字以上500文字以内で入力してください');
  }
  const reprocessJson = validateReprocess(row, request);
  if (request.profileSelections?.length
      && (row.kind !== 'friend_duplicate' || request.decision !== 'linked')) {
    throw new IdentityCandidateError(
      422,
      'PROFILE_SELECTION_NOT_ALLOWED',
      'プロフィールの採用値は友だち同士を結び付ける場合だけ指定できます',
    );
  }
  let profileSelections: Awaited<ReturnType<typeof resolveFriendProfileSelections>> = [];
  if (request.profileSelections?.length) {
    try {
      profileSelections = await resolveFriendProfileSelections(
        db,
        [row.left_subject_id, row.right_subject_id],
        request.profileSelections,
      );
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      throw new IdentityCandidateError(
        422,
        code === 'PROFILE_SELECTION_DUPLICATE'
          ? 'PROFILE_SELECTION_DUPLICATE'
          : 'PROFILE_SELECTION_NOT_FOUND',
        code === 'PROFILE_SELECTION_DUPLICATE'
          ? '同じプロフィール項目を複数回選べません'
          : '採用するプロフィール値が現在の友だち情報に見つかりません',
      );
    }
  }
  const now = isoNow();
  const nextVersion = row.version + 1;
  /*
   * 結び付きを変える文はすべて候補の版で守る。版が進んでいると
   * 全文が0件になり、負けた側は何も書かず409になる。判定の記録INSERTも
   * 版条件付きにし、同時実行の一意制約違反を起こさない。
   */
  const candidateGuard = `EXISTS (SELECT 1 FROM identity_candidates WHERE id = ? AND version = ?)`;
  const versionBinds = [row.id, row.version] as const;
  const statements: D1PreparedStatement[] = [
    db.prepare(
      `INSERT INTO identity_candidate_decisions (
        id, candidate_id, candidate_version, from_status, to_status, actor_staff_id,
        actor_name, reason, evidence_fingerprint, impact_snapshot_json,
        reprocess_scope_json, decided_at
      ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${candidateGuard}`,
    ).bind(
      crypto.randomUUID(), row.id, nextVersion, row.status, request.decision,
      actor.id, actor.name, reason, row.evidence_fingerprint, row.impact_json,
      reprocessJson, now, ...versionBinds,
    ),
  ];
  /* 200/409 の判定に使う、件数が要る文の位置。 */
  const friendUpdateIndexes: number[] = [];
  const linkInsertIndexes: number[] = [];
  const mileageUsers = new Set<string>();

  if (request.decision === 'linked' && row.kind === 'friend_duplicate') {
    const userId = await linkedUserId(db, row);
    const left = parseJson<IdentityCandidateSubject>(row.left_snapshot_json, null as never);
    const right = parseJson<IdentityCandidateSubject>(row.right_snapshot_json, null as never);
    const displayName = right?.label || left?.label || '統合ユーザー';
    statements.push(
      db.prepare(
        `INSERT OR IGNORE INTO users (
          id, tenant_id, status, display_name, primary_display_name, revision,
          created_by, created_at, updated_at
        ) VALUES (?, ?, 'active', ?, ?, 1, ?, ?, ?)`,
      ).bind(userId, row.tenant_id, displayName, displayName, actor.id, now, now),
    );
    const size = await db.prepare(`SELECT length(CAST(snapshot AS BLOB)) AS bytes FROM (${mileageSnapshotSql()})`)
      .bind(userId,row.left_subject_id,row.right_subject_id).first<{bytes:number}>();
    if (Number(size?.bytes) > 850_000) throw new IdentityCandidateError(409,'MILEAGE_RECORD_TOO_LARGE','マイルの記録が多いため、安全に名寄せできません。管理者にご相談ください');
    const mileageEventId = crypto.randomUUID();
    statements.push(recordMileageBefore(db, mileageEventId, row.tenant_id, userId, row.id,
      [row.left_subject_id, row.right_subject_id], actor, now, candidateGuard, [...versionBinds]));
    for (const friendId of [row.left_subject_id, row.right_subject_id]) {
      linkInsertIndexes.push(statements.length);
      statements.push(
        db.prepare(
          `INSERT INTO friend_identity_links (
            id, tenant_id, candidate_id, user_id, friend_id, link_method,
            evidence_snapshot_json, confidence_score, linked_by, linked_at
          )
          SELECT ?, ?, ?, ?, ?, 'operator_review', ?, ?, ?, ? WHERE ${candidateGuard}`,
        ).bind(
          crypto.randomUUID(), row.tenant_id, row.id, userId, friendId,
          row.evidence_json, row.confidence_score, actor.id, now,
          ...versionBinds,
        ),
      );
      /** 同時に別の本人へ結び直した友だちを上書きしないよう、未連携か今回と同じ結び先だけを更新する。 */
      friendUpdateIndexes.push(statements.length);
      statements.push(
        db.prepare(
          `UPDATE friends SET user_id = ?, updated_at = ? WHERE id = ?
            AND (user_id IS NULL OR user_id = ?) AND ${candidateGuard}`,
        ).bind(userId, now, friendId, userId, ...versionBinds),
      );
    }
    // 移した台帳だけを戻すため、行番号の列挙の代わりに今回の移動の印を残す。
    statements.push(db.prepare(`UPDATE mileage_ledger SET metadata=json_set(COALESCE(metadata,'{}'),'$._identityMileageMove',?)
      WHERE beneficiary_user_id IS NULL AND EXISTS (SELECT 1 FROM json_each(?) WHERE value=mileage_ledger.beneficiary_friend_id) AND ${candidateGuard}`)
      .bind(mileageEventId,JSON.stringify([row.left_subject_id,row.right_subject_id]),...versionBinds));
    mileageUsers.add(userId);
    for (const friendId of [row.left_subject_id, row.right_subject_id]) {
      statements.push(...mileageIdentityTransferStatements(db, friendId, userId, now, {
        sql: candidateGuard + ' AND EXISTS (SELECT 1 FROM friends WHERE id = ? AND user_id = ?)',
        binds: [...versionBinds, friendId, userId],
      }));
    }
    statements.push(db.prepare(`UPDATE identity_events SET after_json=(${mileageSnapshotSql()}) WHERE id=? AND ${candidateGuard}`)
      .bind(userId,row.left_subject_id,row.right_subject_id,mileageEventId,...versionBinds));
    statements.push(db.prepare(`UPDATE identity_events SET after_json=json('MILEAGE_RECORD_TOO_LARGE') WHERE id=?
      AND length(CAST(before_json AS BLOB))+length(CAST(after_json AS BLOB))>1900000`).bind(mileageEventId));
    /*
     * 結び付きが変わるので本人の版を進める。後に開いた保存は409になり、
     * 古い採用値・配信順位が再保存されない。新規作成の本人も+1されるが、
     * 版は1から始まる連番であり支障はない。
     */
    statements.push(
      db.prepare(
        `UPDATE users SET revision = revision + 1, updated_at = ? WHERE id = ?
          AND ${candidateGuard}`,
      ).bind(now, userId, ...versionBinds),
    );
    for (const selection of profileSelections) {
      statements.push(
        db.prepare(
          `UPDATE user_profile_values
              SET is_active = 0, updated_at = ?
            WHERE tenant_id = ? AND user_id = ? AND field_key = ? AND is_active = 1
              AND ${candidateGuard}`,
        ).bind(now, row.tenant_id, userId, selection.fieldKey, ...versionBinds),
        db.prepare(
          `INSERT INTO user_profile_values (
            id, tenant_id, user_id, field_key, field_label, value_json, value_preview,
            source_type, source_id, source_label, source_friend_id, verified_at,
            selected_by, selected_by_name, selected_at, update_mode, is_active,
            created_at, updated_at
          ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?
            WHERE ${candidateGuard}`,
        ).bind(
          crypto.randomUUID(), row.tenant_id, userId, selection.fieldKey,
          selection.fieldLabel, JSON.stringify(selection.value), selection.valuePreview,
          selection.sourceType, selection.sourceId, selection.sourceLabel,
          selection.sourceFriendId, selection.verifiedAt, actor.id, actor.name, now,
          selection.updateMode, now, now, ...versionBinds,
        ),
      );
    }
    if (profileSelections.length > 0) {
      statements.push(
        db.prepare(
          `INSERT INTO identity_events (
            id, tenant_id, user_id, candidate_id, event_type, summary,
            before_json, after_json, actor_staff_id, actor_name, occurred_at, correlation_id
          ) SELECT ?, ?, ?, ?, 'profile', ?, NULL, ?, ?, ?, ?, ? WHERE ${candidateGuard}`,
        ).bind(
          crypto.randomUUID(), row.tenant_id, userId, row.id,
          `重複候補の確認でプロフィールの採用値を${profileSelections.length}件保存しました`,
          JSON.stringify(profileSelections), actor.id, actor.name, now, crypto.randomUUID(),
          ...versionBinds,
        ),
      );
    }
  }

  if (request.decision === 'linked' && row.kind === 'ec_member') {
    if (!row.source_key || !row.left_shop_key || !row.external_customer_id) {
      throw new IdentityCandidateError(422, 'EC_SCOPE_REQUIRED', 'EC会員の所属を確認できません');
    }
    const existing = await db.prepare(
      `SELECT friend_id FROM ec_identity_links
        WHERE tenant_id = ? AND source_key = ? AND shop_key = ?
          AND external_customer_id = ? AND unlinked_at IS NULL`,
    ).bind(row.tenant_id, row.source_key, row.left_shop_key, row.external_customer_id)
      .first<{ friend_id: string }>();
    if (existing && existing.friend_id !== row.right_subject_id) {
      throw new IdentityCandidateError(
        409, 'EC_CUSTOMER_ALREADY_LINKED',
        'このEC会員は別の友だちへ結び付いています。現在の結び付きを確認してください',
      );
    }
    if (!existing) {
      statements.push(
        db.prepare(
          `INSERT INTO ec_identity_links (
            id, tenant_id, candidate_id, source_key, shop_key, external_customer_id,
            line_account_id, friend_id, linked_by, linked_at
          ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${candidateGuard}`,
        ).bind(
          crypto.randomUUID(), row.tenant_id, row.id, row.source_key, row.left_shop_key,
          row.external_customer_id, row.right_line_account_id, row.right_subject_id,
          actor.id, now, ...versionBinds,
        ),
      );
    }
  }

  statements.push(
    db.prepare(
      `UPDATE identity_candidates
          SET status = ?, version = ?, reviewed_by = ?, reviewed_at = ?, reason = ?, updated_at = ?
        WHERE id = ? AND tenant_id = ? AND version = ?`,
    ).bind(
      request.decision, nextVersion, actor.id, now, reason, now,
      row.id, row.tenant_id, row.version,
    ),
  );
  let results: Array<{ meta?: { changes?: number } }>;
  try {
    results = await db.batch(statements) as Array<{ meta?: { changes?: number } }>;
  } catch (error) {
    if (String(error).toLowerCase().includes('malformed json')) {
      throw new IdentityCandidateError(409,'MILEAGE_RECORD_TOO_LARGE','マイルの記録が大きいか、記録を保存できないため名寄せを止めました。管理者にご相談ください');
    }
    throw mapCandidateWriteError(error);
  }
  if (!candidateBatchApplied(results, friendUpdateIndexes, linkInsertIndexes)) {
    throw new IdentityCandidateError(
      409, 'STALE_CANDIDATE', '別の人が先に判定しました。最新の状態を読み直してください',
    );
  }
  for (const userId of mileageUsers) await settleOpenShortfalls(db, 'user:' + userId);
  return getIdentityCandidate(db, actor.tenantId, id);
}

export async function undoIdentityCandidate(
  db: D1Database,
  actor: IdentityActor,
  id: string,
  request: { expectedVersion: number; reason: string },
): Promise<IdentityCandidateDetail> {
  const row = await findRow(db, actor.tenantId, id);
  if (row.version !== request.expectedVersion) {
    throw new IdentityCandidateError(409, 'STALE_CANDIDATE', '別の人が先に変更しました。最新の状態を読み直してください');
  }
  const activeLink = await hasActiveLink(db, row);
  if (!activeLink && row.status !== 'different' && row.status !== 'deferred') {
    throw new IdentityCandidateError(409, 'NOTHING_TO_UNDO', '取り消せる判定がありません');
  }
  const reason = request.reason.trim();
  if (reason.length < 3 || reason.length > 500) {
    throw new IdentityCandidateError(422, 'REASON_REQUIRED', '理由を3文字以上500文字以内で入力してください');
  }
  const now = isoNow();
  const nextVersion = row.version + 1;
  const candidateGuard = `EXISTS (SELECT 1 FROM identity_candidates WHERE id = ? AND version = ?)`;
  const versionBinds = [row.id, row.version] as const;
  /*
   * この候補が付けた結び付きか、現在の本人と突き合わせる。
   * 後に別の本人へ結び直した友だちがある場合は、古い取消で上書きせず
   * 競合409で止める（変更0）。再連携は結び付き行を外す運用なので、
   * 行が残っていても friends 側が動いていれば後続変更とみなす。
   */
  let detachGuard = candidateGuard;
  const detachBinds: unknown[] = [...versionBinds];
  let detachingUsers: string[] = [];
  if (row.kind === 'friend_duplicate') {
    const [activeLinks, currentFriends] = await Promise.all([
      db.prepare(
        `SELECT friend_id, user_id FROM friend_identity_links
          WHERE candidate_id = ? AND unlinked_at IS NULL`,
      ).bind(row.id).all<{ friend_id: string; user_id: string }>(),
      db.prepare(
        `SELECT id, user_id FROM friends WHERE id IN (?, ?)`,
      ).bind(row.left_subject_id, row.right_subject_id)
        .all<{ id: string; user_id: string | null }>(),
    ]);
    const linkUserOf = new Map(
      activeLinks.results.map((link) => [link.friend_id, link.user_id] as const),
    );
    detachingUsers = [...new Set(activeLinks.results.map((link) => link.user_id))];
    for (const friend of currentFriends.results) {
      const linkedUser = linkUserOf.get(friend.id) ?? null;
      if (row.status === 'linked' && friend.user_id !== null && (linkedUser === null || friend.user_id !== linkedUser)) {
        throw new IdentityCandidateError(
          409,
          'IDENTITY_RELINKED',
          '別の担当が結び直した友だちがあるため取り消せません。現在の結び付きを確認してください',
        );
      }
    }
    if (row.status === 'linked' && currentFriends.results.some(friend => friend.user_id === null || !linkUserOf.has(friend.id))) {
      throw new IdentityCandidateError(409, 'IDENTITY_UNLINKED', '1人が解除済みのため取り消せません。現在の結び付きを確認してください');
    }
    if (detachingUsers.length > 0) {
      const placeholders = detachingUsers.map(() => '?').join(', ');
      detachGuard = `${candidateGuard} AND NOT EXISTS (
        SELECT 1 FROM friends f
         WHERE f.id IN (?, ?)
           AND f.user_id IS NOT NULL
           AND f.user_id NOT IN (${placeholders})
      )`;
      detachBinds.push(
        row.left_subject_id, row.right_subject_id, ...detachingUsers,
      );
    }
  }
  const mileagePlans = [];
  for (const uid of detachingUsers) {
    const plan = await prepareMileageUndo(db,row.id,uid,[row.left_subject_id,row.right_subject_id]);
    const holds = await db.prepare(`SELECT 1 AS ok WHERE ${plan.guard}`).bind(...plan.binds).first();
    if (!holds) throw new IdentityCandidateError(409,'MILEAGE_CHANGED',mileageUndoMessage);
    mileagePlans.push(plan);
    detachGuard += ` AND ${plan.guard}`;
    detachBinds.push(...plan.binds);
  }
  const undoDecisionId = crypto.randomUUID();
  const statements: D1PreparedStatement[] = [
    db.prepare(
      `INSERT INTO identity_candidate_decisions (
        id, candidate_id, candidate_version, from_status, to_status, actor_staff_id,
        actor_name, reason, evidence_fingerprint, impact_snapshot_json, decided_at
      ) SELECT ?, ?, ?, ?, 'invalidated', ?, ?, ?, ?, ?, ? WHERE ${detachGuard}`,
    ).bind(
      undoDecisionId, row.id, nextVersion, row.status, actor.id, actor.name,
      reason, row.evidence_fingerprint, row.impact_json, now, ...detachBinds,
    ),
  ];
  detachGuard = 'EXISTS (SELECT 1 FROM identity_candidate_decisions WHERE id = ?) AND ' + candidateGuard;
  detachBinds.splice(0,detachBinds.length,undoDecisionId,...versionBinds);
  for (const plan of mileagePlans) statements.push(...plan.restore(detachGuard,detachBinds));
  const friendUpdateIndexes: number[] = [];
  if (row.kind === 'friend_duplicate') {
    statements.push(
      db.prepare(
        `UPDATE friend_identity_links
            SET unlinked_by = ?, unlinked_at = ?, unlink_reason = ?
          WHERE candidate_id = ? AND unlinked_at IS NULL AND ${detachGuard}`,
      ).bind(actor.id, now, reason, row.id, ...detachBinds),
    );
    /** 解除する本人の設定だけを無効化し、別の結び付け先で作った設定には触れない。履歴を残すため行は保持する。 */
    const detachingPlaceholders = detachingUsers.map(() => '?').join(', ');
    for (const friendId of [row.left_subject_id, row.right_subject_id]) {
      if (detachingUsers.length > 0) {
        statements.push(
          db.prepare(
            `UPDATE user_delivery_priorities
                SET retired_at = ?, updated_at = ?
              WHERE tenant_id = ? AND user_id IN (${detachingPlaceholders})
                AND friend_id = ? AND retired_at IS NULL
                AND ${detachGuard}`,
          ).bind(now, now, row.tenant_id, ...detachingUsers, friendId, ...detachBinds),
          db.prepare(
            `UPDATE user_profile_values
                SET is_active = 0, updated_at = ?
              WHERE tenant_id = ? AND user_id IN (${detachingPlaceholders})
                AND source_friend_id = ? AND is_active = 1
                AND ${detachGuard}`,
          ).bind(now, row.tenant_id, ...detachingUsers, friendId, ...detachBinds),
        );
      }
      /*
       * 有効な結び付き行は候補ごとに友だち1件なので、他に残る行は無い。
       * 念のため残存行があればその結び先へ、無ければ未連携へ戻す。
       * 現在値が読んだときと違う（再連携の競合）場合は触らない。
       */
      const restore = await db.prepare(
        `SELECT user_id FROM friend_identity_links
          WHERE friend_id = ? AND unlinked_at IS NULL AND candidate_id <> ?
          ORDER BY linked_at DESC LIMIT 1`,
      ).bind(friendId, row.id).first<{ user_id: string | null }>();
      const restoreUserId = restore?.user_id ?? null;
      const current = await db.prepare(
        `SELECT user_id FROM friends WHERE id = ?`,
      ).bind(friendId).first<{ user_id: string | null }>();
      const expected = current?.user_id ?? null;
      if (restoreUserId !== expected) {
        friendUpdateIndexes.push(statements.length);
        statements.push(
          db.prepare(
            `UPDATE friends SET user_id = ?, updated_at = ? WHERE id = ? AND user_id IS ?
              AND ${detachGuard}`,
          ).bind(restoreUserId, now, friendId, expected, ...detachBinds),
        );
      }
    }
    if (detachingUsers.length > 0) {
      /*
       * 結び付きが変わるので外れる本人の版を進める。後に開いた
       * プロフィール・配信順位の保存は409になり、解除済みの設定が
       * 再保存されない。
       */
      const placeholders = detachingUsers.map(() => '?').join(', ');
      statements.push(
        db.prepare(
          `UPDATE users SET revision = revision + 1, updated_at = ?
            WHERE id IN (${placeholders}) AND ${detachGuard}`,
        ).bind(now, ...detachingUsers, ...detachBinds),
      );
      /*
       * 取消の解除履歴を本人ごとに残す。結び付き0件の保管状態でも
       * 履歴で本人を開け、誰が何を訂正したか追える。判定の記録とは別建て。
       */
      for (const detachedUserId of detachingUsers) {
        statements.push(
          db.prepare(
            `INSERT INTO identity_events (
              id, tenant_id, user_id, candidate_id, event_type, summary,
              before_json, after_json, actor_staff_id, actor_name, occurred_at, correlation_id
            ) SELECT ?, ?, ?, ?, 'unlink', ?, ?, ?, ?, ?, ?, ? WHERE ${detachGuard}`,
          ).bind(
            crypto.randomUUID(), row.tenant_id, detachedUserId, row.id,
            '本人照合の取消で結び付きを解除しました',
            JSON.stringify({ candidateId: row.id, friends: [row.left_subject_id, row.right_subject_id] }),
            JSON.stringify({ candidateId: row.id, linked: false, reason }),
            actor.id, actor.name, now, crypto.randomUUID(),
            ...detachBinds,
          ),
        );
      }
    }
  } else {
    statements.push(
      db.prepare(
        `UPDATE ec_identity_links
            SET unlinked_by = ?, unlinked_at = ?, unlink_reason = ?
          WHERE candidate_id = ? AND unlinked_at IS NULL AND ${detachGuard}`,
      ).bind(actor.id, now, reason, row.id, ...detachBinds),
    );
  }
  statements.push(
    db.prepare(
      `UPDATE identity_candidates
          SET status = 'invalidated', version = ?, reviewed_by = ?, reviewed_at = ?,
              reason = ?, updated_at = ?
        WHERE id = ? AND tenant_id = ? AND version = ? AND ${detachGuard}`,
    ).bind(
      nextVersion, actor.id, now, reason, now, row.id, row.tenant_id, row.version,
      ...detachBinds,
    ),
  );
  let results: Array<{ meta?: { changes?: number } }>;
  try {
    results = await db.batch(statements) as Array<{ meta?: { changes?: number } }>;
  } catch (error) {
    throw mapCandidateWriteError(error);
  }
  if (!candidateBatchApplied(results, friendUpdateIndexes, [])) {
    /*
     * 版か結び付きの条件で0件になった。後続の結び直しがある場合は
     * そちらを案内し、それ以外は通常の競合にする。どちらも変更0。
     */
    const current = await db.prepare(
      `SELECT id, user_id FROM friends WHERE id IN (?, ?)`,
    ).bind(row.left_subject_id, row.right_subject_id)
      .all<{ id: string; user_id: string | null }>();
    const moved = detachingUsers.length > 0 && current.results.some(
      (friend) => friend.user_id !== null && !detachingUsers.includes(friend.user_id),
    );
    if (row.status === 'linked' && current.results.some(friend=>friend.user_id===null)) {
      throw new IdentityCandidateError(409,'IDENTITY_UNLINKED','1人が解除済みのため取り消せません。現在の結び付きを確認してください');
    }
    if (!moved) {
      for (const plan of mileagePlans) {
        if (!await db.prepare(`SELECT 1 AS ok WHERE ${plan.guard}`).bind(...plan.binds).first()) {
          throw new IdentityCandidateError(409, 'MILEAGE_CHANGED', mileageUndoMessage);
        }
      }
    }
    throw new IdentityCandidateError(
      409,
      moved ? 'IDENTITY_RELINKED' : 'STALE_CANDIDATE',
      moved
        ? '別の担当が結び直した友だちがあるため取り消せません。現在の結び付きを確認してください'
        : '別の人が先に変更しました。最新の状態を読み直してください',
    );
  }
  return getIdentityCandidate(db, actor.tenantId, id);
}

export async function candidateAccountIds(
  db: D1Database,
  tenantId: string,
  id: string,
): Promise<string[]> {
  const row = await findRow(db, tenantId, id);
  return [...new Set([row.left_line_account_id, row.right_line_account_id])];
}
