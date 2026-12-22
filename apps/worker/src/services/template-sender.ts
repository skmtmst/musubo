import { hasTemplateDraft,type TemplateRow } from '@line-crm/db';
export function storedTemplateSender(row:TemplateRow,draft=true){
 const pending=draft&&hasTemplateDraft(row);
 return {sender_id:pending?row.draft_sender_id??null:row.sender_id??null,sender_snapshot_json:pending?row.draft_sender_snapshot_json??null:row.sender_snapshot_json??null,line_account_id:row.line_account_id};
}
export function templateSenderResponse(row:TemplateRow,draft=true){
 const stored=storedTemplateSender(row,draft);
 return {senderId:stored.sender_id,sender:stored.sender_snapshot_json?JSON.parse(stored.sender_snapshot_json):null};
}
