import { HqMediaError } from './hq-media-errors.js';

/** 現行の本文、予約と送信履歴、旧版を一緒に確認する。読めない表を0件扱いにしない。 */
const SOURCES: ReadonlyArray<[string, string[]]> = [
  ['templates',['message_content','draft_message_content']], ['template_versions',['message_content','message_bubbles_json']],
  ['broadcast_message_assets',['payload_json','draft_payload_json']], ['broadcast_asset_versions',['payload_json']],
  ['broadcasts',['message_content','message_bubbles_json']], ['broadcast_variants',['messages_json']],
  ['broadcast_execution_contexts',['execution_request_json']], ['hq_broadcast_runs',['input_json']],
  ['scenario_steps',['message_content','message_bubbles_json']], ['scenario_versions',['steps_snapshot','actions_snapshot']],
  ['rich_menu_pages',['image_r2_key']], ['nen_columns',['image_url']], ['events',['image_url','og_image_url']],
  ['event_versions',['snapshot_json']], ['webinars',['video_prefix']],
  ['forms',['layout','og_image_url','on_submit_message_content']], ['form_versions',['layout','og_image_url','on_submit_message_content']],
  ['hq_template_versions',['definition_json']], ['auto_replies',['response_content','actions_json']],
  ['auto_reply_versions',['definition_snapshot']], ['visit_stamp_cards',['settings_json']],
  ['messages_log',['content']], ['message_templates',['message_content']], ['common_action_versions',['action_config']],
  ['nen_delivery_jobs',['payload','campaign_snapshot']], ['hq_support_messages',['attachment_keys']],
  ['menus',['photo_media_id']], ['staff',['photo_media_id']],
  ['booking_settings',['store_photo_media_id','store_photo_interior_media_id','store_photo_waiting_media_id']],
];

export async function assertHqMediaUnused(db: D1Database, mediaId: string, keys: string[], identity = true): Promise<void> {
  const tokens = [...new Set([...keys, ...(identity ? [mediaId,`/media/${mediaId}/content`,`/api/hq/media/hqm-${mediaId}/content`] : [])])].filter(Boolean);
  if (!tokens.length) throw new HqMediaError('USAGE_UNVERIFIED',409,'使用先を確認できないため、削除を保留しました');
  try {
    const tests = SOURCES.map(([table,columns]) => `EXISTS(SELECT 1 FROM ${table} s JOIN tokens ON ${columns.map(column=>`EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(s.${column}) THEN s.${column} ELSE json_quote(COALESCE(s.${column},'')) END) text WHERE text.type='text' AND instr(replace(text.value,char(92)||'/','/'),tokens.value)>0)`).join(' OR ')})`);
    const row = await db.prepare(`WITH tokens AS (SELECT value FROM json_each(?)) SELECT ${tests.join(' OR ')} AS used`)
      .bind(JSON.stringify(tokens)).first<{used:number}>();
    if (!row) throw new Error('usage_not_read');
    if (row.used) throw new HqMediaError('MEDIA_IN_USE',409,'送信履歴・予約・使用先があるため消せません。アーカイブしてください');
    if(!identity && await db.prepare("SELECT 1 FROM media_usages WHERE media_id=? AND ref_kind NOT IN ('template','broadcast','rich_menu','scenario_step','nen_column','event','webinar','form','booking_menu','booking_staff','booking_settings','auto_reply','visit_stamp_card') LIMIT 1").bind(mediaId).first())throw new HqMediaError('USAGE_UNVERIFIED',409,'使用先の記録を確認できないため削除を保留しました');
    if (identity && await db.prepare('SELECT 1 FROM media_usages WHERE media_id=? LIMIT 1').bind(mediaId).first()) {
      throw new HqMediaError('MEDIA_IN_USE',409,'使用先の記録があるため消せません。アーカイブしてください');
    }
  } catch (error) {
    if(error instanceof HqMediaError) throw error;
    throw new HqMediaError('USAGE_UNVERIFIED',409,'使用先を確認できないため、削除を保留しました');
  }
}
