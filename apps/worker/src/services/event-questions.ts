export const EVENT_QUESTION_TYPES = new Set(['text', 'textarea', 'radio', 'checkbox']);

export const EVENT_QUESTIONS_MAX = 10;

export const EVENT_QUESTION_LABEL_MAX = 100;

export const EVENT_QUESTION_OPTIONS_MAX = 20;

export const EVENT_QUESTION_OPTION_MAX = 100;

export const EVENT_ANSWER_SNAPSHOT_MAX_BYTES = 16_384;

export interface EventQuestion {
  id: string;
  label: string;
  type: 'text' | 'textarea' | 'radio' | 'checkbox';
  required: boolean;
  options: string[] | null;
}

export type EventAnswerValidationResult =
  | { ok: true }
  | {
      ok: false;
      code: 'missing_required_answers' | 'invalid_answers';
      message: string;
      fields: Record<string, string>;
    };

export function normalizeEventQuestions(
  value: unknown,
): { ok: true; questions: EventQuestion[] } | { ok: false; code: string } {
  if (value == null) return { ok: true, questions: [] };
  if (!Array.isArray(value) || value.length > EVENT_QUESTIONS_MAX) {
    return { ok: false, code: 'invalid_questions' };
  }
  const used = new Set<string>();
  const out: EventQuestion[] = [];
  for (const [i, raw] of value.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, code: 'invalid_questions' };
    }
    const q = raw as Record<string, unknown>;
    const label = typeof q.label === 'string' ? q.label.trim() : '';
    if (!label || label.length > EVENT_QUESTION_LABEL_MAX) {
      return { ok: false, code: 'invalid_questions' };
    }
    const type = String(q.type ?? '');
    if (!EVENT_QUESTION_TYPES.has(type)) {
      return { ok: false, code: 'invalid_questions' };
    }
    let options: string[] | null = null;
    if (type === 'radio' || type === 'checkbox') {
      if (
        !Array.isArray(q.options)
        || q.options.length === 0
        || q.options.length > EVENT_QUESTION_OPTIONS_MAX
        || !q.options.every((o) => typeof o === 'string' && o.trim().length > 0 && o.length <= EVENT_QUESTION_OPTION_MAX)
      ) {
        return { ok: false, code: 'invalid_questions' };
      }
      options = (q.options as string[]).map((o) => o.trim());
    }
    const id = typeof q.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(q.id)
      ? q.id
      : `q${i + 1}`;
    if (used.has(id)) return { ok: false, code: 'invalid_questions' };
    used.add(id);
    out.push({ id, label, type: type as EventQuestion['type'], required: q.required === true, options });
  }
  return { ok: true, questions: out };
}

export function serializeAnswerSnapshot(value: unknown): { ok: true; json: string | null } | { ok: false } {
  if (value == null) return { ok: true, json: null };
  if (typeof value !== 'object' || Array.isArray(value)) return { ok: false };
  try {
    const json = JSON.stringify(value);
    if (new TextEncoder().encode(json).byteLength > EVENT_ANSWER_SNAPSHOT_MAX_BYTES) {
      return { ok: false };
    }
    return { ok: true, json };
  } catch {
    return { ok: false };
  }
}

export function parseEventQuestions(json: unknown): EventQuestion[] {
  if (typeof json !== 'string' || !json) return [];
  try {
    const parsed = JSON.parse(json);
    const n = normalizeEventQuestions(parsed);
    return n.ok ? n.questions : [];
  } catch {
    return [];
  }
}

/** 壊れた質問JSONや部分的な必須定義でも無回答のまま通さないための安全側判定。 */
export function hasUnparseableRequiredEventQuestions(json: unknown): boolean {
  if (json == null || json === '') return false;
  if (typeof json !== 'string') return true;
  try {
    const parsed = JSON.parse(json);
    if (normalizeEventQuestions(parsed).ok) return false;
    if (!Array.isArray(parsed)) return true;
    return parsed.some((item) => !item || typeof item !== 'object' || (item as { required?: unknown }).required === true);
  } catch {
    return true;
  }
}

/**
 * 必須質問への回答と選択肢の整合を欄ごとに検査する。
 * 定義に無い質問idへの回答は公開中の編集ずれとして許容し、保存形を変えない。
 */
