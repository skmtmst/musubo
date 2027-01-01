/* お問い合わせのフォーム。外へ送るのは、押した時に入力した内容を musubo のAPIへ送る1回だけ。 */
(() => {
  /* ---------- Contact form ---------- */
  const form = document.getElementById('ask-form');
  if (form) {
    const rules = {
      company: (v) => (v ? '' : '会社名か店名を入れてください。'),
      name: (v) => (v ? '' : 'お名前を入れてください。'),
      email: (v) => (!v ? 'メールアドレスを入れてください。' : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? '' : 'メールアドレスの形を確かめてください。'),
      topic: (v) => (v ? '' : '1つ選んでください。'),
      agree: (v) => (v ? '' : '送るには、同意が必要です。'),
    };
    const check = (id) => {
      const message = rules[id](String(new FormData(form).get(id) || '').trim());
      const line = document.getElementById('ask-' + id + '-error');
      line.textContent = message; line.hidden = !message;
      line.closest('.ask-field').classList.toggle('bad', Boolean(message));
      return !message;
    };
    // 入力している間に注意を消す。欄を離れた時に消すと、画面がずれて次の1回が押せないことがある。
    form.addEventListener('input', (e) => { if (rules[e.target.name] && e.target.closest('.bad')) check(e.target.name); });
    const submit = form.querySelector('.ask-submit');
    /* BOT対策：Cloudflare Turnstile の確認を通るまで、送るボタンは押せない。サーバーでも同じ確認の印を確かめる。 */
    const opened = Date.now();
    // 通信が切れて押し直しても1件だけ受け付けるための番号。書き直した時は、別の1件として送る。
    let requestId = '', lastText = '';
    const box = document.getElementById('ask-check');
    const wait = document.getElementById('ask-wait');
    const robotError = document.getElementById('ask-check-error');
    let widget = null, token = '';
    const passed = (value) => {
      token = value; submit.disabled = !value; wait.hidden = Boolean(value);
      if (value) robotError.hidden = true;
    };
    const robotFailed = () => {
      passed(''); robotError.hidden = false;
      robotError.textContent = '確認ができませんでした。通信を確かめて、このページを開き直すか、別のブラウザで開いてください。';
    };
    if (box.dataset.sitekey) {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.onload = () => {
        widget = window.turnstile.render(box, {
          sitekey: box.dataset.sitekey, language: 'ja', theme: 'light', size: 'flexible', appearance: 'always',
          callback: passed, 'expired-callback': () => passed(''), 'timeout-callback': () => passed(''), 'error-callback': robotFailed,
        });
      };
      script.onerror = robotFailed;
      document.head.appendChild(script);
    } else robotFailed();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const bad = Object.keys(rules).filter((id) => !check(id));
      if (bad.length) { form.querySelector('[name="' + bad[0] + '"]').focus(); return; }
      if (!token) return;
      const failed = document.getElementById('ask-failed');
      failed.hidden = true; submit.disabled = true; submit.textContent = '送っています…';
      const text = JSON.stringify([...new FormData(form)]);
      if (text !== lastText) { lastText = text; requestId = crypto.randomUUID(); }
      try {
        const response = await fetch(form.dataset.api + '/api/public/inquiries', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...Object.fromEntries(new FormData(form)), requestId, seconds: Math.round((Date.now() - opened) / 1000), turnstileToken: token }),
        });
        if (!response.ok) throw new Error(response.status === 429 && (await response.json().catch(() => ({}))).retry === 'day' ? '429-day' : String(response.status));
        document.getElementById('ask-done-mail').textContent = form.elements.email.value;
        form.hidden = true;
        const done = document.getElementById('ask-done'); done.hidden = false;
        // 案内の箱はフォームと同じ高さになる。題が見える所まで動かしてから、読み上げの位置を移す。
        done.scrollIntoView({ block: 'start' }); done.focus({ preventScroll: true });
      } catch (error) {
        failed.textContent = error.message === '429-day' ? '同じメールアドレスから送れるのは、1日に5件までです。明日、もう一度お試しください。入力した内容は残っています。'
          : error.message === '429' ? '短い間に何度も送られたため、いまは送れません。1時間ほどたってから、もう一度お試しください。入力した内容は残っています。'
          : error.message === '403' ? 'ロボットでないことの確認ができませんでした。入力した内容は残っています。上の確認が終わったら、もう一度押してください。'
          : '送れませんでした。入力した内容は残っています。通信を確かめて、上の確認が終わったら、もう一度押してください。';
        failed.hidden = false;
      }
      submit.textContent = 'この内容で送る';
      passed(''); // 確認は1回きり。送り直す時は取り直す
      if (widget !== null) window.turnstile.reset(widget);
    });
  }
})();
