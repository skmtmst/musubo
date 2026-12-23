import { containsText, excludesText } from '@line-crm/db/src/text-search.js';
import { assigneeFilter } from './chat-assignees.js';
import {buildSegmentWhere} from '@line-crm/db/src/segment-conditions.js';
import type { SavedSearchCondition, SavedSearchConditions } from '@line-crm/shared';

export interface CompiledSavedSearch {
  sql: string;
  binds: unknown[];
}

type CompiledCondition = { sql: string; binds: unknown[] };

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function existence(
  condition: SavedSearchCondition,
  sql: string,
  binds: unknown[] = [],
): CompiledCondition | string {
  if (['exists', 'has', 'eq'].includes(condition.op)) return { sql: `EXISTS (${sql})`, binds };
  if (['not_exists', 'not_has', 'ne'].includes(condition.op)) {
    return { sql: `NOT EXISTS (${sql})`, binds };
  }
  return '存在確認で使えない比較方法が指定されています';
}

function dateCondition(
  condition: SavedSearchCondition,
  columnSql: string,
  label: string,
): CompiledCondition | string {
  if (condition.op === 'between' && condition.value && typeof condition.value === 'object') {
    const range = condition.value as { from?: unknown; to?: unknown };
    const from = text(range.from);
    const to = text(range.to);
    if (!from && !to) return `${label}の範囲がありません`;
    /*
     * 開始日より後の終了日は0人になる設定ミス。0人のまま数えて
     * 実行すると「本当に該当者なし」と区別が付かないため、実行の時点
     * でも断る（保存時は validateSearchConditions が先に断る）。
     * 日付は YYYY-MM-DD のため文字列比較で前後が分かる。
     */
    if (from && to && from > to) return `${label}の開始日が終了日より後になっています`;
    const clauses: string[] = [];
    const binds: unknown[] = [];
    if (from) { clauses.push(`${columnSql} >= ?`); binds.push(from); }
    if (to) { clauses.push(`${columnSql} <= ?`); binds.push(`${to}T23:59:59.999`); }
    return { sql: `(${clauses.join(' AND ')})`, binds };
  }
  const value = text(condition.value);
  if (!value) return `${label}の条件に値がありません`;
  if (condition.op === 'after') return { sql: `${columnSql} >= ?`, binds: [value] };
  if (condition.op === 'before') return { sql: `${columnSql} <= ?`, binds: [`${value}T23:59:59.999`] };
  return `${label}で使えない比較方法が指定されています`;
}

/** 保存条件の項目名・ID・差し込みキーを、実際の情報欄の保存値へ解決する。 */
export function friendFieldValueSql(): string {
  return `(SELECT ffv.value FROM friend_field_values ffv
    JOIN friend_fields ff ON ff.id = ffv.field_id
    WHERE ffv.friend_id = f.id AND ? IN (ff.id, ff.name, ff.field_key) LIMIT 1)`;
}

