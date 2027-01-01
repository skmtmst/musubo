import { readFileSync } from "node:fs";
import { escapeHtml as e, button } from "./shared.mjs";

const pending = (value, label) =>
  value
    ? e(value)
    : `<span class="pending">${label}（正式公開前に確定します）</span>`;
const section = (title, text) =>
  `<section class="legal-section"><h2>${title}</h2><p>${text}</p></section>`;

const field = (id, label, control, required) =>
  `<div class="ask-field" data-field="${id}"><label for="ask-${id}">${label}<span class="${required ? "must" : "any"}">${required ? "必須" : "任意"}</span></label>${control}<p class="ask-error" id="ask-${id}-error" hidden></p></div>`;
const input = (id, type, autocomplete, placeholder, max) =>
  `<input id="ask-${id}" name="${id}" type="${type}" autocomplete="${autocomplete}" placeholder="${placeholder}" maxlength="${max}" aria-describedby="ask-${id}-error">`;
// 選択肢の言葉は Worker の確認と同じファイルから読む。別々に書くと、片方だけ直した時に送れなくなる。
const { topics: TOPICS, sources: SOURCES } = JSON.parse(readFileSync(new URL("../../../packages/shared/src/inquiry-form.json", import.meta.url), "utf8"));
// 左の絵：むすぼん3人の吹き出し（| で行を分ける）
const VOICES = [["trouble", "料金は、|どのくらい？"], ["think", "うちの業種でも、|使える？"], ["hello", "画面を見ながら|聞きたい！"]];

/** お問い合わせのフォーム。送る先は運営コンソールの「お問い合わせ › 新規のお客さま」。 */
function contactForm(operator, app, api) {
  return `<div class="ask"><div class="ask-side"><div class="ask-hello"><h2><span>はじめる前の「？」を、</span><span>そのまま、どうぞ。</span></h2>
<ul class="ask-trio">${VOICES.map(([face, text]) => `<li><p>${text.split("|").map((x) => `<span>${x}</span>`).join("")}</p><img src="/assets/musubon-${face}.svg" alt="" width="296" height="306"></li>`).join("")}</ul>
<svg class="ask-cord" viewBox="0 0 600 40" preserveAspectRatio="none" aria-hidden="true"><path d="M0 14C90 14 120 30 200 26S330 8 400 14S520 30 600 18"/></svg></div>
<div class="ask-facts"><p><strong>2営業日以内に、メールでお返事します。</strong><br>フォームは24時間受け付けています。返信は平日10:00〜18:00（土日祝・年末年始を除く）です。</p><div class="ask-member"><strong>ご契約中の方</strong><p>管理画面の「お問い合わせ」からお送りください。お店の設定を見ながらお答えできます。</p><a href="${app}/login">管理画面を開く</a></div></div></div>
<form class="ask-form" id="ask-form" data-api="${e(api)}" novalidate>
${field("company", "会社名・店名", input("company", "text", "organization", "例：見本カフェ", 100), true)}
${field("name", "お名前", input("name", "text", "name", "例：山田 花子", 60), true)}
${field("email", "メールアドレス", input("email", "email", "email", "例：hanako@example.com", 254), true)}
<fieldset class="ask-field" data-field="topic"><legend>お問い合わせの内容<span class="must">必須</span></legend><div class="ask-options">${TOPICS.map((x) => `<label><input type="radio" name="topic" value="${x}">${x}</label>`).join("")}</div><p class="ask-error" id="ask-topic-error" hidden></p></fieldset>
${field("body", "くわしい内容", '<textarea id="ask-body" name="body" rows="6" maxlength="2000" placeholder="例：2店舗で使った時の料金を知りたいです。" aria-describedby="ask-body-error"></textarea><p class="ask-hint">パスワードやカード番号は書かないでください。</p>', false)}
${field("source", "musubo を知ったきっかけ", `<select id="ask-source" name="source"><option value="">選んでください</option>${SOURCES.map((x) => `<option>${x}</option>`).join("")}</select>`, false)}
<div class="ask-field" data-field="agree"><label class="ask-agree"><input type="checkbox" name="agree" id="ask-agree"><span><a href="/privacy/" target="_blank" rel="noopener">プライバシーポリシー</a>に同意する</span></label><p class="ask-error" id="ask-agree-error" hidden></p></div>
<div class="ask-trap" aria-hidden="true"><label for="ask-website">この欄は空のままにしてください</label><input id="ask-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
<div class="ask-field ask-robot" role="group" aria-label="ロボットでないことの確認">
<div id="ask-check" data-sitekey="${e(operator.turnstileSiteKey ?? "")}"></div>
<p class="ask-error" id="ask-check-error" role="alert" hidden></p></div>
<p class="ask-failed" id="ask-failed" role="alert" hidden>送れませんでした。入力した内容は残っています。通信を確かめて、もう一度押してください。</p>
<button type="submit" class="btn-dark ask-submit" aria-describedby="ask-wait" disabled>この内容で送る</button>
<p class="ask-hint ask-note" id="ask-wait">上の確認が終わると、送れるようになります。</p></form>
<div class="ask-done" id="ask-done" tabindex="-1" hidden><h2>受け付けました</h2><p>ありがとうございます。2営業日以内に、<b id="ask-done-mail"></b> へお返事します。</p><p>受け付けのメールが届かない時は、迷惑メールのフォルダを確かめてください。</p><a href="/">トップに戻る</a></div></div>`;
}

