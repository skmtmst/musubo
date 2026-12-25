// 配備の直後は、画面の部品がまだ届いていない間に開かれることがある。
// 部品を読めず画面が出ないまま止まるのを防ぐため、少し待って開き直す。
// 画面に触った後は開き直さない（入力中の内容を消さないため）。
(function () {
  var KEY = 'musubo-reopen-on-missing-part';
  var WAITS = [2000, 6000, 15000];
  var FORGET_AFTER = 120000;
  var touched = false;
  var planned = false;

  function markTouched() { touched = true; }
  ['pointerdown', 'keydown', 'input'].forEach(function (name) {
    window.addEventListener(name, markTouched, { capture: true, passive: true });
  });

  function read() {
    try {
      var saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
      return saved && Date.now() - saved.at < FORGET_AFTER ? saved.count : 0;
    } catch (e) { return null; }
  }

  function isPart(target) {
    var url = target && (target.tagName === 'SCRIPT' ? target.src : target.tagName === 'LINK' && target.rel === 'stylesheet' ? target.href : '');
    return Boolean(url) && url.indexOf(location.origin + '/_next/static/') === 0;
  }

  window.addEventListener('error', function (event) {
    if (planned || touched || !isPart(event.target)) return;
    var count = read();
    // 回数を覚えられない端末では、開き直しが続くおそれがあるので何もしない。
    if (count === null || count >= WAITS.length) return;
    planned = true;
    setTimeout(function () {
      planned = false;
      if (touched) return;
      try { sessionStorage.setItem(KEY, JSON.stringify({ count: count + 1, at: Date.now() })); } catch (e) { return; }
      location.reload();
    }, WAITS[count]);
  }, true);
})();