function compileCondition(condition: SavedSearchCondition): CompiledCondition | string {
  const value = text(condition.value);
  switch (condition.kind) {
    case 'visit_count': case 'purchase_amount': case 'last_activity_at': case 'member_tier': {
      const expected=condition.kind==='member_tier'?'eq':'between';
      if(condition.op!==expected)return 'この比較方法は使えません';
      try{const clause=buildSegmentWhere({operator:'AND',rules:[{type:condition.kind,value:condition.value}]});return {sql:clause.sql,binds:clause.bindings};}
      catch{return '来店・購入・会員ランクの条件を確認してください';}
    }
    case 'name':
      if (!value) return '名前の条件に値がありません';
      if (condition.op === 'eq') return { sql: 'f.display_name = ?', binds: [value] };
      if (condition.op === 'contains') return { sql: containsText('f.display_name'), binds: [value] };
      return '名前で使えない比較方法が指定されています';

    case 'tag':
      if (!value) return 'タグの条件に値がありません';
      if (['has', 'includes', 'eq'].includes(condition.op)) {
        return {
          sql: 'EXISTS (SELECT 1 FROM friend_tags sft WHERE sft.friend_id = f.id AND sft.tag_id = ?)',
          binds: [value],
        };
      }
      if (['not_has', 'excludes', 'ne'].includes(condition.op)) {
        return {
          sql: 'NOT EXISTS (SELECT 1 FROM friend_tags sft WHERE sft.friend_id = f.id AND sft.tag_id = ?)',
          binds: [value],
        };
      }
      return 'タグで使えない比較方法が指定されています';

    case 'field': {
      const key = text(condition.key);
      if (!key) return '友だち情報の条件に項目がありません';
      const expr = friendFieldValueSql();
      /*
        「登録あり／なし」は値を取らない。先にここへ逃がさないと、
        値なしで保存した条件が「値がありません」で止まる。
      */
      if (condition.op === 'exists') {
        return { sql: `(${expr} IS NOT NULL AND ${expr} != '')`, binds: [key, key] };
      }
      if (condition.op === 'not_exists') {
        return { sql: `(${expr} IS NULL OR ${expr} = '')`, binds: [key, key] };
      }
      if (!value) return '友だち情報の条件に値がありません';
      if (condition.op === 'eq' || condition.op === 'equals') {
        return { sql: `${expr} = ?`, binds: [key, value] };
      }
      if (condition.op === 'ne' || condition.op === 'not_equals') {
        return {
          sql: `(${expr} IS NULL OR ${expr} != ?)`,
          binds: [key, key, value],
        };
      }
      if (condition.op === 'contains') {
        return { sql: containsText(expr), binds: [key, value] };
      }
      if (condition.op === 'not_contains') {
        return { sql: `(${expr} IS NULL OR ${excludesText(expr)})`, binds: [key, key, value] };
      }
      /*
        数値・日付・日時の大小比較。値が数値として読めるときは
        CAST して数値比較する（TEXT のままだと "10" < "9" になる）。
        ISO形式の日付・日時は文字列のまま大小比較できるので、
        数値に読めない値は文字列比較へ回す。
      */
      const orderedOps: Record<string, string> = { gte: '>=', gt: '>', lte: '<=', lt: '<' };
      const ordered = orderedOps[condition.op];
      if (ordered) {
        const numeric = Number(value);
        return Number.isFinite(numeric)
          ? { sql: `CAST(${expr} AS REAL) ${ordered} ?`, binds: [key, numeric] }
          : { sql: `${expr} ${ordered} ?`, binds: [key, value] };
      }
      return '友だち情報で使えない比較方法が指定されています';
    }

    case 'status_message':
      if (!value) return 'ステータスメッセージの条件に値がありません';
      if (condition.op === 'eq') return { sql: 'f.status_message = ?', binds: [value] };
      if (condition.op === 'contains') return { sql: containsText('f.status_message'), binds: [value] };
      return 'ステータスメッセージで使えない比較方法が指定されています';

    case 'mark':
      if (!value) return '対応マークの条件に値がありません';
      if (condition.op !== 'eq') return '対応マークで使えない比較方法が指定されています';
      return { sql: 'f.support_mark_id = ?', binds: [value] };

    case 'assignee':
      if (!value) return '担当者の条件に値がありません';
      if (condition.op !== 'eq' && condition.op !== 'ne') {
        return '担当者で使えない比較方法が指定されています';
      }
      { const filter = assigneeFilter('sac', value);
        return { sql: `${condition.op === 'ne' ? 'NOT ' : ''}EXISTS (SELECT 1 FROM chats sac WHERE sac.friend_id = f.id AND ${filter.sql})`, binds: filter.binds };
      }

    case 'chat_status':
      if (!value || !['unread', 'in_progress', 'on_hold', 'resolved'].includes(value)) {
        return '対応状態の条件が正しくありません';
      }
      if (condition.op !== 'eq') return '対応状態で使えない比較方法が指定されています';
      return {
        sql: `COALESCE((SELECT status FROM chats sc WHERE sc.friend_id = f.id), 'resolved') = ?`,
        binds: [value],
      };

    case 'following':
      if (condition.op !== 'eq' || typeof condition.value !== 'boolean') {
        return '友だち状態の条件が正しくありません';
      }
      return { sql: 'f.is_following = ?', binds: [condition.value ? 1 : 0] };

    case 'scenario':
      if (!value) return 'シナリオの条件に値がありません';
      if (condition.op !== 'eq') return 'シナリオで使えない比較方法が指定されています';
      return {
        sql: `EXISTS (
          SELECT 1 FROM friend_scenarios sfs
          WHERE sfs.friend_id = f.id AND sfs.scenario_id = ?
            AND sfs.status IN ('active', 'delivering')
        )`,
        binds: [value],
      };

    case 'event_booking': {
      const sql = `SELECT 1 FROM event_bookings seb
        WHERE seb.friend_id = f.id${value ? ' AND seb.event_id = ?' : ''}`;
      return existence(condition, sql, value ? [value] : []);
    }

    case 'calendar_booking': {
      const sql = `SELECT 1 FROM calendar_bookings scb
        WHERE scb.friend_id = f.id${value ? ' AND scb.status = ?' : ''}
        UNION ALL
        SELECT 1 FROM bookings sb
        WHERE sb.friend_id = f.id${value ? ' AND sb.status = ?' : ''}`;
      return existence(condition, sql, value ? [value, value] : []);
    }

    case 'form': {
      const formId = text(condition.formId) ?? value;
      const sql = `SELECT 1 FROM form_submissions sfsu
        WHERE sfsu.friend_id = f.id${formId ? ' AND sfsu.form_id = ?' : ''}`;
      return existence(condition, sql, formId ? [formId] : []);
    }

    case 'last_activity':
      return dateCondition(
        condition,
        `(SELECT MAX(sml.created_at) FROM messages_log sml
          WHERE sml.friend_id = f.id AND (sml.delivery_type IS NULL OR sml.delivery_type != 'test'))`,
        '最終反応日',
      );

    case 'reminder': {
      const sql = `SELECT 1 FROM friend_reminders sfr
        WHERE sfr.friend_id = f.id${value ? ' AND sfr.reminder_id = ?' : ''}`;
      return existence(condition, sql, value ? [value] : []);
    }

    case 'memo':
      if (condition.op === 'exists') return { sql: "COALESCE(TRIM((SELECT memo_chat.notes FROM chats memo_chat WHERE memo_chat.friend_id = f.id)), '') != ''", binds: [] };
      if (condition.op === 'not_exists') return { sql: "COALESCE(TRIM((SELECT memo_chat.notes FROM chats memo_chat WHERE memo_chat.friend_id = f.id)), '') = ''", binds: [] };
      if (!value) return 'メモの条件に値がありません';
      if (condition.op === 'eq') return { sql: '(SELECT memo_chat.notes FROM chats memo_chat WHERE memo_chat.friend_id = f.id) = ?', binds: [value] };
      if (condition.op === 'contains') return { sql: containsText('(SELECT memo_chat.notes FROM chats memo_chat WHERE memo_chat.friend_id = f.id)'), binds: [value] };
      return 'メモで使えない比較方法が指定されています';

    case 'created_at': {
      return dateCondition(condition, 'f.created_at', '友だち追加日');
    }

    case 'purchase': {
      const sql = `SELECT 1 FROM ec_events see
        WHERE see.friend_id = f.id AND see.event_type LIKE 'ec.order.%'
          ${value ? 'AND see.event_type = ?' : ''}`;
      return existence(condition, sql, value ? [value] : []);
    }

    case 'common_event': {
      if (!value) return '共通イベントの条件に種類がありません';
      return existence(
        condition,
        'SELECT 1 FROM analytics_events sae WHERE sae.friend_id = f.id AND sae.event_type = ?',
        [value],
      );
    }
  }
}

