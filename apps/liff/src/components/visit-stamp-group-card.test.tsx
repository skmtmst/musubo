// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { VisitStampCard, VisitStampIssuedCard, VisitStampRewardGroup, VisitStampWallet } from '@line-crm/shared';
import { MilestoneCard, MilestonePreviousCards, MilestoneQrResult } from './visit-stamp-milestone-card.js';
import { groupText, initialPick, showBarState } from '../pages/visit-stamp-milestone.js';

afterEach(cleanup);
const group = (stamps: number, status: VisitStampRewardGroup['status'], rewards: VisitStampRewardGroup['rewards']): VisitStampRewardGroup => ({ stamps, status, rewards, selectedRewardId: null, redemptionId: null });
const elsewhere = group(5, 'available', [{ id: 'cafe', name: 'ドリンク 1杯', stamps: 5, storeNames: ['本館レストラン', '新館カフェ'] }]);
const here = group(3, 'available', [{ id: 'here', name: 'コーヒー 1杯', stamps: 3 }]);
const card = { id: 'g', name: 'ホテルグループ カード', storeNames: ['本館レストラン', '新館カフェ', '温泉ラウンジ'], settings: { rewards: [] } } as unknown as VisitStampCard;
const wallet = { cardId: 'g', friendId: 'f', balance: 6, earnedTotal: 6, expiresAt: null, rewardRule: 'milestone', issuedCardId: 'i1', progress: 6, slotCount: 10, rewardGroups: [here, elsewhere] } as VisitStampWallet;

it('使える店を出し、ほかの店だけの特典は押せずに使える店の名前を出す', () => {
  const onPick = vi.fn();
  render(<MilestoneCard card={card} wallet={wallet} pick={null} onPick={onPick} />);
  expect(screen.getByText('本館レストラン・新館カフェ・温泉ラウンジ')).toBeTruthy();
  const list = screen.getByRole('list', { name: '5個の特典' });
  expect((within(list).getByRole('radio') as HTMLButtonElement).disabled).toBe(true);
  expect(within(list).getByText('本館レストラン・新館カフェで使えます')).toBeTruthy();
  expect(screen.getByText('ほかの店で')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'コーヒー 1杯' }));
  expect(onPick).toHaveBeenCalledWith({ issuedCardId: 'i1', rewardId: 'here' });
});

it('この店で使える特典が無ければ、店員に見せるボタンを出さない', () => {
  expect(showBarState(null, [elsewhere], [])).toBe('none');
  expect(showBarState(null, [elsewhere, here], [])).toBe('pick');
  expect(showBarState(null, [], [{ rewardGroups: [elsewhere] } as VisitStampIssuedCard])).toBe('none');
  expect(initialPick('i1', [{ ...elsewhere, status: 'selected', selectedRewardId: 'cafe' }])).toBeNull();
});

it('同じマスに1つだけこの店の特典がある時は「1つ選ぶ」と言わない', () => {
  expect(groupText({ ...here, rewards: [...here.rewards, ...elsewhere.rewards] }, 6)).toEqual({ title: '3個の特典', note: '使えます' });
});

it('前のカードと QR の後にも、同じ案内を出す', () => {
  render(<MilestonePreviousCards cards={[{ issuedCardId: 'i0', ordinal: 1, progress: 10, expiresAt: null, rewardGroups: [elsewhere] } as unknown as VisitStampIssuedCard]} pick={null} onPick={() => {}} />);
  expect(screen.getByText('本館レストラン・新館カフェで使えます')).toBeTruthy();
  cleanup();
  render(<MilestoneQrResult card={card} wallet={wallet} awarded={1} />);
  expect(screen.getByText('使える店')).toBeTruthy();
});
