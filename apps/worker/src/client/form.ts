import { escapeHtml } from '../lib/html-escape.js';
import { legacyApiErrorBody, readApiError } from '@line-crm/shared';
import { createClientLogger } from '@line-crm/shared';
import {
  buildFormSubmitHeaders,
  newFormIdempotencyKey,
  toFormIdempotencyKey,
  type FormIdempotencyKey,
  type FormAvailability,
  type FormLayout,
  collectInputs,
} from '@line-crm/shared';

import '../../../liff/src/card-surface.css';
import { choiceReceptionLabel } from '../../../liff/src/lib/form-reception.js';
import {applyCustomerFormTheme} from './customer-look.js';


/*
 * 送信ヘッダの組み立ては共有部品に寄せる。Idempotency-Key の
 * 付け忘れは型で落ちる形にする。fetch・認証取得・再送フローはここに残す。
 */




import { customerMessage } from './customer-message.js';
const clientLogger = createClientLogger('embedded');


declare const liff: {
  init(config: { liffId: string }): Promise<void>;
  isLoggedIn(): boolean;
  login(opts?: { redirectUri?: string }): void;
  getProfile(): Promise<{ userId: string; displayName: string; pictureUrl?: string }>;
  getIDToken(): string | null;
  isInClient(): boolean;
  closeWindow(): void;
};

const UUID_STORAGE_KEY = 'lh_uuid';
const FORM_VERSION = '2.0.0'; // 古いキャッシュが表示されないよう、取得先を区別する。

interface FormField {
  name: string;
  label: string;
  type: 'text' | 'email' | 'tel' | 'number' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'date';
  required?: boolean;
  options?: string[];
  placeholder?: string;
  columns?: number;
}

interface FormDef {
  id: string;
  name: string;
  description: string | null;
  fields: FormField[];
  isActive: boolean;
  hideProfile?: boolean;
  availability?: FormAvailability;
  layout?: FormLayout;
  hasSubmitWebhook: boolean;
  webhookOrigin: string | null;
  webhookGateId: string | null;
  onSubmitMessageContent?: string | null;
  onSubmitWebhookFailMessage?: string | null;
}

interface XFollowerSuggestion {
  username: string;
  displayName: string;
  profileImageUrl: string | null;
}

interface FormState {
  formDef: FormDef | null;
  receptionHtml: string;
  xHarnessBaseUrl: string | null;
  profile: { userId: string; displayName: string; pictureUrl?: string } | null;
  friendId: string | null;
  /**
   * 論理送信単位の安定した冪等キー。画面を開いている間は同じ値を使い続け、
   * 連打・通信再送を同じ回答としてまとめる。送り直しは同じキーで行い、
   * 新しいキーへの付け替えは利用者の明示の送り直し操作のときだけ行う。
   */
  submitIdempotencyKey: FormIdempotencyKey | null;
  submitting: boolean;
  verifiedXUsername: string;
  /** 友だち追加URLの ?ref= がある場合、報酬は友だちの初回流入でなく、そのキャンペーンの reward_template_id に帰属させる。 */
  refTrackedLinkId: string | null;
}

const state: FormState = {
  formDef: null,
  receptionHtml: '',
  xHarnessBaseUrl: null,
  profile: null,
  friendId: null,
  submitIdempotencyKey: null,
  submitting: false,
  verifiedXUsername: '',
  refTrackedLinkId: null,
};

// 同じ読込状態を renderFormPage と attachXAutocomplete で共有する。
let _replierPoolReady = false;



function apiCall(path: string, options?: RequestInit): Promise<Response> {
  const idToken = liff.getIDToken();
  return fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      ...options?.headers,
    },
  });
}

function getGateId(): string | null {
  const gateParam = new URLSearchParams(window.location.search).get('gate');
  return gateParam || state.formDef?.webhookGateId || null;
}

function getApp(): HTMLElement {
  return document.getElementById('app')!;
}

// ========== Field Rendering ==========

function choiceCapacity(field: FormField, label: string) {
  const block = state.formDef?.layout && collectInputs(state.formDef.layout).find(b => b.name === field.name);
  const choice = block?.choices?.find(c => c.label === label);
  const choices = state.formDef?.availability?.choices[field.name];
  return choices?.[choice?.id ?? label];
}
function disabledChoice(field: FormField, label: string): string {
  return choiceCapacity(field, label)?.full ? ' disabled' : '';
}
function receptionOption(field: FormField, label: string): string {
  return escapeHtml(label + choiceReceptionLabel(choiceCapacity(field, label)));
}

