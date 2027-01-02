import { jobs, kinds } from "./content.mjs";
import { escapeHtml as e } from "./escape.mjs";

const arrow =
  '<svg viewBox="0 0 12 8" width="11" height="8" aria-hidden="true"><path d="M1.5 1.5L6 6L10.5 1.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export const kindNote = (kind) => (kind.ready ? "いま選べます" : "準備中");

const stopLinks = (items) =>
  items.map(({ name, note, at }) => `<a href="/#go-${at}" data-go="${at}"><b>${e(name)}</b><small>${e(note)}</small></a>`).join("");

/** 全ページ共通の頭。トップでは、ページの中へのリンクがその場で動く。 */
export function siteHeader(app, { top = false } = {}) {
  const groups = [
    { id: "kinds", title: "業種で選ぶ", links: stopLinks(kinds.map((kind) => ({ ...kind, note: kindNote(kind) }))) },
    { id: "jobs", title: "できること", links: stopLinks(jobs) },
  ];
  const drops = groups
    .map(({ id, title, links }) => `<div class="hm"><button type="button" aria-expanded="false" aria-controls="hm-${id}">${title}${arrow}</button><div class="hm-p" id="hm-${id}">${links}</div></div>`)
    .join("");
  const folds = groups.map(({ title, links }) => `<details class="hs-g"><summary>${title}${arrow}</summary>${links}</details>`).join("");
  const base = top ? "" : "/";
  const sections = `<a href="${base}#price">料金</a><a href="${base}#faq">よくある質問</a><a href="${base}#news">ニュース</a>`;
  return `<header${top ? "" : ' class="hd"'}>
  <a class="logo" href="/"><img src="/assets/home3d/logo.png" alt="musubo" width="157" height="24"></a>
  <nav class="hmenu" aria-label="ページの案内">${drops}${sections}</nav>
  <nav class="hnav" aria-label="申し込みとログイン"><a class="hlogin hask" href="/contact/">相談する</a><a class="hlogin" href="${app}/login">ログイン</a><a class="hbtn" href="${app}/register">無料ではじめる</a></nav>
  <details class="hsp"><summary aria-label="メニュー"><i></i><i></i><i></i></summary><nav aria-label="スマートフォンのメニュー">${folds}${sections}<a href="/contact/">相談する</a><a href="${app}/login">ログイン</a></nav></details>
</header>`;
}
