export const HOTEL_BOOKING_PRICE_FENCE_SQL = `AND EXISTS (
  SELECT 1
    FROM menus m
    INNER JOIN account_styles a
      ON a.line_account_id = m.line_account_id
     AND a.style = 'hotel'
     AND a.selection_mode = 'configured'
     AND a.selected_at IS NOT NULL
    INNER JOIN account_settings ast
      ON ast.line_account_id = m.line_account_id
     AND ast.key = 'hotel_omakase_staff_id'
     AND TRIM(ast.value) != ''
    INNER JOIN staff s
      ON s.id = ? AND s.line_account_id = m.line_account_id
     AND s.is_active = 1 AND s.deleted_at IS NULL
     AND s.id != ast.value
    INNER JOIN staff_menus sm
      ON sm.menu_id = m.id AND sm.staff_id = s.id AND sm.is_offered = 1
   WHERE m.id = ?
     AND m.line_account_id = ?
     AND m.is_active = 1
     AND m.deleted_at IS NULL
     AND m.price_mode = ?
     AND COALESCE(
       CASE WHEN m.price_mode = 'fixed' THEN (
         SELECT dr.price
           FROM booking_daily_rates dr
          WHERE dr.line_account_id = m.line_account_id
            AND dr.menu_id = m.id
            AND dr.staff_id = s.id
            AND dr.target_date = ?
       ) END,
       sm.override_price,
       CASE WHEN m.price_mode = 'fixed' THEN m.base_price ELSE 0 END
     ) = ?
     AND COALESCE(sm.override_duration_minutes, m.duration_minutes) = ?
     AND (CASE WHEN ? = 1 THEN COALESCE(s.nomination_fee, 0) ELSE 0 END) = ?
)`;

