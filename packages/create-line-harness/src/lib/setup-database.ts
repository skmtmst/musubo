import { createDatabase, ExistingDatabaseError, type DatabaseProgress } from '../steps/database.js';

export interface SetupDatabaseProgress extends DatabaseProgress {
  accountId: string;
  updatedAt: string;
}

export interface SetupDatabaseState {
  projectName?: string;
  accountId?: string;
  d1DatabaseId?: string;
  d1DatabaseName?: string;
  databaseSetup?: SetupDatabaseProgress;
  databaseSetupHistory?: SetupDatabaseProgress[];
}

const STAGES: Record<DatabaseProgress['stage'], string> = {
  created: '作成済み・初期化前', initializing: '初期化の適用中', recording: '適用記録の保存中',
  verifying: '検証中', ready: '初期化・適用記録・検証済み（setup工程の完了とは別）',
};

export class SetupDatabaseStoppedError extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = 'SetupDatabaseStoppedError';
  }
}

function recoveryMessage(state: SetupDatabaseState, existing?: ExistingDatabaseError): string {
  const progress = state.databaseSetup;
  return [
    'D1の準備を安全に停止しました。SQLの再適用・DBの削除・既存DBの自動引き受けは行いません。',
    `今回の対象: アカウント ${state.accountId} / 名前 ${state.projectName}`,
    ...(progress ? [`作成したD1: UUID ${progress.databaseId} / 名前 ${progress.databaseName} / アカウント ${progress.accountId}`,
      `記録した段階: ${STAGES[progress.stage]}${progress.operation ? `（${progress.operation}）` : ''}。処理中の段階は完了を保証しません。`]
      : ['記録した段階: 不明（保存された作成記録がありません）。']),
    ...(existing ? [`今回見つかった既存D1: UUID ${existing.databaseId} / 名前 ${existing.databaseName}。記録のUUIDと一致しても引き受けません。`] : []),
    '記録: .line-harness-setup.json。保存できない場合は、このUUID・名前・アカウント・段階を控えてください。',
    '手動復旧: 1. 対象アカウントとUUID、現在のスキーマ・適用記録を確認します。',
    '2. D1のバックアップを確保し、復元できることと復元によって失われるデータの範囲を確認します。',
    '3. 復元先・手順・影響範囲をDB管理者/オーナーへ示し、明示的な承認と実行担当の指定を受けます。',
    '4. 承認された手順だけを担当者が手動で実施し、復旧後に状態を検証します。記録を消してsetupを再実行したり、古いSQLを流し直したりしないでください。',
    'musuboの運用では AGENTS.md / docs/DEPLOY-GATE.md のバックアップ・承認経路に従ってください。',
    '自動再開はローンチ後の対応です。',
  ].join('\n');
}

/** UUIDの記録は完了印ではない。同名DBの再試行でもcreateDatabaseの拒否を必ず通す。 */
export async function createSetupDatabase(
  repoDir: string, state: SetupDatabaseState, save: () => void,
): Promise<{ databaseId: string; databaseName: string }> {
  if (!state.accountId || !state.projectName) throw new Error('D1作成前にアカウントと名前を確認してください');
  try {
    return await createDatabase(repoDir, state.projectName, progress => {
      const previous = state.databaseSetup;
      if (previous && (previous.databaseId !== progress.databaseId || previous.accountId !== state.accountId)) {
        state.databaseSetupHistory = [...(state.databaseSetupHistory ?? []), previous];
      }
      state.databaseSetup = { ...progress, accountId: state.accountId!, updatedAt: new Date().toISOString() };
      state.d1DatabaseId = progress.databaseId;
      state.d1DatabaseName = progress.databaseName;
      save();
    });
  } catch (error) {
    if (!state.databaseSetup && !(error instanceof ExistingDatabaseError)) throw error;
    throw new SetupDatabaseStoppedError(recoveryMessage(state, error instanceof ExistingDatabaseError ? error : undefined), error);
  }
}
