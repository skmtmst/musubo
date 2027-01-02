import { readFileSync } from "node:fs";
import { escapeHtml as e } from "./escape.mjs";
import { faqData, jobs, kinds, newsData, price } from "./content.mjs";
import { kindNote, siteHeader } from "./header.mjs";

// トップページ（3D）。動く絵は /assets/home3d/home3d.js が描く。文・よくある質問・ニュースは
// ここで組み立てるので、3Dが動かない端末やスクリプトを切った端末でも読める。
const template = readFileSync(new URL("./home3d.html", import.meta.url), "utf8");

// Native <details>: readable and operable without JavaScript.
function faqItems() {
  return faqData
    .map(
      ([q, a]) =>
        `      <details class="faq-item"><summary class="faq-q"><span class="q">${e(q)}</span><span class="pm" aria-hidden="true"></span></summary><div class="faq-a"><p>${e(a)}</p></div></details>`,
    )
    .join("\n");
}

const newsDate = (n) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(n.date)) throw new Error(`ニュースの日付は YYYY-MM-DD で書いてください：${n.date}`);
  return n.date.replaceAll("-", ".");
};

// 行。スクリプトが動くときは窓で開き、動かないときは行の下に開く（:target）。
function newsRows() {
  return newsData
    .map(
      (n, i) =>
        `      <li><a class="news-row" href="#news-${i + 1}" data-news="news-${i + 1}"><time datetime="${e(n.date)}">${newsDate(n)}</time><span class="nt"><b>${e(n.title)}</b><small>${e(n.category)}</small></span><span class="go" aria-hidden="true">→</span></a></li>`,
    )
    .join("\n");
}

function newsArticles() {
  return newsData
    .map(
      (n, i) =>
        `<article class="news-full" id="news-${i + 1}" data-date="${newsDate(n)}" data-cat="${e(n.category)}">\n      <h3>${e(n.title)}</h3>\n${n.body.map((p) => `      <p>${e(p)}</p>`).join("\n")}\n    </article>`,
    )
    .join("\n    ");
}

const kindButtons = () =>
  kinds
    .map((kind) => `<li id="go-${kind.at}" tabindex="-1"><button type="button" data-go="${kind.at}" aria-pressed="false"><b>${e(kind.name)}</b><small>${kindNote(kind)}</small></button></li>`)
    .join("");

// 行の id は、3Dを使わない表示での、メニューからの行き先
function jobStart(name) {
  const job = jobs.find((item) => item.name === name);
  if (!job) throw new Error(`できることの一覧にありません：${name}`);
  return `<li id="go-${job.at}" tabindex="-1"><b><button type="button" data-go="${job.at}">${e(name)}</button></b>`;
}

const yen = (value) => value.toLocaleString("ja-JP");
const prices = {
  FIRST: yen(price.firstLine),
  NEXT: yen(price.secondToFifthLine),
  SIXTH: yen(price.sixthToTenthLine),
  NEXT_TWO: yen(price.secondToFifthLine * 2),
  HQ: yen(price.headquarters),
  EXTRA: yen(price.extraFriends),
  FRIENDS: yen(price.friends),
  THREE: yen(price.firstLine + price.secondToFifthLine * 2 + price.headquarters),
};

export function home(config, production) {
  const app = production ? config.productionAppOrigin : config.stagingAppOrigin;
  const html = template
    .replace("{{HEADER}}", siteHeader(e(app), { top: true }))
    .replaceAll("{{APP}}", e(app))
    .replace("{{KINDS}}", kindButtons())
    .replace(/\{\{JOB:([^}]+)\}\}/g, (_, name) => jobStart(name))
    .replace(/\{\{PRICE_([A-Z_]+)\}\}/g, (_, key) => prices[key])
    .replace("{{FAQ}}", faqItems())
    .replace("{{NEWS}}", newsRows())
    .replace("{{NEWS_FULL}}", newsArticles())
    .replace("{{YEAR}}", String(new Date().getFullYear()))
    .replace("{{FILING}}", e(config.operator.telecomFilingNumber))
    .replace("{{OPERATOR}}", e(config.operator.name));
  return html;
}
