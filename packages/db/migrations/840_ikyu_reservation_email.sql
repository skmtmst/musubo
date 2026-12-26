-- 一休の予約メールを取り込めるようにする。通知は from_agent_r@ikyu.com から届く（新規・変更・取消とも同じ）。
-- 標準の一休の行だけを対象にし、店が足した媒体には触れない。
UPDATE rt_media
  SET is_active = 1,
      sender_addresses = CASE WHEN EXISTS (
        SELECT 1 FROM json_each(rt_media.sender_addresses) WHERE lower(CAST(value AS TEXT)) = 'from_agent_r@ikyu.com'
      ) THEN sender_addresses ELSE json_insert(sender_addresses, '$[#]', 'from_agent_r@ikyu.com') END
  WHERE id = 'media-ikyu' AND code = 'ikyu' AND tenant_id IS NULL;

-- Gmail の自動転送を申請したアドレス。店が、自分の店の Gmail からの申請かを見比べるために出す。
ALTER TABLE rt_media_verifications ADD COLUMN requester TEXT;

-- 予約サイトの店舗番号。この番号の予約だけを店へ取り込む。空なら最初の予約で覚えた番号を使う。
ALTER TABLE rt_store_media_links ADD COLUMN store_code TEXT;
