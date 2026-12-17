// 초소형 AI에게 '엉뚱해도 되는 말'(주방장 멘트·기분 한마디·콤보 별명)만 맡기는 곳.
// AI는 룰 엔진이 확정한 결과를 읽기만 하고, 점수·규칙·상태는 바꾸지 못한다.
// AI 응답이 없거나 형식이 틀리면 칸마다 기본 멘트로 채워 게임이 멈추지 않게 한다.

import type { DishResult, GameState } from '../types.ts';
import type { GameData } from '../rules.ts';
import { loadJson } from '../rules.ts';
import { currentWeather } from '../engine.ts';
import { freshnessState } from '../freshness.ts';

// AI에 넘기는 턴 요약. 엔진 내부 구조 대신 짧고 사람이 읽을 만한 값만 담아 작은 모델도 다루게 한다.
export interface CommentaryInput {
  day: number;
  meal: string;
  weather: { date: string; tempMaxC: number; tempMinC: number; humidityPct: number; rainy: boolean };
  dish: { name: string; score: number; totalMultiplier: number; multipliers: string[]; ingredients: string[] };
  pantryAlerts: { name: string; dDay: number }[];
}

export interface Commentary {
  chefLine: string;
  mood: string;
  comboNickname: string;
  // 칸마다 AI 값인지 기본 멘트인지. 화면·테스트가 폴백 여부를 알 수 있게 한다.
  source: { chefLine: 'ai' | 'fallback'; mood: 'ai' | 'fallback'; comboNickname: 'ai' | 'fallback' };
  error?: string;
}

// AI가 내야 하는 JSON의 각 칸 이름과 최대 글자 수. 넘치면 그 칸은 폴백한다.
export const COMMENTARY_LIMITS = { chef_line: 80, mood: 40, combo_nickname: 20 } as const;

export function buildCommentaryInput(state: GameState, dish: DishResult, data: GameData): CommentaryInput {
  const w = currentWeather(state);
  const alerts = state.pantry
    .filter((p) => freshnessState(p.dDay, data.rules.freshness) !== 'fresh')
    .sort((a, b) => a.dDay - b.dDay)
    .slice(0, 3)
    .map((p) => ({ name: data.ingredient.get(p.cardId)!.name, dDay: p.dDay }));
  return {
    day: state.dayIndex + 1,
    meal: data.rules.session.mealNames[state.mealIndex] ?? `${state.mealIndex + 1}끼`,
    weather: { date: w.date, tempMaxC: w.tempMaxC, tempMinC: w.tempMinC, humidityPct: w.humidityPct, rainy: w.precipitationMm > 0 },
    dish: {
      name: dish.dishName,
      score: dish.score,
      totalMultiplier: dish.totalMultiplier,
      multipliers: dish.multipliers.map((m) => `${m.label} ×${m.value}`),
      ingredients: dish.ingredientIds.map((id) => data.ingredient.get(id)!.name),
    },
    pantryAlerts: alerts,
  };
}

export const SYSTEM_PROMPT = [
  '너는 요리 덱빌딩 게임의 엉뚱하고 유머러스한 주방장 캐릭터다.',
  '점수·배수·규칙은 이미 확정됐다. 숫자를 새로 만들거나 바꾸거나 평가하지 마라.',
  '입력 JSON을 보고 아래 형식의 JSON 한 개만 출력한다. 설명·코드블록·다른 글자는 쓰지 않는다.',
  `{"chef_line": "주방장 한마디(${COMMENTARY_LIMITS.chef_line}자 이내)", "mood": "먹은 사람 기분 한 줄(${COMMENTARY_LIMITS.mood}자 이내)", "combo_nickname": "이 조합의 별명(${COMMENTARY_LIMITS.combo_nickname}자 이내)"}`,
  '한국어로, 엉뚱해도 되지만 욕설·혐오·건강 조언은 하지 않는다.',
].join('\n');

export function buildUserPrompt(input: CommentaryInput): string {
  return JSON.stringify(input);
}

