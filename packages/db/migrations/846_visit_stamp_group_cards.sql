-- 来店スタンプの共通カード（統括で作り、選んだ店で同じカード・同じ数を使う）。追加だけで、今のカードと数は変えない。
-- 共通カードの印。統括が決めた「店が変えてよい範囲」を持つ。NULL は今までどおりの店のカード。
ALTER TABLE visit_stamp_cards ADD COLUMN group_policy_json TEXT CHECK(group_policy_json IS NULL OR json_valid(group_policy_json));

-- 共通カードを使う店。1つの店が使える共通カードは1枚。店が独自に決めるたまり方・ボーナス・店だけの特典を持つ。
CREATE TABLE visit_stamp_group_stores (
  line_account_id TEXT PRIMARY KEY REFERENCES line_accounts(id),
  card_id TEXT NOT NULL REFERENCES visit_stamp_cards(id),
  rules_json TEXT NOT NULL CHECK(json_valid(rules_json)),
  previous_card_id TEXT REFERENCES visit_stamp_cards(id),
  -- 数を移す元の、店のカードの種類（ノーマルから順）。
  previous_chain_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(previous_chain_json)),
  transfer_mode TEXT NOT NULL CHECK(transfer_mode IN ('move','zero')),
  version INTEGER NOT NULL DEFAULT 1,
  joined_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE INDEX visit_stamp_group_stores_card ON visit_stamp_group_stores(card_id);

-- 店のカードから共通カードへ、また同じ人の2枚の財布を1枚へ移した記録。同じ財布は1回の参加につき1度だけ移す。
CREATE TABLE visit_stamp_transfers (
  id TEXT PRIMARY KEY,
  reason TEXT NOT NULL CHECK(reason IN ('store_card','same_person')),
  from_card_id TEXT NOT NULL REFERENCES visit_stamp_cards(id),
  from_friend_id TEXT NOT NULL,
  to_card_id TEXT NOT NULL REFERENCES visit_stamp_cards(id),
  line_account_id TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount>=0),
  occasion TEXT NOT NULL,
  -- 使い終わった特典の個数・ゴール回数・ランク（ノーマル=0）。carried は上のランクへ移る時に一緒に運ぶ、共通カードの今の個数。
  used_stamps_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(used_stamps_json)),
  completed_goals INTEGER NOT NULL DEFAULT 0 CHECK(completed_goals>=0),
  stage INTEGER NOT NULL DEFAULT 0 CHECK(stage>=0),
  carried INTEGER NOT NULL DEFAULT 0 CHECK(carried>=0),
  -- 閉じた店のカードと、共通カードへ載せた操作。移した後に、移す前の記録を訂正した時に使う。
  from_issue_id TEXT,
  operation_id TEXT,
  prepared_at TEXT,
  applied_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(from_card_id,from_friend_id,occasion)
);
CREATE INDEX visit_stamp_transfers_to ON visit_stamp_transfers(to_card_id);
CREATE INDEX visit_stamp_transfers_issue ON visit_stamp_transfers(from_issue_id) WHERE from_issue_id IS NOT NULL;