/**
 * 保存条件を友だち一覧のSQLへ変換する。
 *
 * 未対応の条件を黙って落とさない。対象が広がって誤配信につながるため、
 * 使えない理由を返して一覧・配信の実行を止める。
 */
export function compileSavedSearch(conditions: SavedSearchConditions):
  | { ok: true; value: CompiledSavedSearch }
  | { ok: false; error: string } {
  const compileGroup = (items: SavedSearchCondition[], join: ' AND ' | ' OR '): CompiledCondition | string => {
    const clauses: string[] = [];
    const binds: unknown[] = [];
    for (const item of items) {
      const compiled = compileCondition(item);
      if (typeof compiled === 'string') return compiled;
      clauses.push(compiled.sql);
      binds.push(...compiled.binds);
    }
    return { sql: clauses.length ? `(${clauses.join(join)})` : '', binds };
  };

  const groups: string[] = [];
  const binds: unknown[] = [];
  if (conditions.all?.length) {
    const compiled = compileGroup(conditions.all, ' AND ');
    if (typeof compiled === 'string') return { ok: false, error: compiled };
    groups.push(compiled.sql);
    binds.push(...compiled.binds);
  }
  if (conditions.any?.length) {
    const compiled = compileGroup(conditions.any, ' OR ');
    if (typeof compiled === 'string') return { ok: false, error: compiled };
    groups.push(compiled.sql);
    binds.push(...compiled.binds);
  }
  if (conditions.visibility === 'visible_only') groups.push('f.is_hidden = 0');
  if (conditions.visibility === 'hidden_only') groups.push('f.is_hidden = 1');
  if (!groups.length) return { ok: false, error: '実行できる条件がありません' };
  return { ok: true, value: { sql: `(${groups.join(' AND ')})`, binds } };
}