export function renderField(field: FormField): string {
  const required = field.required ? ' required' : '';
  const placeholder = field.placeholder ? ` placeholder="${escapeHtml(field.placeholder)}"` : '';
  const requiredMark = field.required ? '<span class="required-mark">*</span>' : '';


  if (field.name === 'x_username') {
    return `
      <div class="form-field">
        <label class="form-label" for="field-${escapeHtml(field.name)}">
          ${escapeHtml(field.label)}${requiredMark}
        </label>
        <div class="x-autocomplete-wrap">
          <input
            type="text"
            name="${escapeHtml(field.name)}"
            id="field-${escapeHtml(field.name)}"
            class="form-input x-autocomplete-input"
            placeholder="${field.placeholder ? escapeHtml(field.placeholder) : 'X ID or 名前で検索（3文字以上）'}"
            autocomplete="off"
            ${required} />
          <ul class="x-suggest-list" id="x-suggest-list" hidden></ul>
          <p class="x-suggest-hint" id="x-suggest-hint" hidden>3文字以上入力してください</p>
        </div>
        <div class="x-conditions" id="x-conditions" hidden></div>
        <p class="x-conditions-result" id="x-conditions-result" hidden></p>
      </div>
    `;
  }

  let inputHtml = '';

  switch (field.type) {
    case 'textarea':
      inputHtml = `<textarea
        name="${escapeHtml(field.name)}"
        id="field-${escapeHtml(field.name)}"
        class="form-textarea"
        rows="4"
        ${placeholder}${required}></textarea>`;
      break;

    case 'select': {
      const opts = (field.options ?? [])
        .map((o) => `<option value="${escapeHtml(o)}"${disabledChoice(field, o)}>${receptionOption(field, o)}</option>`)
        .join('');
      inputHtml = `<select
        name="${escapeHtml(field.name)}"
        id="field-${escapeHtml(field.name)}"
        class="form-select"${required}>
        <option value="">選択してください</option>
        ${opts}
      </select>`;
      break;
    }

    case 'radio': {
      const radios = (field.options ?? [])
        .map(
          (o) =>
            `<label class="radio-label">
              <input type="radio" name="${escapeHtml(field.name)}" value="${escapeHtml(o)}"${required}${disabledChoice(field, o)} />
              ${receptionOption(field, o)}
            </label>`,
        )
        .join('');
      inputHtml = `<div class="radio-group${field.columns === 2 ? ' two-col' : ''}">${radios}</div>`;
      break;
    }

    case 'checkbox': {
      const block = state.formDef?.layout && collectInputs(state.formDef.layout).find(block => block.name === field.name);
      const boxes = (field.options ?? [])
        .map(
          (o) =>
            `<label class="checkbox-label">
              <input type="checkbox" name="${escapeHtml(field.name)}" value="${escapeHtml(o)}"${disabledChoice(field, o)} />
              ${receptionOption(field, o)}${block?.fixedField === 'allergy' && block.choices?.some(choice => choice.label === o && choice.isOther) ? `<input type="text" data-allergy-other="${escapeHtml(field.name)}" aria-label="そのほかのアレルギー" maxlength="100" placeholder="自由に書く" />` : ''}
            </label>`,
        )
        .join('');
      inputHtml = `<div class="checkbox-group${field.columns === 2 ? ' two-col' : ''}">${boxes}</div>`;
      break;
    }

    default:
      inputHtml = `<input
        type="${escapeHtml(field.type)}"
        name="${escapeHtml(field.name)}"
        id="field-${escapeHtml(field.name)}"
        class="form-input"
        ${placeholder}${required} />`;
      break;
  }

  return `
    <div class="form-field">
      <label class="form-label" for="field-${escapeHtml(field.name)}">
        ${escapeHtml(field.label)}${requiredMark}
      </label>
      ${inputHtml}
    </div>
  `;
}

// ========== Styles ==========

function injectStyles(): void {
  if (document.getElementById('form-styles')) return;
  const style = document.createElement('style');
  style.id = 'form-styles';
  style.textContent = `
    .form-page { max-width: 480px; margin: 0 auto; padding: 16px; }
    .form-header { text-align: center; margin-bottom: 24px; }
    .form-header h1 { font-size: 20px; color: #333; margin-bottom: 8px; }
    .form-description { font-size: 14px; color: #999; }
    .form-profile { display: flex; align-items: center; justify-content: center; gap: 8px; margin-top: 12px; }
    .form-profile img { width: 36px; height: 36px; border-radius: 50%; }
    .form-profile span { font-size: 14px; font-weight: 600; }
    .form-body { background: #fff; border-radius: 12px; padding: 20px; box-shadow: var(--liff-card-shadow); }
    .form-field { margin-bottom: 20px; }
    .form-label { display: block; font-size: 14px; font-weight: 600; color: #333; margin-bottom: 6px; }
    .required-mark { color: #e53e3e; margin-left: 2px; }
    .form-input, .form-textarea, .form-select {
      width: 100%; padding: 12px; border: 1.5px solid #e0e0e0; border-radius: 8px;
      font-size: 16px; font-family: inherit; background: #fafafa;
      transition: border-color 0.15s; box-sizing: border-box;
      -webkit-appearance: none;
    }
    .form-input:focus, .form-textarea:focus, .form-select:focus {
      outline: none; border-color: #06C755; background: #fff;
    }
    .form-textarea { resize: vertical; min-height: 80px; }
    .form-select { background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%23666' d='M6 8L1 3h10z'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 12px center; }
    .radio-group, .checkbox-group { display: flex; flex-direction: column; gap: 10px; }
    .radio-group.two-col, .checkbox-group.two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .radio-label, .checkbox-label {
      display: flex; align-items: center; gap: 8px; font-size: 15px; color: #333;
      padding: 10px 12px; background: #fafafa; border-radius: 8px; border: 1.5px solid #e0e0e0;
      cursor: pointer; transition: border-color 0.15s;
    }
    .radio-label:has(input:checked), .checkbox-label:has(input:checked) {
      border-color: #06C755; background: #e8faf0;
    }
    .radio-label input, .checkbox-label input { accent-color: #06C755; width: 18px; height: 18px; }
    .radio-label input[type="radio"] { appearance: none; -webkit-appearance: none; width: 18px; height: 18px; border: 1.5px solid var(--color-choice-border, #c9ced6); border-radius: 50%; background: #fff; cursor: pointer; }
    .radio-label input[type="radio"]:checked { border-color: var(--color-selection-border, #087a3e); background: radial-gradient(circle, var(--color-selection-border, #087a3e) calc(var(--liff-radio-dot) / 2), #fff calc(var(--liff-radio-dot) / 2)); }
    .submit-btn {
      width: 100%; padding: 14px; border: none; border-radius: 8px;
      background: #06C755; color: #fff; font-size: 16px; font-weight: 700;
      cursor: pointer; font-family: inherit; margin-top: 8px; transition: opacity 0.15s;
    }
    .submit-btn:active { opacity: 0.85; }
    .submit-btn:disabled { background: #bbb; cursor: not-allowed; }
    .form-error { color: #e53e3e; font-size: 12px; margin-top: 4px; }
    .x-loading-spinner {
      width: 28px; height: 28px; border: 3px solid #333; border-top-color: #1D9BF0;
      border-radius: 50%; animation: x-spin 0.8s linear infinite;
    }
    @keyframes x-spin { to { transform: rotate(360deg); } }
    .x-autocomplete-wrap { position: relative; }
    .x-suggest-list {
      position: absolute; top: calc(100% + 4px); left: 0; right: 0; z-index: 100;
      background: #1a1a1a; border: 1.5px solid #333; border-radius: 8px;
      list-style: none; margin: 0; padding: 4px 0; box-shadow: 0 4px 12px rgba(0,0,0,0.4);
      max-height: 240px; overflow-y: auto;
    }
    .x-suggest-item {
      display: flex; align-items: center; gap: 10px;
      padding: 10px 12px; cursor: pointer; transition: background 0.1s;
    }
    .x-suggest-item:hover, .x-suggest-item.focused { background: #2a2a2a; }
    .x-suggest-avatar {
      width: 32px; height: 32px; border-radius: 50%; object-fit: cover; flex-shrink: 0;
      background: #333;
    }
    .x-suggest-avatar-placeholder {
      width: 32px; height: 32px; border-radius: 50%; background: #444;
      display: flex; align-items: center; justify-content: center;
      font-size: 14px; color: #aaa; flex-shrink: 0;
    }
    .x-suggest-names { display: flex; flex-direction: column; overflow: hidden; }
    .x-suggest-display { font-size: 14px; font-weight: 600; color: #f0f0f0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .x-suggest-username { font-size: 12px; color: #888; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .x-suggest-hint { font-size: 12px; color: #888; margin-top: 4px; }
    .x-conditions-card {
      margin-top: 12px;
      padding: 16px;
      background: #111;
      border-radius: 12px;
      border: 1px solid #222;
    }
    .x-condition-row {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 0;
      border-bottom: 1px solid #1a1a1a;
      font-size: 14px;
      color: #ccc;
    }
    .x-condition-row:last-child { border-bottom: none; }
    .x-condition-check {
      width: 28px;
      height: 28px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      font-weight: bold;
      flex-shrink: 0;
    }
    .x-condition-check.pass {
      background: rgba(6, 199, 85, 0.15);
      color: #06C755;
      border: 2px solid #06C755;
    }
    .x-condition-check.fail {
      background: rgba(229, 62, 62, 0.15);
      color: #e53e3e;
      border: 2px solid #e53e3e;
    }
    .x-condition-check.na {
      background: rgba(255,255,255,0.05);
      color: #555;
      border: 2px solid #333;
    }
    .x-condition-check.checking {
      background: rgba(255,255,255,0.05);
      color: #888;
      border: 2px solid #444;
    }
    .x-condition-check.checking .spin {
      display: inline-block;
      animation: spin 1s linear infinite;
      font-size: 12px;
    }
    @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
    .x-conditions-summary {
      margin-top: 12px;
      padding: 10px 16px;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 600;
      text-align: center;
    }
    .x-conditions-summary.pass {
      background: rgba(6, 199, 85, 0.1);
      color: #06C755;
      border: 1px solid rgba(6, 199, 85, 0.3);
    }
    .x-conditions-summary.fail {
      background: rgba(229, 62, 62, 0.1);
      color: #e53e3e;
      border: 1px solid rgba(229, 62, 62, 0.3);
    }
    .form-success { text-align: center; padding: 40px 20px; }
    .form-success .check { width: 64px; height: 64px; border-radius: 50%; background: #06C755; color: #fff; font-size: 32px; line-height: 64px; margin: 0 auto 16px; }
    .form-success h2 { font-size: 20px; color: #06C755; margin-bottom: 12px; }
    .form-success p { font-size: 14px; color: #666; line-height: 1.6; }
  `;
  document.head.appendChild(style);
}