export function inspectEventAnswers(
  questions: EventQuestion[],
  answers: unknown,
  fieldPrefix = 'answers',
): EventAnswerValidationResult {
  if (answers != null && (typeof answers !== 'object' || Array.isArray(answers))) {
    return {
      ok: false,
      code: 'invalid_answers',
      message: '質問への回答を確認してください。',
      fields: { [fieldPrefix]: '回答の形式を確認してください。' },
    };
  }
  if (questions.length === 0) return { ok: true };

  const map = (answers ?? {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  let hasMissingRequired = false;

  for (const q of questions) {
    const a = map[q.id];
    const key = `${fieldPrefix}.${q.id}`;
    if (q.type === 'checkbox') {
      const empty = a == null
        || (typeof a === 'string' && a.trim() === '')
        || (Array.isArray(a) && a.length === 0);
      if (empty) {
        if (q.required) {
          fields[key] = 'この項目を選択してください。';
          hasMissingRequired = true;
        }
        continue;
      }
      if (!Array.isArray(a) || !a.every((x): x is string => typeof x === 'string')) {
        fields[key] = '回答の形式を確認してください。';
        continue;
      }
      const trimmed = a.map((x) => x.trim());
      if (trimmed.every((x) => x === '')) {
        if (q.required) {
          fields[key] = 'この項目を選択してください。';
          hasMissingRequired = true;
        } else {
          fields[key] = '選択肢から選んでください。';
        }
        continue;
      }
      if (trimmed.some((x) => x === '') || (q.options && !a.every((x) => q.options!.includes(x)))) {
        fields[key] = '選択肢から選んでください。';
      }
    } else if (q.type === 'radio') {
      const empty = a == null || (typeof a === 'string' && a.trim() === '');
      if (empty) {
        if (q.required) {
          fields[key] = 'この項目を選択してください。';
          hasMissingRequired = true;
        }
        continue;
      }
      if (typeof a !== 'string') {
        fields[key] = '回答の形式を確認してください。';
        continue;
      }
      if (q.options && !q.options.includes(a)) {
        fields[key] = '選択肢から選んでください。';
      }
    } else {
      const empty = a == null || (typeof a === 'string' && a.trim() === '');
      if (empty) {
        if (q.required) {
          fields[key] = 'この項目を入力してください。';
          hasMissingRequired = true;
        }
        continue;
      }
      if (typeof a !== 'string') {
        fields[key] = '回答の形式を確認してください。';
      }
    }
  }

  if (Object.keys(fields).length === 0) return { ok: true };
  return {
    ok: false,
    code: hasMissingRequired ? 'missing_required_answers' : 'invalid_answers',
    message: hasMissingRequired
      ? '未回答の必須項目があります。入力してからもう一度お試しください。'
      : '質問への回答を確認してください。',
    fields,
  };
}

export function validateEventAnswers(
  questions: EventQuestion[],
  answers: unknown,
): boolean {
  return inspectEventAnswers(questions, answers).ok;
}

/** シナリオ等の自動イベント申込アクション設定が、対象イベントの必須質問を満たしているか検査する。 */
export async function checkAutomatedEventBookingConfig(
  db: D1Database,
  config: unknown,
  fieldPrefix = 'config',
): Promise<EventAnswerValidationResult> {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return { ok: true };
  const c = config as Record<string, unknown>;
  if (c.op === 'cancel') return { ok: true };
  const eventId = typeof c.eventId === 'string' ? c.eventId : '';
  if (!eventId) return { ok: true };
  const row = await db
    .prepare(`SELECT questions_json FROM events WHERE id = ? AND deleted_at IS NULL`)
    .bind(eventId)
    .first<{ questions_json: string | null }>();
  if (!row) return { ok: true };
  const snapshot = serializeAnswerSnapshot(c.answers);
  if (!snapshot.ok) {
    return {
      ok: false,
      code: 'invalid_answers',
      message: '質問への回答を確認してください。',
      fields: { [`${fieldPrefix}.answers`]: '回答の形式を確認してください。' },
    };
  }
  if (hasUnparseableRequiredEventQuestions(row.questions_json)) {
    return {
      ok: false,
      code: 'missing_required_answers',
      message: '必須の質問があるイベントには自動では申し込めません。',
      fields: { [`${fieldPrefix}.eventId`]: '必須の質問があるイベントには自動では申し込めません。' },
    };
  }
  const checked = inspectEventAnswers(
    parseEventQuestions(row.questions_json),
    c.answers,
    `${fieldPrefix}.answers`,
  );
  if (checked.ok) return { ok: true };
  if (c.answers === undefined) {
    return {
      ok: false,
      code: checked.code,
      message: '必須の質問があるイベントには自動では申し込めません。',
      fields: {
        [`${fieldPrefix}.eventId`]: '必須の質問があるイベントには自動では申し込めません。',
        ...checked.fields,
      },
    };
  }
  return checked;
}
