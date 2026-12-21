export type HqCleanupJob={
  id:string;tenant_id:string;media_id:string;kind:'media'|'publication'|'version'|'reservation';
  subject_id:string;keys_json:string;scan_json:string|null;tokens_json:string;
  lease_token:string|null;destructive_started:number;state:string;attempts:number;
  hold_count:number;failure_count:number;alert_count:number;
};
