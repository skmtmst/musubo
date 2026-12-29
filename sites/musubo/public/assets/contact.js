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
    form.addEventListener('change', (e) => { if (rules[e.target.name] && e.target.closest('.bad')) check(e.target.name); });
    const submit = form.querySelector('.ask-submit');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const bad = Object.keys(rules).filter((id) => !check(id));
      if (bad.length) { form.querySelector('[name="' + bad[0] + '"]').focus(); return; }
      const failed = document.getElementById('ask-failed');
      failed.hidden = true; submit.disabled = true; submit.textContent = '送っています…';
      try {
        const response = await fetch('https://api.musubo.jp/api/public/inquiries', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(form))),
        });
        if (!response.ok) throw new Error('failed');
        document.getElementById('ask-done-mail').textContent = form.elements.email.value;
        form.hidden = true;
        const done = document.getElementById('ask-done'); done.hidden = false; done.focus();
      } catch { failed.hidden = false; }
      submit.disabled = false; submit.textContent = 'この内容で送る';
    });
  }
})();
