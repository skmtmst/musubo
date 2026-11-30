CREATE TABLE account_style_preferences (
  line_account_id TEXT NOT NULL REFERENCES line_accounts(id) ON DELETE CASCADE,
  style TEXT NOT NULL,
  answers_json TEXT NOT NULL CHECK(json_valid(answers_json)),
  cards_json TEXT CHECK(cards_json IS NULL OR json_valid(cards_json)),
  metrics_json TEXT CHECK(metrics_json IS NULL OR json_valid(metrics_json)),
  PRIMARY KEY(line_account_id, style)
);
INSERT INTO account_style_preferences(line_account_id, style, answers_json, cards_json, metrics_json)
SELECT line_account_id, style, answers_json, cards_json, metrics_json FROM account_styles;
