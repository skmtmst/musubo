// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MilestoneCard, MilestoneLegacyNotice, MilestonePending, MilestonePreviousCards, MilestoneShowAction } from '../components/visit-stamp-milestone-card';
import { choiceWallet, fullWallet, legacyWallet, previousSampleCard, previousWallet, sampleMilestoneCard } from './visit-stamp-milestone-fixtures';
import {
  MILESTONE_FULL_TITLE, MILESTONE_KEEPS_STAMPS, MILESTONE_NONE_YET, MILESTONE_PENDING, MILESTONE_PENDING_LONG, MILESTONE_PENDING_LONG_MS, MILESTONE_PICK_FIRST, initialPick, legacyUseNote, loadAllPreviousCards, previousUsableCount, usablePreviousCards,
} from './visit-stamp-milestone';

/** 句読点ごとに分けて描いた文を、段落の全文で探す。 */
const wholeText = (text: string) => (_: string, el: Element | null) => el?.tagName === 'P' && el.textContent === text;

afterEach(cleanup);

describe('案Aのカード（お客さま）', () => {
  it('スタンプはサーバーの progress を「12 / 20」で出し、説明・種類札・減らない案内を出す', () => {
    const goldCard = {
      ...sampleMilestoneCard,
      name: '最新のカード名',
      settings: {
        ...sampleMilestoneCard.settings,
        tier: 'gold' as const,
        backgroundColor: '#1a5c38',
        backgroundImageUrl: 'https://example.test/images/bg.png',
        instructions: 'ご来店ごとに1個たまります',
      },
    };
    const { container } = render(<MilestoneCard card={goldCard} wallet={choiceWallet} pick={null} onPick={() => {}} />);
    expect(screen.getByRole('heading', { name: '最新のカード名' })).toBeTruthy();
    expect(screen.getByText('ゴールド')).toBeTruthy();
    expect(screen.getByText('12 / 20')).toBeTruthy();
    expect(screen.queryByText('スタンプ 12 / 20')).toBeNull();
    expect(screen.getByText('ご来店ごとに1個たまります')).toBeTruthy();
    expect(container.querySelector('img[src="https://example.test/images/bg.png"]')).not.toBeNull();
    expect(screen.getByText(MILESTONE_KEEPS_STAMPS)).toBeTruthy();
    expect(screen.getByRole('list', { name: '20個中 12個 たまっています' })).toBeTruthy();
    expect(screen.getByText(/2枚目のカード/)).toBeTruthy();
  });

  it('同じマスに2つの特典があれば1つ選ばせ、最初は何も選ばない', () => {
    const onPick = vi.fn();
    render(<MilestoneCard card={sampleMilestoneCard} wallet={choiceWallet} pick={null} onPick={onPick} />);
    const group = screen.getByRole('list', { name: '10個の特典から1つ選ぶ' });
    const buttons = within(group).getAllByRole('radio');
    expect(buttons).toHaveLength(2);
    expect(buttons.every((b) => b.getAttribute('aria-checked') === 'false')).toBe(true);
    fireEvent.click(within(group).getByRole('radio', { name: /デザート/ }));
    expect(onPick).toHaveBeenCalledWith({ issuedCardId: 'issued-2', rewardId: 'r10a' });
  });

  it('使用済み・未到達の特典は押せない', () => {
    render(<MilestoneCard card={sampleMilestoneCard} wallet={choiceWallet} pick={null} onPick={() => {}} />);
    expect((within(screen.getByRole('list', { name: '5個の特典' })).getByRole('radio') as HTMLButtonElement).disabled).toBe(true);
    expect((within(screen.getByRole('list', { name: '20個の特典' })).getByRole('radio') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('あと8個で20個の特典')).toBeTruthy();
  });

  it('満杯のときだけゴールの案内を出す', () => {
    const { rerender } = render(<MilestoneCard card={sampleMilestoneCard} wallet={fullWallet} pick={null} onPick={() => {}} />);
    expect(screen.getByText(MILESTONE_FULL_TITLE)).toBeTruthy();
    rerender(<MilestoneCard card={sampleMilestoneCard} wallet={choiceWallet} pick={null} onPick={() => {}} />);
    expect(screen.queryByText(MILESTONE_FULL_TITLE)).toBeNull();
  });

  it('選択中とサーバーが返した特典だけを初めの選択にする', () => {
    expect(initialPick('issued-2', choiceWallet.rewardGroups!)).toBeNull();
    const selected = choiceWallet.rewardGroups!.map((g) => g.stamps === 10 ? { ...g, status: 'selected' as const, selectedRewardId: 'r10b' } : g);
    expect(initialPick('issued-2', selected)).toEqual({ issuedCardId: 'issued-2', rewardId: 'r10b' });
  });
});

describe('前のカード', () => {
  it('使える特典があるカードだけを出し、件数はマスの数で数える', () => {
    expect(previousUsableCount([previousSampleCard])).toBe(1);
    const usedUp = { ...previousSampleCard, issuedCardId: 'issued-0', rewardGroups: previousSampleCard.rewardGroups.map((g) => ({ ...g, status: 'used' as const })) };
    expect(usablePreviousCards([previousSampleCard, usedUp]).map((c) => c.issuedCardId)).toEqual(['issued-1']);
  });

  it('使える特典が0件で続きも無ければ欄ごと出さない', () => {
    const usedUp = { ...previousSampleCard, rewardGroups: previousSampleCard.rewardGroups.map((g) => ({ ...g, status: 'used' as const })) };
    const { container } = render(<MilestonePreviousCards cards={[usedUp]} pick={null} onPick={() => {}} />);
    expect(container.innerHTML).toBe('');
  });

  it('前のカードの特典はそのカードの発行IDで選ぶ', () => {
    const onPick = vi.fn();
    render(<MilestonePreviousCards cards={previousWallet.previousCards!} pick={null} onPick={onPick} />);
    expect(screen.getByText('前のカードで使える特典 1件')).toBeTruthy();
    expect(screen.getByText('有効期限 2027年4月1日')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('radio', { name: /デザート/ })[0]!);
    expect(onPick).toHaveBeenCalledWith({ issuedCardId: 'issued-1', rewardId: 'r10a' });
  });

  it('21枚目より後のカードも最後まで読み、今のカードは前のカードに入れない', async () => {
    const card = (id: string) => ({ ...previousSampleCard, issuedCardId: id });
    const pages: Record<string, { items: ReturnType<typeof card>[]; nextCursor: string | null }> = {
      first: { items: [card('issued-3'), card('issued-2')], nextCursor: 'p2' },
      p2: { items: [card('issued-1')], nextCursor: null },
    };
    const readPage = vi.fn(async (cursor: string | null) => pages[cursor ?? 'first']!);
    const all = await loadAllPreviousCards(readPage, 'issued-3');
    expect(all.map((c) => c.issuedCardId)).toEqual(['issued-2', 'issued-1']);
    expect(readPage.mock.calls.map(([c]) => c)).toEqual([null, 'p2']);
  });

  it('同じ続きの印が2度返ったら読むのを止める', async () => {
    const readPage = vi.fn(async () => ({ items: [previousSampleCard], nextCursor: 'same' }));
    await loadAllPreviousCards(readPage);
    expect(readPage).toHaveBeenCalledTimes(2);
  });
});

describe('旧ルールの案内と処理中', () => {
  it('種類の今の決まりが案Aで、持っているカードが旧ルールのときだけ出す', () => {
    const { rerender } = render(<MilestoneLegacyNotice card={sampleMilestoneCard} wallet={legacyWallet} latestRule="milestone" />);
    expect(screen.getByRole('note').textContent).toContain('前の決まりのカードです');
    expect(screen.getByRole('note').textContent).toContain('次のカードから新しい決まりになります。');
    rerender(<MilestoneLegacyNotice card={sampleMilestoneCard} wallet={legacyWallet} latestRule={undefined} />);
    expect(screen.queryByRole('note')).toBeNull();
    rerender(<MilestoneLegacyNotice card={sampleMilestoneCard} wallet={choiceWallet} latestRule="milestone" />);
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('減る個数が1つに決まるときだけ個数を書く', () => {
    expect(legacyUseNote([{ stamps: 5 }, { stamps: 5 }])).toBe('このカードは、このまま最後まで使えます。特典を使うと5個減ります。');
    expect(legacyUseNote([{ stamps: 5 }, { stamps: 10 }])).toContain('その特典の個数だけ減ります');
  });

  it('処理中は読み直すだけで、長く続くときは店の人への案内を足す', () => {
    const onReload = vi.fn();
    const { rerender } = render(<MilestonePending long={false} busy={false} onReload={onReload} />);
    expect(screen.getByText(wholeText(MILESTONE_PENDING))).toBeTruthy();
    expect(screen.queryByText(wholeText(MILESTONE_PENDING_LONG))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'もう一度開く' }));
    expect(onReload).toHaveBeenCalled();
    rerender(<MilestonePending long busy={false} onReload={onReload} />);
    expect(screen.getByText(wholeText(MILESTONE_PENDING_LONG))).toBeTruthy();
  });
});

describe('並びと下の帯', () => {
  it('前のカードの特典は、今のカードのまだ使えない特典より上に出す', () => {
    render(<MilestoneCard card={sampleMilestoneCard} wallet={previousWallet} pick={null} onPick={() => {}}
      previous={<MilestonePreviousCards cards={previousWallet.previousCards!} pick={null} onPick={() => {}} />} />);
    const previous = screen.getByRole('region', { name: '前のカード' });
    const rest = screen.getByRole('list', { name: 'まだ使えない特典・使い終えた特典' });
    expect(previous.compareDocumentPosition(rest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('使える特典が1つも無ければボタンを出さず、たまると使えると知らせる', () => {
    render(<MilestoneShowAction pick={null} wallet={{ ...previousWallet, previousCards: [] }} previous={[]} busy={false} onShow={() => {}} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(MILESTONE_NONE_YET)).toBeTruthy();
  });

  it('使える特典があって選んでいなければ、理由を添えて押せない形にする', () => {
    const onShow = vi.fn();
    const { rerender } = render(<MilestoneShowAction pick={null} wallet={choiceWallet} previous={[]} busy={false} onShow={onShow} />);
    const button = screen.getByRole('button', { name: /選んだ特典を店員に見せる/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-describedby')).toBe('milestone-show-reason');
    expect(screen.getByText(MILESTONE_PICK_FIRST)).toBeTruthy();
    rerender(<MilestoneShowAction pick={{ issuedCardId: 'issued-2', rewardId: 'r10a' }} wallet={choiceWallet} previous={[]} busy={false} onShow={onShow} />);
    fireEvent.click(screen.getByRole('button', { name: /選んだ特典を店員に見せる/ }));
    expect(onShow).toHaveBeenCalled();
    expect(screen.queryByText(MILESTONE_PICK_FIRST)).toBeNull();
  });

  it('前のカードにだけ使える特典があるときもボタンを出す', () => {
    render(<MilestoneShowAction pick={null} wallet={previousWallet} previous={previousWallet.previousCards} busy={false} onShow={() => {}} />);
    expect(screen.getByRole('button', { name: /選んだ特典を店員に見せる/ })).toBeTruthy();
  });

  it('店の人への案内は1分で出す', () => {
    expect(MILESTONE_PENDING_LONG_MS).toBe(60 * 1000);
  });
});

it('前のカードに19個あり特典が未到達でも今の数を出す', () => {
 const card = {...previousSampleCard, progress:19, balance:19, rewardGroups:previousSampleCard.rewardGroups.map(g=>({...g,status:g.stamps===20?'unreached' as const:'used' as const}))};
 render(<MilestonePreviousCards cards={[card]} pick={null} onPick={()=>{}} />);
 expect(screen.getByText('19 / 20')).toBeTruthy();
});
