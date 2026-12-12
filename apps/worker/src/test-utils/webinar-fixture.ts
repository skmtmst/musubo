export function makeWebinar(over: Record<string, unknown> = {}) {
  return {
    id: 'w1',
    account_id: null,
    title: 'テストウェビナー',
    slug: 'test-webinar',
    status: 'active',
    video_prefix: 'webinars/test-webinar',
    duration_seconds: 7200,
    schedule_json: '[{"type":"once","at":"2026-07-29T20:00:00+09:00"}]',
    cta_json: '{"label":"申込","url":"https://pay.example.com","showAtSeconds":5400}',
    tag_on_attend: 'tag-attend',
    tag_on_cta_click: null,
    folder_id: null,
    publication_starts_at: null,
    publication_ends_at: null,
    folder_name: null,
    registration_count: 0,
    viewer_count: 0,
    created_at: 'x',
    updated_at: 'x',
    ...over,
  };
}