// ========== Main Render ==========

function render(): void {
  const { formDef, profile } = state;
  if (!formDef) return;

  injectStyles();
  const app = getApp();
  const receptionHtml = state.receptionHtml;
  const closed = formDef.availability?.accepting === false;
  const profileHtml = (formDef.hideProfile || !profile?.pictureUrl)
    ? ''
    : `<div class="form-profile">
        <img src="${profile.pictureUrl}" alt="" />
        <span>${escapeHtml(profile.displayName)} さん</span>
      </div>`;


  const surveyFields = formDef.fields.filter((f) => f.name !== 'x_username');
  const xUsernameField = formDef.fields.find((f) => f.name === 'x_username');
  const hasTwoPages = !!xUsernameField && formDef.hasSubmitWebhook;

  const surveyFieldsHtml = surveyFields.map(renderField).join('');
  const xFieldHtml = xUsernameField ? renderField(xUsernameField) : '';

  if (hasTwoPages) {
    // ─── 2-page layout ───
    app.innerHTML = `
      <div class="form-page">
        <div class="form-header">
          <h1>${escapeHtml(formDef.name).replace(/\\n|\n/g, '<br>')}</h1>
          ${formDef.description && !formDef.hasSubmitWebhook ? `<p class="form-description">${escapeHtml(formDef.description).replace(/\\n|\n/g, '<br>')}</p>` : ''}
          ${profileHtml}
          ${receptionHtml}
        </div>
        <!-- Page 1: Survey -->
        <div id="form-page-1">
          <form id="survey-form" class="form-body" novalidate>
            ${surveyFieldsHtml}
            <button type="submit" class="submit-btn" id="nextBtn"${closed ? ' disabled' : ''}>次へ →</button>
          </form>
        </div>
        <!-- Page 2: X-Link -->
        <div id="form-page-2" hidden>
          <div class="form-header" style="padding-top:0">
            <h1>X-Link で受け取り</h1>
          </div>
          <form id="liff-form" class="form-body" novalidate>
            ${xFieldHtml}
            <button type="submit" class="submit-btn" id="submitBtn"${closed ? ' disabled' : ''}>受け取る</button>
          </form>
        </div>
      </div>
    `;

    // Page 1 → Page 2 transition
    document.getElementById('survey-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();

      if (closed) return;

      for (const field of surveyFields) {
        if (!field.required) continue;
        if (field.type === 'checkbox') {
          const checked = document.querySelectorAll<HTMLInputElement>(`input[name="${field.name}"]:checked`);
          if (checked.length === 0) {
            showFieldError(`${field.label} は必須項目です`);
            return;
          }
        } else if (field.type === 'radio') {
          const checked = document.querySelector<HTMLInputElement>(`input[name="${field.name}"]:checked`);
          if (!checked) {
            showFieldError(`${field.label} は必須項目です`);
            return;
          }
        } else {
          const el = document.querySelector<HTMLInputElement>(`[name="${field.name}"]`);
          if (!el || !el.value.trim()) {
            showFieldError(`${field.label} は必須項目です`);
            return;
          }
        }
      }


      const nextBtn = document.getElementById('nextBtn') as HTMLButtonElement;
      nextBtn.disabled = true;
      nextBtn.textContent = '保存中...';

      const surveyData: Record<string, unknown> = {};
      for (const field of surveyFields) {
        if (field.type === 'checkbox') {
          surveyData[field.name] = collectFormData()[field.name];
        } else if (field.type === 'radio') {
          surveyData[field.name] = document.querySelector<HTMLInputElement>(`input[name="${field.name}"]:checked`)?.value ?? '';
        } else {
          surveyData[field.name] = (document.querySelector<HTMLInputElement>(`[name="${field.name}"]`)?.value ?? '').trim();
        }
      }

      try {
        await apiCall(`/api/forms/${formDef.id}/partial`, {
          method: 'POST',
          body: JSON.stringify({ data: surveyData }),
        });
      } catch { /* non-blocking */ }


      document.getElementById('form-page-1')!.hidden = true;
      document.getElementById('form-page-2')!.hidden = false;
      window.scrollTo(0, 0);


      if (!_replierPoolReady) {
        const xInput = document.querySelector<HTMLInputElement>('.x-autocomplete-input');
        if (xInput) xInput.disabled = true;
        const wrap = document.querySelector('.x-autocomplete-wrap');
        if (wrap) {
          const overlay = document.createElement('div');
          overlay.id = 'x-loading-overlay';
          overlay.innerHTML = '<div class="x-loading-spinner"></div><p>X連携データを読み込み中...</p>';
          overlay.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:12px;padding:24px 0;color:#888;font-size:14px;';
          wrap.parentElement?.insertBefore(overlay, wrap);
        }
      }
    });

    attachFormEvents();
  } else {
    // ─── Single page layout (original) ───
    const fieldsHtml = formDef.fields.map(renderField).join('');
    app.innerHTML = `
      <div class="form-page">
        <div class="form-header">
          <h1>${escapeHtml(formDef.name).replace(/\\n|\n/g, '<br>')}</h1>
          ${formDef.description && !formDef.hasSubmitWebhook ? `<p class="form-description">${escapeHtml(formDef.description).replace(/\\n|\n/g, '<br>')}</p>` : ''}
          ${profileHtml}
          ${receptionHtml}
        </div>
        <form id="liff-form" class="form-body" novalidate>
          ${fieldsHtml}
          <button type="submit" class="submit-btn" id="submitBtn"${closed ? ' disabled' : ''}>送信する</button>
        </form>
      </div>
    `;

    attachFormEvents();
  }
}

