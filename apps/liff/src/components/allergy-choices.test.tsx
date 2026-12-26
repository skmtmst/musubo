// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import AllergyField from './allergy-choices.js';
import type { AllergyDraft } from '../lib/allergy-choice.js';

const sheetLoad = vi.hoisted(() => ({ calls: 0, offline: false }));
vi.mock('./allergy-sheet.js', async (importOriginal) => {
  sheetLoad.calls += 1;
  if (sheetLoad.offline) throw new Error('offline');
  return importOriginal();
});

beforeEach(() => { sheetLoad.calls = 0; sheetLoad.offline = false; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function Field({ initial }: { initial: AllergyDraft }) {
  const [value, setValue] = useState(initial);
  return <AllergyField id="allergy" options={['卵', '乳']} value={value} onChange={setValue} />;
}
const picked: AllergyDraft = { picked: ['卵'], otherOn: false, otherText: '' };

it('窓を読めない時も閉じられ、選んだ物は消えず、もう一度押すと選んだ物が選ばれた窓が出る', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  sheetLoad.offline = true;
  render(<Field initial={picked} />);
  fireEvent.click(screen.getByRole('button', { name: /卵/ }));
  await screen.findByRole('alert');
  fireEvent.click(screen.getAllByRole('button', { name: '閉じる' }).at(-1)!);
  expect(screen.queryByRole('dialog')).toBeNull();
  sheetLoad.offline = false;
  const picker = screen.getByRole('button', { name: /卵/ });
  expect(picker).toHaveProperty('disabled', false);
  fireEvent.click(picker);
  expect(await screen.findByRole('checkbox', { name: '卵' })).toHaveProperty('checked', true);
  expect(screen.getByRole('checkbox', { name: '乳' })).toHaveProperty('checked', false);
});