export const HOTEL_UNASSIGNED_CAPACITY_GUARD_SQL = `AND NOT EXISTS (
  SELECT 1
    FROM (
      SELECT
        json_extract(raw.j, '$.accountId') AS account_id,
        json_extract(raw.j, '$.omakaseStaffId') AS omakase_id,
        json_extract(raw.j, '$.staffId') AS target_staff_id,
        json_extract(raw.j, '$.menuId') AS target_menu_id,
        json_extract(raw.j, '$.start') AS win_start,
        json_extract(raw.j, '$.end') AS win_end,
        json_extract(raw.j, '$.excludeBookingId') AS exclude_id,
        json_extract(raw.j, '$.excludeWaitlistId') AS exclude_waitlist_id
      FROM (SELECT ? AS j) raw
    ) ctx
   WHERE ctx.omakase_id IS NOT NULL
     AND ctx.omakase_id != ''
     AND ctx.omakase_id != '__none__'
     AND EXISTS (
       WITH occupied AS MATERIALIZED (
         SELECT id,line_account_id,staff_id,menu_id,starts_at,block_ends_at,'confirmed' AS status
         FROM booking_slot_allocations
         WHERE line_account_id=ctx.account_id
           AND julianday(starts_at) < julianday(ctx.win_end) AND julianday(block_ends_at) > julianday(ctx.win_start)
           AND (ctx.exclude_id IS NULL OR id!=ctx.exclude_id)
           AND (ctx.exclude_waitlist_id IS NULL OR COALESCE(waitlist_id,'')!=ctx.exclude_waitlist_id)
       )
       SELECT 1 FROM occupied legacy
        WHERE julianday(legacy.starts_at)<julianday(ctx.win_end)
          AND julianday(legacy.block_ends_at)>julianday(ctx.win_start)
          AND (legacy.staff_id=ctx.omakase_id OR ctx.target_staff_id=ctx.omakase_id)
          AND ( (legacy.staff_id=ctx.omakase_id AND NOT EXISTS (
            SELECT 1 FROM staff_menus old_rooms JOIN staff old_room ON old_room.id=old_rooms.staff_id
            WHERE old_rooms.menu_id=legacy.menu_id AND old_rooms.is_offered=1
              AND old_room.line_account_id=ctx.account_id AND old_room.is_active=1 AND old_room.deleted_at IS NULL AND old_room.id!=ctx.omakase_id
          )) OR EXISTS (
            SELECT 1 FROM staff_menus target_offer
            JOIN staff_menus old_offer ON old_offer.staff_id=target_offer.staff_id AND old_offer.menu_id=legacy.menu_id AND old_offer.is_offered=1
            JOIN staff room ON room.id=target_offer.staff_id AND room.line_account_id=ctx.account_id AND room.is_active=1 AND room.deleted_at IS NULL
            WHERE target_offer.menu_id=ctx.target_menu_id AND target_offer.is_offered=1 AND room.id!=ctx.omakase_id
          ))
       UNION ALL
       SELECT 1
         FROM (
           SELECT julianday(ctx.win_start) AS pt
           UNION
           SELECT julianday(bp.starts_at) AS pt
             FROM occupied bp
            WHERE bp.line_account_id = ctx.account_id
              AND bp.status IN ('requested', 'confirmed')
              AND (ctx.exclude_id IS NULL OR bp.id != ctx.exclude_id)
              AND julianday(bp.starts_at) > julianday(ctx.win_start)
              AND julianday(bp.starts_at) < julianday(ctx.win_end)
         ) pts
         INNER JOIN menus mp
           ON mp.line_account_id = ctx.account_id
          AND mp.is_active = 1
          AND mp.deleted_at IS NULL
        WHERE EXISTS (
          SELECT 1
            FROM staff_menus sm_hit
            INNER JOIN staff s_hit
              ON s_hit.id = sm_hit.staff_id
             AND s_hit.line_account_id = ctx.account_id
             AND s_hit.is_active = 1
             AND s_hit.deleted_at IS NULL
             AND s_hit.id != ctx.omakase_id
           WHERE sm_hit.menu_id = mp.id
             AND sm_hit.is_offered = 1
             AND (
               (ctx.target_staff_id != ctx.omakase_id AND s_hit.id = ctx.target_staff_id)
               OR (
                 ctx.target_staff_id = ctx.omakase_id
                 AND EXISTS (
                   SELECT 1 FROM staff_menus sm_req
                    WHERE sm_req.staff_id = s_hit.id
                      AND sm_req.menu_id = ctx.target_menu_id
                      AND sm_req.is_offered = 1
                 )
               )
             )
        )
        AND (
          (
            SELECT COUNT(*)
              FROM occupied bu
             WHERE bu.line_account_id = ctx.account_id
               AND bu.staff_id = ctx.omakase_id
               AND bu.status IN ('requested', 'confirmed')
               AND (ctx.exclude_id IS NULL OR bu.id != ctx.exclude_id)
               AND julianday(bu.starts_at) <= pts.pt
               AND julianday(bu.block_ends_at) > pts.pt
               AND EXISTS (
                 SELECT 1
                   FROM staff_menus sm_any
                   INNER JOIN staff s_any
                     ON s_any.id = sm_any.staff_id
                    AND s_any.line_account_id = ctx.account_id
                    AND s_any.is_active = 1
                    AND s_any.deleted_at IS NULL
                    AND s_any.id != ctx.omakase_id
                  WHERE sm_any.menu_id = bu.menu_id
                    AND sm_any.is_offered = 1
               )
               AND NOT EXISTS (
                 SELECT 1
                   FROM staff_menus sm_out
                   INNER JOIN staff s_out
                     ON s_out.id = sm_out.staff_id
                    AND s_out.line_account_id = ctx.account_id
                    AND s_out.is_active = 1
                    AND s_out.deleted_at IS NULL
                    AND s_out.id != ctx.omakase_id
                  WHERE sm_out.menu_id = bu.menu_id
                    AND sm_out.is_offered = 1
                    AND NOT EXISTS (
                      SELECT 1 FROM staff_menus sm_in
                       WHERE sm_in.menu_id = mp.id
                         AND sm_in.staff_id = s_out.id
                         AND sm_in.is_offered = 1
                    )
               )
          )
          + (
            CASE
              WHEN ctx.target_staff_id = ctx.omakase_id
               AND NOT EXISTS (
                 SELECT 1
                   FROM staff_menus sm_tout
                   INNER JOIN staff s_tout
                     ON s_tout.id = sm_tout.staff_id
                    AND s_tout.line_account_id = ctx.account_id
                    AND s_tout.is_active = 1
                    AND s_tout.deleted_at IS NULL
                    AND s_tout.id != ctx.omakase_id
                  WHERE sm_tout.menu_id = ctx.target_menu_id
                    AND sm_tout.is_offered = 1
                    AND NOT EXISTS (
                      SELECT 1 FROM staff_menus sm_tin
                       WHERE sm_tin.menu_id = mp.id
                         AND sm_tin.staff_id = s_tout.id
                         AND sm_tin.is_offered = 1
                    )
               )
              THEN 1 ELSE 0
            END
          )
        ) > (
          SELECT COALESCE(SUM(
            CASE
              WHEN EXISTS (
                SELECT 1 FROM occupied bo
                 WHERE bo.line_account_id = ctx.account_id
                   AND bo.staff_id = sr.id
                   AND bo.status IN ('requested', 'confirmed')
                   AND (ctx.exclude_id IS NULL OR bo.id != ctx.exclude_id)
                   AND julianday(bo.starts_at) <= pts.pt
                   AND julianday(bo.block_ends_at) > pts.pt
                   AND bo.menu_id != mp.id
              ) THEN 0
              WHEN sr.id = ctx.target_staff_id AND ctx.target_menu_id != mp.id THEN 0
              ELSE MAX(
                0,
                MAX(1, COALESCE(mp.concurrent_capacity, 1))
                - (CASE WHEN sr.id = ctx.target_staff_id AND ctx.target_menu_id = mp.id THEN 1 ELSE 0 END)
                - (
                  SELECT COUNT(*) FROM occupied bo2
                   WHERE bo2.line_account_id = ctx.account_id
                     AND bo2.staff_id = sr.id
                     AND bo2.status IN ('requested', 'confirmed')
                     AND (ctx.exclude_id IS NULL OR bo2.id != ctx.exclude_id)
                     AND julianday(bo2.starts_at) <= pts.pt
                     AND julianday(bo2.block_ends_at) > pts.pt
                     AND bo2.menu_id = mp.id
                )
              )
            END
          ), 0)
            FROM staff sr
            INNER JOIN staff_menus smr
              ON smr.staff_id = sr.id
             AND smr.menu_id = mp.id
             AND smr.is_offered = 1
           WHERE sr.line_account_id = ctx.account_id
             AND sr.is_active = 1
             AND sr.deleted_at IS NULL
             AND sr.id != ctx.omakase_id
        )
     )
)`;
