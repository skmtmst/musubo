import { checkAiInput, describeAiScreen, jstDate, type AiScreen, type AiValues } from '@line-crm/shared';
import { choicesFor } from './choices.js';
import type { AiConnection } from './connections.js';
import { keepInput } from './inputs.js';
import { availableScreens } from './screens.js';

/** 1回の頼みで続けて作れる数。 */
const MAX_ITEMS = 20;

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

/** ログインでつないだ AI が使える道具。どれも、お店の設定は何も変えない。 */
export const AI_TOOLS = [
  {
    name: 'list_screens',
    title: 'musubo の画面を知る',
    description: 'musubo（お店の予約と LINE の管理画面）で、入力を手伝える画面の一覧。お店の人が何かを作りたい・変えたいと言ったら、まずこれで合う画面を探す。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: readOnly,
  },
  {
    name: 'get_screen_fields',
    title: '画面の欄を知る',
    description: '1つの画面の欄と、選べるものを知る。必要な欄が会話に出ていなければ、prepare_input の前にお店の人へ聞く。値段・日付・人数・送る相手は想像で決めない。',
    inputSchema: { type: 'object', properties: { screen: { type: 'string', description: 'list_screens の screen' } }, required: ['screen'], additionalProperties: false },
    annotations: readOnly,
  },
  {
    name: 'prepare_input',
    title: '入力した画面を開くリンクを作る',
    description: '欄の中身を渡すと、その中身が入った画面を開くリンクが返る。保存はされない。リンクをお店の人に渡し、中身を確かめて保存してもらう。同じ画面で複数作る時は items に並べる。',
    inputSchema: {
      type: 'object',
      properties: {
        screen: { type: 'string', description: 'list_screens の screen' },
        items: { type: 'array', minItems: 1, maxItems: MAX_ITEMS, items: { type: 'object' }, description: 'get_screen_fields の欄の key と中身の組。1つ保存するごとに次が開く' },
      },
      required: ['screen', 'items'],
      additionalProperties: false,
    },
    annotations: { ...readOnly, readOnlyHint: false },
  },
] as const;

export type AiToolName = (typeof AI_TOOLS)[number]['name'];
export const isAiTool = (name: string): name is AiToolName => AI_TOOLS.some((tool) => tool.name === name);

export interface ToolAnswer { ok: boolean; data: unknown; log: { summary: string; screen: string | null } | null }

const refuse = (message: string, screen: AiScreen | null = null): ToolAnswer =>
  ({ ok: false, data: { error: message }, log: { summary: screen ? `${screen.title}（入力の形が合わない）` : '無い画面', screen: screen?.key ?? null } });

async function prepare(db: D1Database, connection: AiConnection, screen: AiScreen, raw: unknown, adminUrl: string, now: number): Promise<ToolAnswer> {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_ITEMS) return refuse(`items は1〜${MAX_ITEMS}個で渡してください`, screen);
  const choices = await choicesFor(db, connection.account_id, screen);
  const checked = raw.map((item) => checkAiInput(screen, item, choices, jstDate(new Date(now))));
  const problems = checked.flatMap((result, index) => result.problems.map((problem) => raw.length > 1 ? `${index + 1}つ目：${problem}` : problem));
  if (problems.length) return refuse(problems.slice(0, 20).join('\n'), screen);
  const id = await keepInput(db, connection, screen, checked.map((result): AiValues => result.values), now);
  return {
    ok: true,
    data: { url: `${adminUrl}/ai-input#${id}`, screen: screen.title, message: 'まだ保存されていません。このリンクを開いて、中身を確かめて保存するよう、お店の人に伝えてください。24時間使えます。' },
    log: null,
  };
}

export async function runAiTool(db: D1Database, connection: AiConnection, name: AiToolName, args: Record<string, unknown>, adminUrl: string, now: number): Promise<ToolAnswer> {
  const today = jstDate(new Date(now));
  const screens = await availableScreens(db, connection.account_id);
  if (name === 'list_screens') {
    return { ok: true, data: { today, screens: screens.map((screen) => ({ screen: screen.key, title: screen.title, purpose: screen.purpose })) }, log: { summary: '画面の一覧', screen: null } };
  }
  const screen = screens.find((item) => item.key === args.screen);
  if (!screen) return refuse('その画面はありません。list_screens で確かめてください');
  if (name === 'prepare_input') return prepare(db, connection, screen, args.items, adminUrl, now);
  const choices = await choicesFor(db, connection.account_id, screen);
  return { ok: true, data: { today, ...describeAiScreen(screen, choices) }, log: { summary: `${screen.title}の選べるもの`, screen: screen.key } };
}