// AI 원문에서 JSON 객체를 꺼내 칸별로 검사한다. 통과한 칸만 돌려준다.
export function parseCommentary(raw: string): { fields: Partial<Record<keyof typeof COMMENTARY_LIMITS, string>>; error?: string } {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return { fields: {}, error: 'JSON 객체를 찾지 못함' };
  let obj: unknown;
  try {
    obj = JSON.parse(raw.slice(start, end + 1));
  } catch (e) {
    return { fields: {}, error: `JSON 해석 실패: ${(e as Error).message}` };
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return { fields: {}, error: 'JSON 객체가 아님' };
  const fields: Partial<Record<keyof typeof COMMENTARY_LIMITS, string>> = {};
  const bad: string[] = [];
  for (const key of Object.keys(COMMENTARY_LIMITS) as (keyof typeof COMMENTARY_LIMITS)[]) {
    const v = (obj as Record<string, unknown>)[key];
    const text = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
    if (text && [...text].length <= COMMENTARY_LIMITS[key]) fields[key] = text;
    else bad.push(key);
  }
  return { fields, error: bad.length ? `형식이 틀린 칸: ${bad.join(', ')}` : undefined };
}

interface FallbackLines {
  chefLine: string[];
  mood: string[];
  comboNickname: string[];
  alertLine: string[];
}

let cachedLines: FallbackLines | null = null;
function fallbackLines(): FallbackLines {
  return (cachedLines ??= loadJson<FallbackLines>('fallback-lines.json'));
}

// 같은 턴이면 같은 멘트가 나오도록 입력으로 고른다(난수 상태를 건드리지 않기 위해).
function pickIndex(input: CommentaryInput, salt: string, length: number): number {
  const key = `${input.day}|${input.meal}|${input.dish.name}|${salt}`;
  let h = 2166136261;
  for (const ch of key) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return (h >>> 0) % length;
}

function fill(template: string, input: CommentaryInput): string {
  return template
    .replaceAll('{dish}', input.dish.name)
    .replaceAll('{mult}', String(input.dish.totalMultiplier))
    .replaceAll('{score}', String(input.dish.score))
    .replaceAll('{temp}', String(input.weather.tempMaxC))
    .replaceAll('{alert}', input.pantryAlerts[0]?.name ?? '냉장고');
}

export function fallbackCommentary(input: CommentaryInput): Omit<Commentary, 'source' | 'error'> {
  const lines = fallbackLines();
  const chefPool = input.pantryAlerts.length ? [...lines.chefLine, ...lines.alertLine] : lines.chefLine;
  return {
    chefLine: fill(chefPool[pickIndex(input, 'chef', chefPool.length)], input),
    mood: lines.mood[pickIndex(input, 'mood', lines.mood.length)],
    comboNickname: lines.comboNickname[pickIndex(input, 'combo', lines.comboNickname.length)],
  };
}

// 프롬프트 한 번을 보내고 문자열을 받는 최소 계약. 어떤 모델이든 이것만 맞추면 붙는다.
export interface CommentaryProvider {
  name: string;
  complete(system: string, user: string, signal: AbortSignal): Promise<string>;
}

// 절대 예외를 던지지 않는다. 시간 초과·네트워크 오류·형식 오류 모두 칸별 폴백으로 처리한다.
export async function generateCommentary(
  provider: CommentaryProvider | null,
  input: CommentaryInput,
  timeoutMs = 3000,
): Promise<Commentary> {
  const fb = fallbackCommentary(input);
  const allFallback: Commentary = { ...fb, source: { chefLine: 'fallback', mood: 'fallback', comboNickname: 'fallback' } };
  if (!provider) return allFallback;
  // 공급자가 중단 신호를 무시해도 기다림이 끝나도록 시간 초과를 직접 경주시킨다.
  // (AbortSignal.timeout의 타이머는 프로세스를 붙잡지 않아, 기다리는 중에 프로그램이 그냥 끝나 버릴 수 있다.)
  let raw: string;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`${timeoutMs}ms 시간 초과`));
    }, timeoutMs);
  });
  try {
    raw = await Promise.race([provider.complete(SYSTEM_PROMPT, buildUserPrompt(input), controller.signal), timeout]);
  } catch (e) {
    return { ...allFallback, error: `${provider.name}: ${(e as Error).message}` };
  } finally {
    clearTimeout(timer);
  }
  const { fields, error } = parseCommentary(raw);
  return {
    chefLine: fields.chef_line ?? fb.chefLine,
    mood: fields.mood ?? fb.mood,
    comboNickname: fields.combo_nickname ?? fb.comboNickname,
    source: {
      chefLine: fields.chef_line ? 'ai' : 'fallback',
      mood: fields.mood ? 'ai' : 'fallback',
      comboNickname: fields.combo_nickname ? 'ai' : 'fallback',
    },
    error,
  };
}
