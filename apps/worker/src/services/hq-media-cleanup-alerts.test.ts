import {expect,it,vi} from 'vitest';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import {pruneHqMediaCleanupJobs,queueHqMediaCleanupAlert,reportOneHqMediaCleanupAlert} from './hq-media-cleanup-alerts.js';
import {reportHarnessErrorToSlack} from './codex-slack-relay.js';
vi.mock('./codex-slack-relay.js',()=>({reportHarnessErrorToSlack:vi.fn(async()=>true)}));
import {safeCleanupDiagnostic} from './slack-error-summary.js';

it('完了行を25件ずつ片付け、未通知・未完了・手動判断の行は残す',async()=>{
  const t=createTestD1({foreignKeys:true});
  try{
    t.raw.exec("INSERT INTO tenants(id,name) VALUES('gc','fixture')");
    const insert=t.raw.prepare("INSERT INTO hq_media_cleanup_jobs(id,tenant_id,media_id,kind,subject_id,keys_json,state,finished_at) VALUES(?,'gc',?,'reservation',?,'[]',?,'2000-01-01')");
    for(let i=0;i<30;i++)insert.run(`done-${i}`,`media-${i}`,`subject-${i}`,'done');
    insert.run('manual','manual','manual','manual');insert.run('pending','pending','pending','pending');
    const job=await t.db.prepare("SELECT * FROM hq_media_cleanup_jobs WHERE id='done-0'").first();
    await queueHqMediaCleanupAlert(t.db,job as never,'CLEANUP_RETRY_REQUIRED',0,1);
    await pruneHqMediaCleanupJobs(t.db,new Date('2030-01-01'));
    expect(t.raw.prepare("SELECT COUNT(*) AS n FROM hq_media_cleanup_jobs WHERE state='done'").get()).toEqual({n:5});
    expect(t.raw.prepare("SELECT id FROM hq_media_cleanup_jobs WHERE id='done-0'").get()).toBeDefined();
    await pruneHqMediaCleanupJobs(t.db,new Date('2030-01-01'));
    expect(t.raw.prepare("SELECT COUNT(*) AS n FROM hq_media_cleanup_jobs").get()).toEqual({n:3});
  }finally{t.raw.close();}
});
it('通知に出せるのは固定の理由コードと回数だけで、自由文を出さない',()=>{
  const base={source:'worker' as const,message:'hq_media_cleanup_held'};
  expect(safeCleanupDiagnostic({...base,cleanup:{reason:'MEDIA_IN_USE',holds:3,failures:0}})).toBe('reason=MEDIA_IN_USE; holds=3; failures=0');
  expect(safeCleanupDiagnostic({...base,cleanup:{reason:'synthetic-private-message',holds:3,failures:0}})).toBeUndefined();
  expect(safeCleanupDiagnostic({...base,cleanup:{reason:'MEDIA_IN_USE',holds:NaN,failures:0}})).toBeUndefined();
});
it('通知台帳に例外の本文や保存先を入れず、理由と回数を残す',async()=>{
  const t=createTestD1({foreignKeys:true});
  try{
    t.raw.exec("INSERT INTO tenants(id,name) VALUES('notification','fixture');INSERT INTO hq_media_cleanup_jobs(id,tenant_id,media_id,kind,subject_id,keys_json) VALUES('notification-job','notification','private-fixture-id','reservation','subject','[]')");
    const job=await t.db.prepare("SELECT * FROM hq_media_cleanup_jobs WHERE id='notification-job'").first();
    await queueHqMediaCleanupAlert(t.db,job as never,'synthetic text with private path',1,0);
    expect(t.raw.prepare('SELECT reason_code,hold_count,failure_count FROM hq_media_cleanup_alerts').get()).toEqual({reason_code:'CLEANUP_UNKNOWN_ERROR',hold_count:1,failure_count:0});
    expect(t.raw.prepare("SELECT alert_count FROM hq_media_cleanup_jobs WHERE id='notification-job'").get()).toEqual({alert_count:1});
  }finally{t.raw.close();}
});

it('既存のエラー報告と要対応の経路へ固定コードと回数だけ渡し、通知済みを記録する',async()=>{
  const t=createTestD1({foreignKeys:true});
  try{
    t.raw.exec("INSERT INTO tenants(id,name) VALUES('report','fixture');INSERT INTO hq_media_cleanup_jobs(id,tenant_id,media_id,kind,subject_id,keys_json) VALUES('report-job','report','private-resource-marker','reservation','subject','[]')");
    const job=await t.db.prepare("SELECT * FROM hq_media_cleanup_jobs WHERE id='report-job'").first();
    await queueHqMediaCleanupAlert(t.db,job as never,'CLEANUP_RETRY_REQUIRED',0,3);
    await reportOneHqMediaCleanupAlert({DB:t.db,SLACK_BOT_TOKEN:'synthetic',SLACK_ERROR_CHANNEL_ID:'synthetic-errors',SLACK_TASK_CHANNEL_ID:'synthetic-tasks'});
    const report=vi.mocked(reportHarnessErrorToSlack).mock.calls.at(-1)![1];
    expect(report).toMatchObject({source:'worker',message:'hq_media_cleanup_manual_review',cleanup:{reason:'CLEANUP_RETRY_REQUIRED',holds:0,failures:3}});
    expect(JSON.stringify(report)).not.toContain('private-resource-marker');
    expect(t.raw.prepare('SELECT COUNT(*) AS n FROM hq_media_cleanup_alerts WHERE reported_at IS NULL').get()).toEqual({n:0});
  }finally{t.raw.close();}
});
