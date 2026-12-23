export interface ActionBody {
  hook?: string;
  stepId?: string | null;
  choiceIndex?: number | null;
  actionType?: string;
  config?: unknown;
  condition?: unknown;
  /** 複製のときの複製元。元の条件に入っていた保管済みの項目を引き継ぐ。 */
  copiedFromScenarioId?: string | null;
  repeatOnRefire?: boolean;
  sortOrder?: number;
}
