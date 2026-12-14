-- 統括から配ったクーポンが、店でどのクーポンになったかを残す（統括のクーポン一覧の「配った数」「使われた数」）。
-- 列を足すだけ。今までの配布の行は空のまま（数えられないので画面では「—」）。
ALTER TABLE hq_template_distribution_results ADD COLUMN target_asset_id TEXT;
