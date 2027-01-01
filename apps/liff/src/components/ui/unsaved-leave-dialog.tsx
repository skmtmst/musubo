import ConfirmDialog from './confirm-dialog.js';

export default function UnsavedLeaveDialog({ open, subject = '入力した内容', action = 'move', busy = false, onConfirm, onCancel }: {
  open: boolean;
  subject?: string;
  action?: 'move' | 'close' | 'switch';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const verb = action === 'close' ? '閉じる' : action === 'switch' ? '切り替える' : '移る';
  return <ConfirmDialog open={open} title="保存していない変更があります" description={`このまま${verb}と、${subject}が消えます。`} confirmLabel={`保存せずに${verb}`} cancelLabel="編集を続ける" primaryAction="cancel" busy={busy} onConfirm={onConfirm} onCancel={onCancel} />;
}