async function showSubmitConditions(conditions: Record<string, boolean | null>, passed: boolean): Promise<void> {
  const existing = document.getElementById('submit-conditions');
  if (existing) existing.remove();

  const labels: Array<[string, string]> = [['reply', 'リプライ'], ['like', 'いいね'], ['repost', 'リポスト'], ['follow', 'フォロー']];

  const container = document.createElement('div');
  container.id = 'submit-conditions';
  container.innerHTML = '<div class="x-conditions-card" id="condition-card"></div>';

  const btn = document.getElementById('submitBtn');
  btn?.parentElement?.insertBefore(container, btn);

  const card = document.getElementById('condition-card')!;


  for (const [key, label] of labels) {
    const val = conditions[key];
    if (val === null || val === undefined) continue;

    // Show "checking" state
    const row = document.createElement('div');
    row.className = 'x-condition-row';
    row.innerHTML = `<div class="x-condition-check checking"><span class="spin">⏳</span></div><span>${label}を確認中...</span>`;
    card.appendChild(row);

    // 条件の確認経過が分かるよう、表示の間隔を空ける。
    await new Promise(r => setTimeout(r, 600));


    if (val) {
      row.innerHTML = `<div class="x-condition-check pass">✓</div><span>${label}</span>`;
    } else {
      row.innerHTML = `<div class="x-condition-check fail">✗</div><span>${label}</span>`;
    }
  }


  await new Promise(r => setTimeout(r, 400));

  const summary = document.createElement('div');
  if (passed) {
    summary.className = 'x-conditions-summary pass';
    summary.textContent = '🎉 条件クリア！';
  } else {
    summary.className = 'x-conditions-summary fail';
    summary.innerHTML = '条件を満たしていません<br><span style="font-size:12px;font-weight:normal">ポストにいいね・リプライ・リポストしてから再度お試しください</span>';
  }
  container.appendChild(summary);
}

function renderWebhookSuccess(message: string): void {
  const app = getApp();
  const lines = message.split('\n').map((l) => `<p>${escapeHtml(l)}</p>`).join('');
  app.innerHTML = `
    <div class="form-page">
      <div class="success-card">
        <div class="success-icon">🎉</div>
        <h2>おめでとうございます！</h2>
        <div class="success-message">${lines}</div>
        <button class="close-btn" id="closeBtn">閉じる</button>
      </div>
    </div>
  `;

  document.getElementById('closeBtn')?.addEventListener('click', () => {
    if (liff.isInClient()) {
      liff.closeWindow();
    } else {
      window.close();
    }
  });
}

function renderSuccess(): void {
  const app = getApp();
  app.innerHTML = `
    <div class="form-page">
      <div class="success-card">
        <div class="success-icon">✓</div>
        <h2>送信完了！</h2>
        <p class="success-message">ご回答ありがとうございました。</p>
        <button class="close-btn" id="closeBtn">閉じる</button>
      </div>
    </div>
  `;

  document.getElementById('closeBtn')?.addEventListener('click', () => {
    if (liff.isInClient()) {
      liff.closeWindow();
    } else {
      window.close();
    }
  });


  if (liff.isInClient()) {
    setTimeout(() => {
      try { liff.closeWindow(); } catch { /* ignore */ }
    }, 3000);
  }
}

function renderFormError(message: string): void {
  const app = getApp();
  app.innerHTML = `
    <div class="form-page">
      <div class="card">
        <h2 style="color: #e53e3e;">エラー</h2>
        <p class="error">${escapeHtml(message)}</p>
      </div>
    </div>
  `;
}

function showFieldError(message: string): void {
  const existing = getApp().querySelector('.form-error-msg');
  if (existing) existing.remove();
  const errEl = document.createElement('p');
  errEl.className = 'form-error-msg';
  errEl.style.cssText = 'color:#e53e3e;font-size:14px;margin:8px 0;text-align:center;';
  errEl.textContent = message;
  const btn = document.getElementById('nextBtn') || document.getElementById('submitBtn');
  btn?.parentElement?.insertBefore(errEl, btn);
}

