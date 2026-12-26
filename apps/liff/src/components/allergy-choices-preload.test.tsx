// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import AllergyField from './allergy-choices.js';
import type { AllergyDraft } from '../lib/allergy-choice.js';

const sheetLoad = vi.hoisted(() => ({ calls: 0 }));
vi.mock('./allergy-sheet.js', async (importOriginal) => {
  sheetLoad.calls += 1;
  return importOriginal();
});

beforeEach(() => { sheetLoad.calls = 0; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function Field({ initial }: { initial: AllergyDraft }) {
  const [value, setValue] = useState(initial);
  return <AllergyField id="allergy" options={['卵', '乳']} value={value} onChange={setValue} />;
}
const picked: AllergyDraft = { picked: ['卵'], otherOn: false, otherText: '' };

it('押す前に、手が空いた時に窓を読んでおく', async () => {
  render(<Field initial={picked} />);
  await waitFor(() => expect(sheetLoad.calls).toBeGreaterThan(0));
  fireEvent.click(screen.getByRole('button', { name: /卵/ }));
  expect(await screen.findByRole('checkbox', { name: '卵' })).toHaveProperty('checked', true);
});
