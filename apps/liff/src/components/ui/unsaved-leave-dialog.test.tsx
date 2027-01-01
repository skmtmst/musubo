// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import UnsavedLeaveDialog from './unsaved-leave-dialog.js';

afterEach(cleanup);
it.each(['move', 'close', 'switch'] as const)('%sは消える方を左、安全な方を右にし、EscとTabで入力を守る', action => {
  const discard = vi.fn(), stay = vi.fn();
  render(<UnsavedLeaveDialog open subject="振込先" action={action} onConfirm={discard} onCancel={stay} />);
  const buttons = screen.getAllByRole('button');
  expect(buttons.map(button => button.textContent)).toEqual([`保存せずに${action === 'move' ? '移る' : action === 'close' ? '閉じる' : '切り替える'}`, '編集を続ける']);
  expect(document.activeElement).toBe(buttons[1]);
  expect(buttons[0].getAttribute('data-dialog-action')).toBe('secondary');
  expect(buttons[1].getAttribute('data-dialog-action')).toBe('primary');
  expect(buttons.filter(button => button.getAttribute('data-dialog-action') === 'primary')).toHaveLength(1);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(stay).toHaveBeenCalledTimes(1);
  expect(discard).not.toHaveBeenCalled();
  fireEvent.keyDown(buttons[1], { key: 'Tab' });
  expect(document.activeElement).toBe(buttons[0]);
  fireEvent.click(buttons[0]);
  expect(discard).toHaveBeenCalledTimes(1);
});