function renderLoading(): void {
  const app = getApp();
  app.innerHTML = `
    <div class="form-page">
      <div class="card" style="text-align:center;padding:40px 20px;">
        <div class="loading-spinner"></div>
        <p style="margin-top:12px;color:#718096;">読み込み中...</p>
      </div>
    </div>
  `;
}

// ========== Form Submission ==========

function collectFormData(): Record<string, unknown> {
  const { formDef } = state;
  if (!formDef) return {};

  const result: Record<string, unknown> = {};

  for (const field of formDef.fields) {
    if (field.type === 'checkbox') {
      const checked = Array.from(
        document.querySelectorAll<HTMLInputElement>(
          `input[name="${field.name}"]:checked`,
        ),
      ).map((el) => el.value);
      const block = formDef.layout && collectInputs(formDef.layout).find(block => block.name === field.name && block.fixedField === 'allergy');
      const other = block?.choices?.find(choice => choice.isOther);
      if (other && checked.includes(other.label)) {
        const value = document.querySelector<HTMLInputElement>(`[data-allergy-other="${CSS.escape(field.name)}"]`)?.value.trim() ?? '';
        checked.splice(checked.indexOf(other.label), 1, value);
      }
      result[field.name] = checked;
    } else if (field.type === 'radio') {
      const checked = document.querySelector<HTMLInputElement>(
        `input[name="${field.name}"]:checked`,
      );
      result[field.name] = checked?.value ?? '';
    } else {
      const el = document.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
        `[name="${field.name}"]`,
      );
      result[field.name] = el?.value ?? '';
    }
  }

  return result;
}

function validateForm(): string | null {
  const { formDef } = state;
  if (!formDef) return null;
  const values = collectFormData();
  for (const block of formDef.layout ? collectInputs(formDef.layout) : []) {
    if (block.fixedField === 'allergy' && Array.isArray(values[block.name]) && (values[block.name] as string[]).includes('')) return 'そのほかのアレルギーを書いてください';
  }

  for (const field of formDef.fields) {
    if (!field.required) continue;

    if (field.type === 'checkbox') {
      const checked = document.querySelectorAll<HTMLInputElement>(
        `input[name="${field.name}"]:checked`,
      );
      if (checked.length === 0) return `${field.label} は必須項目です`;
    } else if (field.type === 'radio') {
      const checked = document.querySelector<HTMLInputElement>(
        `input[name="${field.name}"]:checked`,
      );
      if (!checked) return `${field.label} は必須項目です`;
    } else {
      const el = document.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
        `[name="${field.name}"]`,
      );
      if (!el || !el.value.trim()) return `${field.label} は必須項目です`;
    }
  }

  return null;
}

interface FormSubmitPayload {
  status: number;
  json: {
    success?: boolean;
    error?: string;
    code?: string;
    data?: { webhookPassed?: boolean; complete?: boolean };
    retryable?: boolean;
    idempotencyKey?: string;
  } | null;
}

/** 内容違い・期限切れの使い回し。新しいキーへの付け替えは利用者の明示の操作のときだけ行う。 */
class FormSubmitConflictError extends Error {
  constructor(readonly code: 'idempotency_content_mismatch' | 'idempotency_expired') {
    super(code);
  }
}

export async function postFormSubmit(
  path: string,
  body: Record<string, unknown>,
  key: FormIdempotencyKey,
): Promise<FormSubmitPayload> {
  const res = await apiCall(path, {
    method: 'POST',
    headers: buildFormSubmitHeaders(key),
    body: JSON.stringify(body),
  });
  const payload: unknown = await res.clone().json().catch(() => null);
  const json = (res.ok || payload === null ? payload : { ...legacyApiErrorBody(payload) as object, error: readApiError(payload).message }) as FormSubmitPayload['json'];
  return { status: res.status, json };
}

/**
 * 送信の実行。202(未完)は同じキーで送り直し、元のキーへの誘導は
 * 付け替えて続ける。新しい回答を作る付け替えはここではしない。
 */
async function postFormSubmitWithResume(
  path: string,
  body: Record<string, unknown>,
  key: FormIdempotencyKey,
): Promise<{ payload: FormSubmitPayload; key: FormIdempotencyKey }> {
  let currentKey = key;
  let last: FormSubmitPayload = { status: 0, json: null };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    last = await postFormSubmit(path, body, currentKey);
    if (last.status === 202 && last.json?.retryable) {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }
    const guided = last.json?.code === 'idempotency_recovery_pending'
      ? last.json?.idempotencyKey
      : undefined;
    if (last.status === 409 && guided && guided !== currentKey) {
      currentKey = toFormIdempotencyKey(guided);
      state.submitIdempotencyKey = currentKey;
      continue;
    }
    return { payload: last, key: currentKey };
  }
  return { payload: last, key: currentKey };
}

function throwOnFormSubmitError(payload: FormSubmitPayload, fallback: string): void {
  const { status, json } = payload;
  if (status === 200 || status === 201) return;
  if (status === 202) {
    throw new Error('送信を受け付けましたが、一部の処理が終わっていません。時間をおいて送り直してください。');
  }
  const code = json?.code;
  if (status === 409 && (code === 'idempotency_content_mismatch' || code === 'idempotency_expired')) {
    throw new FormSubmitConflictError(code);
  }
  throw new Error(`${status}: ${json?.error || fallback}`);
}

