// 画面に見えている動画だけを動かす。動きを減らす設定では、押した時だけ再生する。
if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const watcher = new IntersectionObserver(
    (entries) =>
      entries.forEach(({ isIntersecting, target }) => {
        if (isIntersecting) target.play().catch(() => {}); // 端末が自動再生を止めた時は、再生ボタンで見られる
        else target.pause();
      }),
    { threshold: 0.5 },
  );
  document.querySelectorAll(".vs video").forEach((video) => watcher.observe(video));
}