export function legalBody(kind, config, production) {
  const app = production ? config.productionAppOrigin : config.stagingAppOrigin;
  const { operator: operator, legal, commercial } = config;
  const titles = {
    terms: "利用規約",
    privacy: "プライバシーポリシー",
    legal: "特定商取引法に基づく表記",
    contact: "お問い合わせ",
  };
  const title = titles[kind];
  const support = `<a href="/contact/">お問い合わせフォーム</a>`;
  const notice = !production
    ? `<aside class="legal-notice"><strong>${kind === "contact" ? "窓口の公開準備中です" : "確認用の草案です。正式な契約条件ではありません。"}</strong>会社情報は運営者から提供された内容です。お問い合わせの窓口、料金・解約・返金条件、個人情報の取扱いの確認と承認が揃うまで、正式な申込みの受付は開始しません。</aside>`
    : "";
  const company = `${e(operator.name)}<br>${e(operator.address)}<br>${e(operator.representative)}`;
  let content = "";
  if (kind === "terms") {
    content =
      `<p class="legal-lead">この規約は、${e(operator.name)}（以下「当社」）が提供するLINE運用支援サービス「musubo」（以下「本サービス」）の利用条件を定めるものです。</p>` +
      section(
        "1. 適用と利用登録",
        "本サービスを利用する事業者（以下「利用者」）は、本規約およびプライバシーポリシーを確認のうえ、登録情報を正確に入力して利用を申し込みます。登録を行う方は、所属する事業者を代表して申し込む権限を持つものとします。本サービス内で個別の利用条件を表示する場合、その内容もご確認ください。",
      ) +
      section(
        "2. アカウントとアクセス権限",
        "利用者は、メールアドレス、パスワードおよび外部サービスの連携情報を適切に管理し、第三者への不正な共有を行わないものとします。メンバーには業務に必要な権限を設定してください。不正利用や情報漏えいが疑われる場合は、速やかに当社へご連絡ください。",
      ) +
      section(
        "3. 本サービスの内容と外部サービス",
        "本サービスは、メッセージ配信、友だち情報の管理、チャット、フォーム、予約、リッチメニュー、画像生成、Googleビジネスプロフィールの情報と口コミの確認・返信、店舗情報・写真・投稿の更新、複数店舗の管理等を支援します。利用可能な機能や上限は契約プランと画面上の表示に従います。LINE公式アカウント、Googleビジネスプロフィール等の外部サービスは別途利用者の責任で契約・設定し、それぞれの規約に従ってください。Googleビジネスプロフィール連携は、利用者が管理権限を持つGoogleアカウントを接続したうえで利用します。口コミへの返信、店舗情報（営業時間・店舗名・所在地・電話番号・ウェブサイトのURL・紹介文等）の変更、写真および投稿の追加・削除は、いずれも利用者が内容を確認して実行したときにのみGoogleへ送信され、当社が自動で送信することはありません。投稿については、利用者が内容と公開する日時を確認して予約した場合に限り、その日時に当該投稿を1回送信します（予約は日時の前であれば取り消せます）。自動の口コミ返信、定期投稿、店舗情報の自動変更、およびGoogle側で行われた変更を自動で元に戻す機能は提供しません。管理画面の裏側で定期的に動く処理は、Googleからの読み取り（再取得）と、利用者が予約した投稿の送信のみです。Googleビジネスプロフィールに関わる操作は、利用者が管理画面にログインした状態でのみ行えます。外部のプログラムやAPIキーから当社のGoogle連携を利用することはできません。外部サービスの仕様変更、停止、審査等により機能を利用できない場合があります。",
      ) +
      section(
        "4. 無料トライアルと利用料金",
        `最初のLINE公式アカウントをつないだ日から30日間は、無料で利用できます。利用料金は、つなぐLINE公式アカウントの数で決まります。税込料金・追加費用は、<a href="/legal/">特定商取引法に基づく表記</a>および申込時の確認画面に表示します。支払時期は${pending(commercial.paymentTiming, "確認中")}。LINE公式アカウントの利用料、インターネット接続費等は利用者の負担です。`,
      ) +
      section(
        "5. 更新、解約、返金",
        `契約の管理と終了の手続きは、管理画面の「請求」から行います。更新と解約の条件：${pending(commercial.cancellation, "契約期間・更新日・解約の適用時期を確認中")}。返金条件：${pending(commercial.refunds, "確認中")}。法令上認められる権利を制限するものではありません。`,
      ) +
      section(
        "6. 配信内容とお客さまの情報",
        "利用者は、配信の宛先、内容、日時、公開するフォーム等の内容を自ら確認し、適法に取得した情報と権限の範囲で本サービスを利用します。お客さまに対する利用目的の通知・公表、必要な同意の取得、問い合わせ対応等は利用者の責任で行ってください。当社による情報の取扱いはプライバシーポリシーに定めます。",
      ) +
      section(
        "7. 画像・コンテンツの権利とAI機能",
        "利用者が登録する文章、画像等の権利は利用者または正当な権利者に帰属します。利用者はサービス提供に必要な処理を当社に許諾します。参照画像には利用権限のある画像だけを使用し、不要な個人情報や秘密情報を入力しないでください。AI生成物は正確性、独自性、権利の非侵害を保証するものではないため、公開・配信前に利用者が内容と権利を確認してください。",
      ) +
      section(
        "8. 禁止事項",
        "法令または公序良俗に反する行為、第三者の権利やプライバシーの侵害、虚偽の登録、迷惑配信、認証の回避、不正アクセス、過度な負荷を与える行為、本サービスや外部サービスの正常な運営を妨げる行為を禁止します。",
      ) +
      section(
        "9. 保守と利用制限",
        "当社は、保守、障害対応、不正利用への対処その他サービスの安全な提供に必要な場合、全部または一部の提供を一時的に停止し、必要な範囲で利用を制限することがあります。事前の連絡が可能な場合は、サービス内のお知らせ等で案内します。",
      ) +
      section(
        "10. 契約終了後の情報",
        `必要な情報は契約終了前に利用者自身で保存してください。終了後の保存・削除については、${pending(legal.retention, "保存期間、削除範囲、バックアップの取扱いを確認中")}。法令により保存が必要な情報は、その範囲で保持する場合があります。`,
      ) +
      section(
        "11. 責任の範囲",
        "当社は本サービスの適切な提供に努めますが、成果、売上、配信到達、無停止・無障害を保証するものではありません。当社または利用者の責任は、適用される法令と契約に従って判断されます。本規約の内容は、当社の故意または重過失による責任や、法令上制限できない責任を免除するものではありません。",
      ) +
      section(
        "12. 規約の変更と準拠法",
        "本規約の変更が必要な場合は、変更内容と効力発生日をサービス内または当サイトで案内し、法令上必要な場合は同意を取得します。本規約は日本法に準拠します。疑義や紛争が生じた場合は、当社と利用者が誠実に協議して解決を図ります。",
      ) +
      section(
        "13. 運営者とお問い合わせ",
        `${company}<br>${support}`,
      );
  } else if (kind === "privacy") {
    content =
      `<p class="legal-lead">${e(operator.name)}（以下「当社」）は、musuboの提供に伴う個人情報等を、適用される法令に従って取り扱います。</p>` +
      section("1. 個人情報取扱事業者", company) +
      section(
        "2. 取り扱う情報",
        "利用者の会社・店舗情報、氏名、メールアドレス、アカウント情報、契約・請求情報、お問い合わせ内容、アクセスログ等を取り扱います。お問い合わせのフォームでは、会社名・店名、お名前、メールアドレス、お問い合わせの内容と、musuboを知ったきっかけを取り扱います。また、利用者の業務に伴い、LINEのユーザー識別情報、プロフィール、メッセージ、タグ・属性、フォームの回答、予約情報、アップロード画像等を利用者から預かって処理する場合があります。Googleビジネスプロフィールを接続した場合にGoogleから取得する情報とその取扱いは第6項に、Instagramを接続した場合にInstagramから取得する情報とその取扱いは第7項に、Shopifyを接続した場合にShopifyから取得する情報とその取扱いは第8項に、それぞれ定めます。",
      ) +
      section(
        "3. 利用目的",
        "利用登録・本人認証、サービス機能の提供、配信と予約等の処理、利用者への契約・運用上の連絡、料金請求、問い合わせ対応、障害調査、不正利用防止、安全性の維持のために利用します。利用目的を変更する場合は、法令に従い通知・公表し、必要な同意を取得します。",
      ) +
      section(
        "4. お店からお預かりする情報",
        "利用者が管理するお客さまの情報については、サービス提供に必要な範囲で、利用者の指示に基づき処理します。利用目的や配信内容等についてのお客さまからのご質問は、原則として該当するお店・事業者へお問い合わせください。当社への請求が適切な場合には、本人確認等を行ったうえで法令に従い対応します。",
      ) +
      section(
        "5. 委託と外部サービス",
        "運用基盤としてXserverおよびCloudflare（お問い合わせのメールの送受信と、フォームがロボットから送られていないかの確認を含みます）、メッセージ連携としてLINE、店舗情報・口コミ連携としてGoogle（Googleビジネスプロフィール）、写真・文章の同時投稿としてMeta（Instagram）、ネットショップの連携としてShopify、課金機能としてStripe、AIによる文章・画像生成としてOpenAI等の外部サービスを利用する構成です。利用する機能に応じて、提供に必要な情報が各サービスで処理されます。AI画像生成では、入力した生成条件および選択した参照画像を画像生成サービスへ送信します。不要な個人情報や秘密情報は入力しないでください。当社は、必要な範囲で委託先を選定・監督します。",
      ) +
      section(
        "6. Googleビジネスプロフィール連携で取り扱うGoogleユーザーデータ",
        "GoogleとInstagramへ同時に投稿できます。外部へ送るのは、あなたが内容を確かめて実行したときだけ。確かめていない内容を自動で送ることはありません。<br>利用者が管理画面からGoogleアカウントを接続した場合、Googleの許可画面で同意された範囲に限り、Google Business Profile APIを通じて次の情報を取得します。（1）接続したGoogleアカウントのメールアドレスおよび識別情報、（2）利用者が管理権限を持つ店舗のGoogleビジネスプロフィール情報（店舗名、所在地、電話番号、営業時間、臨時営業時間、ウェブサイトのURL、紹介文、掲載されている写真、およびGoogle側で行われた変更の案内）、（3）その店舗に投稿された口コミの本文、評価、投稿日時、投稿者の表示名および既存の返信、（4）その店舗のGoogleビジネスプロフィール投稿、（5）その店舗の実績指標（プロフィールの表示回数、ルート検索数、電話ボタンのクリック数、ウェブサイトへのクリック数等の日次集計値）、（6）接続を維持するためのアクセストークンおよびリフレッシュトークン。これらは、管理画面での店舗情報・口コミ・写真・投稿・実績の表示、返信および変更内容の下書き作成、利用者が内容を確認して実行した操作に基づくGoogleビジネスプロフィールの更新（口コミへの返信の投稿、営業時間・臨時営業時間・店舗名・所在地・電話番号・ウェブサイトのURL・紹介文の変更、写真の追加・削除、投稿の作成・削除）、ならびに接続状態の維持にのみ使用し、それ以外の目的には利用しません。Googleへの投稿および更新は、利用者が管理画面で内容を確認して実行したときにのみ送信し、当社が自動で送信することはありません。投稿については、利用者が内容と公開する日時を確認して予約した場合に限り、その日時に当該投稿を1回送信します（予約は日時の前であれば取り消せます）。自動の口コミ返信、定期投稿、店舗情報の自動変更、およびGoogle側で行われた変更を自動で元に戻す機能は提供しません。裏側で定期的に動く処理は、管理画面の表示を最新にするための読み取り（再取得）と、利用者が予約した投稿の送信のみです。将来自動送信を伴う機能を追加する場合は、初期状態を無効とし、対象店舗、送信内容、実行条件、頻度および停止方法を示した上で、利用者が別途有効化したときにのみ動作させます。Googleビジネスプロフィールに関わる操作は、利用者が管理画面にログインした状態でのみ実行でき、長期間有効なAPIキーを用いた外部プログラムからの利用はできません。店舗の新規作成・削除、および利用者が管理権限を持たないアカウントへのアクセスは行いません。利用者が「AIで下書きを作る」等のAI機能を実行した場合に限り、対象の口コミ本文、店舗情報および利用者が入力した内容をAI文章生成サービスへ送信します。当社は、Googleから取得した情報を販売せず、広告配信、ユーザープロファイリング、与信判断、および汎用的なAI・機械学習モデルの開発や学習には一切利用しません。本サービスの提供に必要な委託先での処理と、法令に基づく場合を除き、第三者に提供しません。当社担当者による内容の閲覧は、利用者からの明示的な依頼に基づくサポート、セキュリティ上の調査、法令上の要請、または集計・匿名化された形で行う場合に限ります。トークンは暗号化して保存します。Googleから取得した口コミ、店舗情報、投稿および実績指標は、管理画面に表示するための一時的な控えとして保存し、定期処理が取得から28日後に削除します。したがって、Google Business Profile APIのポリシーが定める30暦日の上限を超えて保持することはなく、他の情報と集約したり再配布したりすることもありません。利用者が内容を確認してGoogleへ送信した操作の記録（いつ誰がどの店舗に何を送信したか）は、利用者自身が履歴を確認できるように保存しますが、その記録に含まれるGoogle由来の本文も同じく28日後に削除します。利用者が管理画面で接続を解除した場合、またはGoogleアカウント側でアクセス権を取り消した場合は、Googleに対するアクセス権の取り消しを送信してトークンを無効化し、トークンおよびその店舗についてGoogleから取得した内容（口コミ、店舗情報、投稿、実績指標、接続したGoogleアカウントのメールアドレス）を直ちに削除します。Googleから取得した情報の取扱いは、Google API Services User Data Policy（Limited Use requirementsを含む）に従います。",
      ) +
      section(
        "7. Instagram連携で取り扱うInstagramユーザーデータ",
        "利用者が管理画面からInstagramのプロフェッショナルアカウント（ビジネスまたはクリエイター）を接続した場合、Instagramの許可画面で同意された範囲に限り、Instagram API with Instagram Login を通じて次の情報を取得します。（1）接続したInstagramアカウントの識別情報、ユーザー名およびアカウント種別、（2）そのアカウントの公開プロフィール情報および直近の投稿の一覧（接続状態と投稿先を管理画面に表示するための控え）、（3）当社から送信した投稿の識別情報および公開URL、（4）接続したアカウントに届いたダイレクトメッセージ（送り主のInstagram上の識別番号、ユーザー名、表示名およびプロフィール画像の表示用URL、本文ならびに受信日時）と、利用者が管理画面から送った返信の本文、（5）接続を維持するためのアクセストークン。これらは、管理画面での接続状態と投稿先アカウントの表示、利用者が内容を確認して実行した操作に基づくInstagramへの投稿の送信、送信結果の表示、管理画面の受信箱でのダイレクトメッセージの表示と、利用者が内容を書いて送信ボタンを押した返信の送信、ならびに接続状態の維持にのみ使用し、それ以外の目的には利用しません。Instagramへの投稿は、利用者が管理画面で画像と文章を確認し、「Instagramにも投稿する」を自ら有効にして投稿ボタンを押したときにのみ送信し、当社が自動で送信することはありません。利用者が内容と公開する日時を確認して予約した投稿は、その日時に1回送信します。自動の定期投稿、一括投稿、および利用者が接続したアカウント以外への投稿は行いません。ダイレクトメッセージへの返信は、利用者が管理画面で本文を書いて送信ボタンを押したときにのみ送信し、当社が自動で返信することはありません。受け取ったダイレクトメッセージと送った返信は、受信から90日を過ぎると削除します。送り主のユーザー名、表示名およびプロフィール画像の表示用URLも、その送り主との最後のやり取りから90日を過ぎると削除します。コメントの取得・送信・返信は行わず、その権限を求めません。将来自動送信を伴う機能を追加する場合は、初期状態を無効とし、対象店舗、送信内容、実行条件、頻度および停止方法を示した上で、利用者が別途有効化したときにのみ動作させます。Instagramに関わる操作は、利用者が管理画面にログインした状態でのみ実行でき、長期間有効なAPIキーを用いた外部プログラムからの利用はできません。当社は、Instagramから取得した情報を販売せず、広告配信、ユーザープロファイリング、与信判断、および汎用的なAI・機械学習モデルの開発や学習には一切利用しません。本サービスの提供に必要な委託先での処理と、法令に基づく場合を除き、第三者に提供しません。当社担当者による内容の閲覧は、利用者からの明示的な依頼に基づくサポート、セキュリティ上の調査、法令上の要請、または集計・匿名化された形で行う場合に限ります。アクセストークンは暗号化して保存し、管理画面にも記録にも表示しません。利用者が管理画面で接続を解除した場合、またはInstagram側でアクセス権を取り消した場合は、トークンおよびそのアカウントについてInstagramから取得した内容（識別情報、ユーザー名、アカウント種別、プロフィール、投稿の一覧、ダイレクトメッセージ、送り主のユーザー名・表示名・プロフィール画像の表示用URL）を直ちに削除します。利用者が退会した場合も同様に削除します。Instagramから取得した情報の取扱いは、Metaのプラットフォーム利用規約および開発者向け方針に従います。",
      ) +
      section(
        "8. Shopify連携で取り扱う情報",
        "利用者がShopifyのお店を接続した場合、許可された範囲に限り、商品の情報、注文の番号・状態・商品・金額・発送の追跡情報、お店のポリシーの表示を取得します。利用する目的は、LINEの中での商品の表示、購入の手続き、注文・支払い・発送・キャンセルのお知らせ、利用料の計算です。<br>購入の手続きでお客さまが入力した名前・住所・電話番号・メールアドレスは、Shopifyへ送ります。次回のための保存は、お客さまが選んだ時だけ、暗号化して行います。カード情報と振込先の口座は、取得も保存もしません。<br>連携を解除すると、接続の鍵、買い物かごの中身、保存した住所を消します。",
      ) +
      section(
        "9. 第三者提供と国外での取扱い",
        `本人の同意がある場合、法令で認められる場合等を除き、個人データを第三者に提供しません。委託に伴う取扱い、国外の事業者による処理、所在国・制度・保護措置および必要な情報提供・同意の方法について：${pending(legal.overseasProcessing, "確認中")}。`,
      ) +
      section(
        "10. 安全管理",
        "アクセス権限の管理、認証、通信の保護、取扱い状況の確認等により、不正アクセスや漏えい等の防止に努めます。障害調査やサポートに必要な場合は、担当者を限定して情報を確認します。漏えい等が生じた場合には、法令に従って報告・通知等を行います。安全管理措置についてのお問い合わせは、下記窓口で受け付けます。",
      ) +
      section(
        "11. Cookieとアクセス情報",
        "サービスサイト自体には広告配信・アクセス解析タグを設置しておらず、独自のCookieやブラウザーへの情報保存も行いません。サーバー等では安全な運用のため、IPアドレスやアクセス日時等のログが記録される場合があります。リンク先の管理システムでは、ログインの維持や不正登録の防止等のためCookie等を使用します。お問い合わせのページでは、ロボットからの送信を防ぐためにCloudflareの確認の仕組み（Turnstile）を使い、IPアドレスやブラウザーの情報がCloudflareで処理されます。",
      ) +
      section(
        "12. 保存期間と削除",
        `情報は利用目的、契約上の必要性および法令に基づく保存義務に応じて管理します。契約終了後の保存期間、削除時期、バックアップの取扱い：${pending(legal.retention, "確認中")}<br>契約前のお問い合わせの内容は、最後のやり取りから2年で削除します。迷惑な送信の疑いがある物は30日で削除します。`,
      ) +
      section(
        "13. 開示・訂正・利用停止等の請求",
        "本人または正当な代理人から、保有個人データの開示、利用目的の通知、訂正、利用停止、第三者提供の停止等の請求があった場合には、本人確認と請求内容の確認を行い、法令に従って対応します。請求方法、必要な書類、手数料がある場合の内容は窓口で案内します。",
      ) +
      section(
        "14. お問い合わせ・苦情相談",
        `${support}<br>受付時間：${pending(operator.supportHours, "準備中")}<br>個人情報の取扱いに関するご相談である旨をお知らせください。`,
      ) +
      section(
        "15. 本方針の変更",
        "本方針を変更する場合は、内容と適用開始日を当サイト等で案内します。法令上必要な場合は、別途通知または同意の取得を行います。",
      );
  } else if (kind === "legal") {
    const rows = [
      ["サービス名", "musubo（ムスボ）"],
      ["役務提供事業者", e(operator.name)],
      ["運営責任者", e(operator.representative)],
      ["所在地", e(operator.address)],
      ["電気通信事業者の届出番号", `${e(operator.telecomFilingNumber)}（届出年月日：2026年11月9日）`],
      ["電話番号", pending(operator.phone, "電話番号を取得中")],
      ["お問い合わせ", support],
      ["受付時間", pending(operator.supportHours, "窓口の受付時間を準備中")],
      [
        "販売価格・利用料金",
        pending(
          commercial.prices,
          "正式な税込料金・各プランの提供範囲を確認中。実装内の仮表示価格は掲載していません",
        ),
      ],
      [
        "料金以外に必要な費用",
        "インターネット接続料、通信料、LINE公式アカウント等の外部サービスの利用料は利用者の負担となります。追加有料オプションを提供する場合は、申込前に内容と金額を表示します。",
      ],
      [
        "お支払方法",
        "クレジットカード（Stripeの決済画面で受け付ける方法）。利用可能なブランド等は申込画面でご確認ください。",
      ],
      [
        "お支払時期",
        pending(commercial.paymentTiming, "初回請求日・以後の請求日を確認中"),
      ],
      [
        "サービス提供時期",
        "会員登録とお申込みの完了後、最初のLINE公式アカウントをつないだ日から利用できます（最初の30日間は無料）。LINE公式アカウントとの連携等、利用者による設定が必要な機能があります。",
      ],
      [
        "契約期間・自動更新・解約",
        pending(
          commercial.cancellation,
          "契約期間・更新日・解約期限・解約の適用時期を確認中。手続きは管理画面の「請求」から行います",
        ),
      ],
      [
        "返品・キャンセル・返金",
        pending(
          commercial.refunds,
          "サービスの性質に応じたキャンセル・返金条件、不具合時の対応を運営者に確認中",
        ),
      ],
      [
        "申込期限・提供条件",
        "申込期間や提供数量の制限を設ける場合は、対象となる申込画面で表示します。機能や利用上限は契約プランごとに異なります。",
      ],
      [
        "動作環境",
        "インターネット接続とJavaScript・Cookieを有効にした最新の主要ブラウザーが必要です。LINE連携には管理権限を持つLINE公式アカウントおよびMessaging APIの設定が必要です。無料トライアルで利用環境との適合をご確認ください。",
      ],
    ];
    content =
      '<p class="legal-lead">お申込み前に、料金、お支払い、更新・解約の条件をご確認ください。</p><dl class="commerce-table">' +
      rows
        .map(([term, definition]) => `<dt>${term}</dt><dd>${definition}</dd>`)
        .join("") +
      "</dl>";
  } else {
    content = contactForm(operator, app, production ? config.productionApiOrigin : config.stagingApiOrigin);
  }
  const heading =
    kind === "legal"
      ? '<span class="ib">特定商取引法に</span><span class="ib">基づく表記</span>'
      : title;
  const date =
    kind !== "contact"
      ? `<p class="legal-date">${production ? `施行日：${e(legal.effectiveDate)}` : "文面作成日：2026年9月13日 · 運営者確認待ち"}</p>`
      : "";
  // Number the articles so the table of contents can link to them.
  const toc = [];
  const body = content.replace(
    /<section class="legal-section"><h2>([^<]*)<\/h2>/g,
    (_, h) => {
      toc.push(`<li><a href="#s${toc.length + 1}">${h}</a></li>`);
      return `<section class="legal-section" id="s${toc.length}"><h2>${h}</h2>`;
    },
  );
  const aside = toc.length
    ? `<aside class="toc" aria-label="目次"><details><summary>CONTENTS<span class="chev" aria-hidden="true"></span></summary><ol>${toc.join("")}</ol></details></aside>`
    : "";
  return `<section class="sub-hero"><div class="sub-hero-card"><div class="sub-hero-inner"><nav class="crumbs" aria-label="パンくず"><a href="/">ホーム</a><span aria-hidden="true">/</span><span aria-current="page">${title}</span></nav><h1>${heading}</h1>${date}</div></div></section><section class="sub-body"><div class="wrap ${aside ? "sub-grid" : "sub-single"}">${aside}<article class="doc doc-${kind}">${notice}${body}<nav class="legal-nav" aria-label="関連するご案内"><a href="/terms/">利用規約</a><a href="/privacy/">プライバシーポリシー</a><a href="/legal/">特定商取引法に基づく表記</a></nav><p class="legal-back"><a href="/">← musuboのサービス紹介に戻る</a></p></article></div></section>`;
}