async function submitForm(): Promise<void> {
  if (state.submitting || !state.formDef || state.formDef.availability?.accepting === false) return;
  // DOMを書き換えて満杯の選択肢を選んでも送信しない。最終判断はAPIで行う。
  for (const field of state.formDef.fields) {
    if (!field.options) continue;
    const selected = Array.from(document.querySelectorAll<HTMLInputElement | HTMLOptionElement>(`[name="${CSS.escape(field.name)}"]:checked, [name="${CSS.escape(field.name)}"] option:checked`));
    if (selected.some(el => choiceCapacity(field, el.value)?.full)) { showFieldError('受付終了の選択肢があります。選び直してください。'); return; }
  }

  const validationError = validateForm();
  if (validationError) {
    const existing = getApp().querySelector('.form-error-msg');
    if (existing) existing.remove();
    const errEl = document.createElement('p');
    errEl.className = 'form-error-msg';
    errEl.style.cssText = 'color:#e53e3e;font-size:14px;margin:8px 0;text-align:center;';
    errEl.textContent = validationError;
    const submitBtn = document.getElementById('submitBtn');
    submitBtn?.parentElement?.insertBefore(errEl, submitBtn);
    return;
  }

  state.submitting = true;
  const submitBtn = document.getElementById('submitBtn') as HTMLButtonElement | null;
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = '送信中...';
  }
  // 論理送信単位の安定したキー。連打・通信再送は同じキーで送る。
  if (!state.submitIdempotencyKey) state.submitIdempotencyKey = newFormIdempotencyKey();
  const idemKey = state.submitIdempotencyKey;

  try {
    const data = collectFormData();
    clientLogger.log("client_form_log");

    // /repliers で確認済みの参加資格を使う。
    if (state.formDef.hasSubmitWebhook) {
      // 未確認の入力で通過しないよう、確認済みの候補から選ばれたことを検証する。
      const xField = ((data.x_username as string) ?? '').trim().replace(/^@/, '');
      if (!xField || xField !== state.verifiedXUsername) {
        state.submitting = false;
        if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = '送信する'; }
        const existing = getApp().querySelector('.form-error-msg');
        if (existing) existing.remove();
        const errEl = document.createElement('p');
        errEl.className = 'form-error-msg';
        errEl.style.cssText = 'color:#e53e3e;font-size:14px;margin:8px 0;text-align:center;';
        errEl.textContent = !xField
          ? 'X IDを入力してください'
          : 'X IDを入力後、入力欄の外をタップして確認してください';
        submitBtn?.parentElement?.insertBefore(errEl, submitBtn);
        return;
      }

      // 条件は /repliers で確認済みなので、その結果を表示する。
      const allPassConditions: Record<string, boolean | null> = {
        reply: true,
        like: true,
        repost: true,
        follow: true,
      };
      if (submitBtn) submitBtn.textContent = '判定中...';
      await showSubmitConditions(allPassConditions, true);
      await new Promise(r => setTimeout(r, 500));

      // Flex 自体は LINE の push で届けるため、画面では一般的な完了表示を使う。
      const rawMsg = state.formDef.onSubmitMessageContent || '条件をクリアしました！';
      const successMsg = rawMsg.trimStart().startsWith('{') ? '特典をLINEでお送りしました！' : rawMsg;

      const webhookBody: Record<string, unknown> = { data: { ...data } };
      if (state.refTrackedLinkId) webhookBody.trackedLinkId = state.refTrackedLinkId;

      const { payload: webhookPayload } = await postFormSubmitWithResume(
        `/api/forms/${state.formDef.id}/submit`,
        webhookBody,
        idemKey,
      );
      throwOnFormSubmitError(webhookPayload, '送信に失敗しました');
      // クライアントの判定だけを信じず、サーバーの再確認結果を検証する。
      if (webhookPayload.json?.data?.webhookPassed === false) {
        throw new Error(state.formDef.onSubmitWebhookFailMessage || '条件を満たしていません');
      }
      renderWebhookSuccess(successMsg);
      return;
    }

    const body: Record<string, unknown> = { data };
    if (state.refTrackedLinkId) body.trackedLinkId = state.refTrackedLinkId;
    clientLogger.log("client_form_log");

    const { payload } = await postFormSubmitWithResume(
      `/api/forms/${state.formDef.id}/submit`,
      body,
      idemKey,
    );
    clientLogger.log("client_form_log");
    throwOnFormSubmitError(payload, '送信に失敗しました');

    renderSuccess();
  } catch (err) {
    state.submitting = false;
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = '送信する';
    }
    const existing = getApp().querySelector('.form-error-msg');
    if (existing) existing.remove();
    const errEl = document.createElement('p');
    errEl.className = 'form-error-msg';
    errEl.style.cssText = 'color:#e53e3e;font-size:14px;margin:8px 0;text-align:center;';
    if (err instanceof FormSubmitConflictError) {
      // 自動では送り直さない。新しい回答として送るのは利用者の操作のときだけ。
      errEl.textContent = err.code === 'idempotency_expired'
        ? '送信の有効期限が切れました。もう一度送る場合は下のボタンから送り直してください。'
        : '送信済みの内容と異なるため、そのままでは送れません。別の回答として送る場合は下のボタンから送り直してください。';
    } else {
      errEl.textContent = customerMessage(err, '送信に失敗しました');
    }
    const btn = document.getElementById('submitBtn');
    btn?.parentElement?.insertBefore(errEl, btn);
    if (err instanceof FormSubmitConflictError) {
      const resendBtn = document.createElement('button');
      resendBtn.type = 'button';
      resendBtn.textContent = '別の回答として送り直す';
      resendBtn.style.cssText = 'display:block;margin:8px auto;padding:8px 16px;';
      resendBtn.onclick = () => {
        resendBtn.remove();
        state.submitIdempotencyKey = newFormIdempotencyKey();
        void submitForm();
      };
      errEl.after(resendBtn);
    }
  }
}

function attachXAutocomplete(): void {
  const input = document.querySelector<HTMLInputElement>('.x-autocomplete-input');
  if (!input) return;

  const suggestList = document.getElementById('x-suggest-list') as HTMLUListElement | null;
  const hint = document.getElementById('x-suggest-hint');
  const conditionsEl = document.getElementById('x-conditions');
  const conditionsResult = document.getElementById('x-conditions-result');
  if (!suggestList) return;

  let verifyTimer: ReturnType<typeof setTimeout> | null = null;
  let focusedIndex = -1;
  let replierPool: XFollowerSuggestion[] = [];


  const gateIdForPool = getGateId();
  if (state.xHarnessBaseUrl && gateIdForPool) {
    fetch(`${state.xHarnessBaseUrl}/api/engagement-gates/${encodeURIComponent(gateIdForPool)}/repliers`)
      .then(r => r.json())
      .then((json: { success: boolean; data?: XFollowerSuggestion[] }) => {
        replierPool = json.data ?? [];
        _replierPoolReady = true;

        const overlay = document.getElementById('x-loading-overlay');
        if (overlay) {
          overlay.remove();
          input.disabled = false;
          input.focus();
        }
      })
      .catch(() => {
        _replierPoolReady = true;
        const overlay = document.getElementById('x-loading-overlay');
        if (overlay) {
          overlay.remove();
          input.disabled = false;
        }
      });
  } else {
    _replierPoolReady = true;
  }

  function hideConditions(): void {
    if (conditionsEl) conditionsEl.hidden = true;
    if (conditionsResult) conditionsResult.hidden = true;
  }

  function hideSuggestions(): void {
    suggestList!.hidden = true;
    suggestList!.innerHTML = '';
    focusedIndex = -1;
    if (hint) hint.hidden = true;
  }

  function selectSuggestion(username: string): void {
    input!.value = username;
    state.verifiedXUsername = username;
    hideSuggestions();
    input!.focus();
    void triggerVerify(username);
  }

  function updateFocus(items: NodeListOf<Element>): void {
    items.forEach((el, i) => {
      el.classList.toggle('focused', i === focusedIndex);
    });
    const focused = items[focusedIndex] as HTMLElement | undefined;
    focused?.scrollIntoView({ block: 'nearest' });
  }

  interface VerifyCondition {
    type: string;
    label: string;
    required: boolean;
    passed: boolean;
  }

  interface VerifyResult {
    eligible: boolean;
    userNotFound?: boolean;
    conditions?: VerifyCondition[];
  }

  function renderConditions(result: VerifyResult): void {
    if (!conditionsEl || !conditionsResult) return;

    if (result.userNotFound) {
      conditionsEl.hidden = true;
      conditionsResult.innerHTML = '❌ Xアカウントが見つかりません<br><span style="font-size:11px;font-weight:normal">IDを確認してもう一度お試しください</span>';
      conditionsResult.className = 'x-conditions-summary fail';
      conditionsResult.hidden = false;
      return;
    }

    const conditionDefs = [
      { key: 'reply', label: 'リプライ' },
      { key: 'like', label: 'いいね' },
      { key: 'repost', label: 'リポスト' },
      { key: 'follow', label: 'フォロー' },
    ];

    const conditions = result.conditions ?? [];


    const condMap: Record<string, VerifyCondition> = {};
    for (const c of conditions) {
      condMap[c.type] = c;
    }

    let rowsHtml = '';
    for (const def of conditionDefs) {
      const cond = condMap[def.key];
      if (!cond) continue;
      if (!cond.required) {
        rowsHtml += `
          <div class="x-condition-row">
            <div class="x-condition-check na">—</div>
            <span>${escapeHtml(def.label)}</span>
          </div>`;
      } else if (cond.passed) {
        rowsHtml += `
          <div class="x-condition-row">
            <div class="x-condition-check pass">✓</div>
            <span>${escapeHtml(def.label)}</span>
          </div>`;
      } else {
        rowsHtml += `
          <div class="x-condition-row">
            <div class="x-condition-check fail">✗</div>
            <span>${escapeHtml(def.label)}</span>
          </div>`;
      }
    }

    if (rowsHtml) {
      conditionsEl.innerHTML = `<div class="x-conditions-card">${rowsHtml}</div>`;
      conditionsEl.hidden = false;
    } else {
      conditionsEl.hidden = true;
    }

    if (result.eligible) {
      conditionsResult.textContent = '🎉 条件クリア！特典を受け取れます';
      conditionsResult.className = 'x-conditions-summary pass';
    } else {
      conditionsResult.textContent = '条件を満たしていません';
      conditionsResult.className = 'x-conditions-summary fail';
    }
    conditionsResult.hidden = false;
  }

  async function triggerVerify(username: string): Promise<void> {
    const clean = username.trim().replace(/^@/, '');
    if (!state.xHarnessBaseUrl || !clean) return;
    const gateId = getGateId();
    if (!gateId) return;

    try {
      const url = `${state.xHarnessBaseUrl}/api/engagement-gates/${encodeURIComponent(gateId)}/verify?username=${encodeURIComponent(clean)}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error('verify failed');
      const json = await res.json() as { success: boolean; data?: VerifyResult };
      const verifyData = json.data;
      if (verifyData) {
        renderConditions(verifyData);
        // 候補から選ばなくても確認済みの利用者は送信可能にする。参加資格の最終判定はサーバーの Webhook が行う。
        if (!verifyData.userNotFound) {
          state.verifiedXUsername = clean;
          if (input) input.value = clean;
        }
      }
    } catch {
      // エラー時に古い条件の確認結果を見せないよう、先に隠す。
      hideConditions();
      // 外部 API の失敗でも、利用者が次の行動を選べる説明を出す。
      if (conditionsResult) {
        conditionsResult.innerHTML = '⚠️ 確認中にエラーが発生しました<br><span style="font-size:11px;font-weight:normal">しばらく待ってからもう一度お試しください</span>';
        conditionsResult.className = 'x-conditions-summary fail';
        conditionsResult.hidden = false;
      }
    }
  }

  function showSuggestions(suggestions: XFollowerSuggestion[]): void {
    suggestList!.innerHTML = '';
    focusedIndex = -1;

    if (suggestions.length === 0) {
      suggestList!.hidden = true;
      if (hint) {
        hint.innerHTML = replierPool.length === 0
          ? '<span style="color:#e53e3e">⏳ まだリアクションがありません</span><br><span style="font-size:11px;color:#888">ポストにリポスト＆フォローしてから再度お試しください</span>'
          : '<span style="color:#888">候補に表示されなくても、そのままIDを入力して送信できます</span>';
        hint.hidden = false;
      }
      return;
    }

    if (hint) hint.hidden = true;
    for (const s of suggestions) {
      const li = document.createElement('li');
      li.className = 'x-suggest-item';
      li.dataset.username = s.username;
      const avatarHtml = s.profileImageUrl
        ? `<img class="x-suggest-avatar" src="${escapeHtml(s.profileImageUrl)}" alt="" />`
        : `<div class="x-suggest-avatar-placeholder">@</div>`;
      li.innerHTML = `
        ${avatarHtml}
        <div class="x-suggest-names">
          <span class="x-suggest-display">${escapeHtml(s.displayName)}</span>
          <span class="x-suggest-username">@${escapeHtml(s.username)}</span>
        </div>
      `;
      li.addEventListener('mousedown', (e) => {
        e.preventDefault(); // クリック処理より先に入力欄がフォーカスを失わないようにする。
        selectSuggestion(s.username);
      });
      suggestList!.appendChild(li);
    }
    suggestList!.hidden = false;
  }

  input.addEventListener('input', () => {
    const q = input.value.trim().replace(/^@/, '');
    if (verifyTimer !== null) clearTimeout(verifyTimer);
    // 手入力で値が変わった場合は、前の確認済み状態を引き継がない。
    if (q !== state.verifiedXUsername) state.verifiedXUsername = '';

    if (!q) {
      hideSuggestions();
      hideConditions();
      return;
    }

    if (q.length < 3) {
      hideSuggestions();
      hideConditions();
      if (hint) { hint.textContent = '3文字以上入力してください'; hint.hidden = false; }
      return;
    }

    if (hint) hint.hidden = true;
    const qLower = q.toLowerCase();
    const matches = replierPool.filter(r =>
      r.username.toLowerCase().includes(qLower) ||
      r.displayName.toLowerCase().includes(qLower)
    ).slice(0, 5);
    showSuggestions(matches);
  });

  input.addEventListener('keydown', (e) => {
    const items = suggestList!.querySelectorAll('.x-suggest-item');
    if (!items.length) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      focusedIndex = Math.min(focusedIndex + 1, items.length - 1);
      updateFocus(items);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      focusedIndex = Math.max(focusedIndex - 1, 0);
      updateFocus(items);
    } else if (e.key === 'Enter' && focusedIndex >= 0) {
      e.preventDefault();
      const focused = items[focusedIndex] as HTMLElement;
      const username = focused.dataset.username;
      if (username) selectSuggestion(username);
    } else if (e.key === 'Escape') {
      hideSuggestions();
    }
  });

  input.addEventListener('blur', () => {
    // 候補の mousedown が先に発火するよう、フォーカス喪失の処理を少し遅らせる。
    setTimeout(() => {
      hideSuggestions();

      const username = input.value.trim().replace(/^@/, '');
      if (username && getGateId()) {
        if (verifyTimer !== null) clearTimeout(verifyTimer);
        verifyTimer = setTimeout(() => {
          void triggerVerify(username);
        }, 300);
      }
    }, 150);
  });
}

function attachFormEvents(): void {
  const form = document.getElementById('liff-form');
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    void submitForm();
  });
  attachXAutocomplete();
}

// ========== Init ==========

export async function initForm(formId: string | null, openBookingForm?: () => Promise<void>): Promise<void> {
  if (!formId) {
    renderFormError('フォームIDが指定されていません');
    return;
  }

  renderLoading();

  try {

    const [profile, res] = await Promise.all([
      liff.getProfile(),
      apiCall(`/api/forms/${formId}`),
    ]);

    state.profile = profile;


    try {
      state.friendId = localStorage.getItem(UUID_STORAGE_KEY);
    } catch {
      // silent
    }

    // 友だち情報を正しく保存できるよう、UUID の結び付けを試す。失敗しても画面は継続する。
    const rawIdToken = liff.getIDToken();
    if (rawIdToken) {
      apiCall('/api/liff/link', {
        method: 'POST',
        body: JSON.stringify({
          idToken: rawIdToken,
          displayName: profile.displayName,
          existingUuid: state.friendId,
        }),
      }).then(async (linkRes) => {
        if (linkRes.ok) {
          const data = await linkRes.json() as { success: boolean; data?: { userId?: string } };
          if (data?.data?.userId) {
            try {
              localStorage.setItem(UUID_STORAGE_KEY, data.data.userId);
              state.friendId = data.data.userId;
            } catch { /* silent */ }
          }
        }
      }).catch(() => { /* silent */ });
    }

    if (!res.ok) {
      if (res.status === 404) {
        renderFormError('フォームが見つかりません');
      } else {
        renderFormError('フォームの読み込みに失敗しました');
      }
      return;
    }

    const json = await res.json() as { success: boolean; data?: FormDef };
    if (!json.success || !json.data) {
      renderFormError('フォームの読み込みに失敗しました');
      return;
    }

    if (!json.data.isActive) {
      renderFormError('このフォームは現在受付を停止しています');
      return;
    }

    // 予約ブロックは共通の画面へ。通常のフォームの既存受付・再送は保つ。
    if (json.data.layout && collectInputs(json.data.layout).some(block => block.type === 'booking')) {
      if (!openBookingForm) throw new Error('booking_form_opener_missing');
      await openBookingForm();
      return;
    }

    state.formDef = json.data;
    applyCustomerFormTheme(json.data.layout?.options.theme);
    state.receptionHtml = json.data.availability ? (await import('./form-reception.js')).renderFormReception(json.data.availability) : '';
    // ブラウザ・LINE の上の帯に出る題。フォームの名前（1行目）にする。
    document.title = json.data.name.split(/\\n|\n/)[0] || document.title;

    // 保存した Webhook から導いた信頼できる origin だけを使い、生のパス・クエリ・秘密ヘッダをブラウザへ渡さない。
    const urlParams = new URLSearchParams(window.location.search);
    const xhParam = urlParams.get('xh');
    const requestedOrigin = xhParam?.replace(/\/$/, '') ?? null;
    state.xHarnessBaseUrl =
      requestedOrigin && requestedOrigin === json.data.webhookOrigin
        ? requestedOrigin
        : json.data.webhookOrigin;

    // キャンペーンへ報酬を帰属できるよう、友だち追加URLの ref を回答まで引き継ぐ。
    const refParam = urlParams.get('ref');
    if (refParam) {
      state.refTrackedLinkId = refParam;
    }

    render();

    // 開封の記録失敗でフォーム表示を止めない。
    apiCall(`/api/forms/${state.formDef!.id}/opened`, {
      method: 'POST',
      body: JSON.stringify({}),
    }).catch(() => { /* silent */ });
  } catch (err) {
    // 内部の英語の文（通信の失敗など）はお客さまに出さない。
    clientLogger.error("client_form_failed");
    renderFormError('フォームを読み込めませんでした。時間をおいて、もう一度開いてください。');
  }
}
