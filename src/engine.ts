// 한 판(7일·21끼)의 진행을 관리한다: 아침 장보기(번 돈으로 가게에서 양념·도구를 사고, 특색 있는 장바구니 3개 중
// 하나를 공짜로 냉장고에) → 끼니마다 냉장고에서 정해진 개수까지 골라 꺼내 요리 1개(골든타임 재료를 쓰면 돈)
// → 끼니 끝 유통기한 차감 → 저녁 뒤 일일 결산(컨디션·돈) → 다음 날 날씨로 갱신 → 7일 뒤 승패 판정.
// 컨디션이 0이 되면 그 자리에서 끝난다.
// 화면(CLI)과 AI는 이 함수들만 불러 상태를 바꾸고, 점수와 규칙 판단은 cook.ts에 맡긴다.

import type { DailySettlement, DayWeather, DishResult, DishSelection, FreshnessState, GameState, MarketOffer, MultiplierCategory, OwnedCookware, OwnedSeasoning, PantryItem } from './types.ts';
import type { GameData } from './rules.ts';
import { Rng } from './rng.ts';
import { capMultiplier, freshnessMultipliers, multiplierFactors, nutritionScore, scoreDish, validateDish, type DishInput } from './cook.ts';
import { applyTurnDecay, dDayLabel, freshnessState, FRESHNESS_LABEL } from './freshness.ts';
import { judgeRun, settleDay } from './settlement.ts';

export type Phase = 'market' | 'cooking' | 'finished';

export function phaseOf(state: GameState): Phase {
  if (state.finished) return 'finished';
  return state.marketOffers ? 'market' : 'cooking';
}

export function currentWeather(state: GameState): DayWeather {
  return state.forecast[Math.min(state.dayIndex, state.forecast.length - 1)];
}

function withRng<T>(state: GameState, fn: (rng: Rng) => T): T {
  const rng = new Rng(state.rngState);
  const out = fn(rng);
  state.rngState = rng.state;
  return out;
}

function newItem(state: GameState, cardId: string, data: GameData): PantryItem {
  const card = data.ingredient.get(cardId);
  if (!card) throw new Error(`없는 재료 카드: ${cardId}`);
  return { uid: `i${state.nextUid++}`, cardId, dDay: card.shelfLifeDays };
}

function newSeasoning(id: string, data: GameData): OwnedSeasoning {
  const card = data.seasoning.get(id);
  if (!card) throw new Error(`없는 양념 카드: ${id}`);
  return { id, usesLeft: card.capacity };
}

function newCookware(id: string, data: GameData): OwnedCookware {
  const card = data.cookware.get(id);
  if (!card) throw new Error(`없는 가열기구 카드: ${id}`);
  return { id, durabilityLeft: card.durability };
}

// 장보기로 양념을 얻으면: 이미 있으면 용량을 채우고, 없으면 새로 가진다.
function gainSeasoning(state: GameState, id: string, data: GameData): void {
  const owned = state.seasonings.find((o) => o.id === id);
  if (owned) owned.usesLeft += data.seasoning.get(id)!.capacity;
  else state.seasonings.push(newSeasoning(id, data));
}

// 장보기로 도구를 얻으면: 이미 있으면 새것으로 바꿔 내구도를 다시 채운다.
function gainCookware(state: GameState, id: string, data: GameData): void {
  const owned = state.cookware.find((o) => o.id === id);
  if (owned) owned.durabilityLeft = data.cookware.get(id)!.durability;
  else state.cookware.push(newCookware(id, data));
}

export function createGame(data: GameData, seed: number, forecast: DayWeather[]): GameState {
  if (forecast.length === 0) throw new Error('날씨가 하루치 이상 있어야 한다');
  const s = data.rules.session;
  const state: GameState = {
    seed,
    rngState: seed >>> 0,
    forecast,
    dayIndex: 0,
    mealIndex: 0,
    pantry: [],
    seasonings: s.starterSeasonings.map((id) => newSeasoning(id, data)),
    cookware: s.starterCookware.map((id) => newCookware(id, data)),
    dishesThisTurn: [],
    history: [],
    score: 0,
    wasteLog: [],
    marketOffers: null,
    money: data.rules.economy.startingMoney,
    earnings: [],
    nextUid: 1,
    finished: false,
    condition: data.rules.condition.start,
    settlements: [],
    freshnessLog: [],
    outcome: null,
  };
  state.pantry = s.starterIngredients.map((id) => newItem(state, id, data));
  startDay(state, data);
  return state;
}

// 하루 시작: 서로 다른 테마에서 장바구니를 뽑는다. 바구니 안 재료는 테마 목록에서 겹치지 않게 고르고,
// 테마에 맞는 양념·도구가 하나 붙을 수 있다(양념·도구 구분은 카드 목록에서 찾는다).
function startDay(state: GameState, data: GameData): void {
  const m = data.rules.market;
  state.marketOffers = withRng(state, (rng) =>
    rng
      .shuffle(m.themes)
      .slice(0, m.offersPerDay)
      .map((t) => {
        const offer: MarketOffer = {
          themeId: t.id,
          themeName: t.name,
          themeAbout: t.about,
          ingredients: rng.shuffle(t.pool).slice(0, m.ingredientsPerBundle),
        };
        if (t.extras.length && rng.next() < m.extraCardChance) {
          const extra = rng.pick(t.extras);
          if (data.cookware.has(extra)) offer.cookwareId = extra;
          else offer.seasoningId = extra;
        }
        return offer;
      }),
  );
}

// 돈을 번다. 이유와 함께 기록해 화면이 '왜 들어왔는지'를 보여 준다.
function earn(state: GameState, reason: string, amount: number): void {
  if (amount <= 0) return;
  state.money += amount;
  state.earnings.push({ day: state.dayIndex, reason, amount });
}

// 장바구니 하나를 공짜로 골라 냉장고에 넣는다(건너뛰기 없음). 그다음 첫 끼를 시작한다.
export function chooseOffer(state: GameState, index: number, data: GameData): void {
  if (phaseOf(state) !== 'market') throw new Error('지금은 장보기 차례가 아니다');
  const offer = state.marketOffers![index];
  if (!offer) throw new Error(`없는 장바구니 번호: ${index}`);
  for (const id of offer.ingredients) state.pantry.push(newItem(state, id, data));
  if (offer.seasoningId) gainSeasoning(state, offer.seasoningId, data);
  if (offer.cookwareId) gainCookware(state, offer.cookwareId, data);
  state.marketOffers = null;
  startTurn(state);
}

// 가게: 아침 장보기 때 번 돈으로 양념(횟수 보충)·가열기구(새것·새 도구)를 산다. 여러 번 살 수 있다.
export function buyFromShop(state: GameState, kind: 'seasoning' | 'cookware', id: string, data: GameData): void {
  if (phaseOf(state) !== 'market') throw new Error('가게는 아침 장보기 때만 열린다');
  const card = kind === 'seasoning' ? data.seasoning.get(id) : data.cookware.get(id);
  if (!card) throw new Error(`가게에 없는 물건: ${id}`);
  if (card.price > state.money) throw new Error(`돈이 모자란다 (${card.price.toLocaleString()}원 > 가진 돈 ${state.money.toLocaleString()}원)`);
  state.money -= card.price;
  if (kind === 'seasoning') gainSeasoning(state, id, data);
  else gainCookware(state, id, data);
}

function startTurn(state: GameState): void {
  state.dishesThisTurn = [];
}

// 선택을 실제 카드로 바꾼다. 패에 없거나 가지지 않은 카드는 오류.
export function resolveSelection(state: GameState, sel: DishSelection, data: GameData): DishInput | { errors: string[] } {
  const errors: string[] = [];
  if (new Set(sel.ingredientUids).size !== sel.ingredientUids.length) errors.push('같은 재료 카드를 두 번 고를 수 없다');
  const limit = data.rules.session.takeOutLimit;
  if (sel.ingredientUids.length > limit) errors.push(`한 끼에 냉장고에서 ${limit}개까지 꺼낼 수 있다`);
  const ingredients = [];
  for (const uid of sel.ingredientUids) {
    const item = state.pantry.find((p) => p.uid === uid);
    if (!item) errors.push(`냉장고에 없는 재료: ${uid}`);
    else ingredients.push({ card: data.ingredient.get(item.cardId)!, dDay: item.dDay });
  }
  if (new Set(sel.seasoningIds).size !== sel.seasoningIds.length) errors.push('같은 양념을 두 번 고를 수 없다');
  const seasonings = [];
  for (const id of sel.seasoningIds) {
    const owned = state.seasonings.find((o) => o.id === id);
    if (!owned) errors.push(`가지지 않은 양념: ${id}`);
    else if (owned.usesLeft < data.rules.limits.seasoningUsePerDish) errors.push(`${data.seasoning.get(id)!.name}이(가) 다 떨어졌다`);
    else seasonings.push(data.seasoning.get(id)!);
  }
  const ownedCw = state.cookware.find((o) => o.id === sel.cookwareId);
  const cookware = ownedCw && ownedCw.durabilityLeft > 0 ? data.cookware.get(sel.cookwareId) : undefined;
  if (!cookware) errors.push(`쓸 수 있는 가열기구가 아니다: ${sel.cookwareId}`);
  if (errors.length) return { errors };
  return { ingredients, seasonings, cookware: cookware! };
}

export type CookOutcome = { ok: true; dish: DishResult; usedUp: string[] } | { ok: false; errors: string[] };

// 요리 하나를 완성한다. 성립하면 쓴 재료를 덱·패에서 빼고 점수를 확정한다.
export function cook(state: GameState, sel: DishSelection, data: GameData): CookOutcome {
  if (phaseOf(state) !== 'cooking') return { ok: false, errors: ['지금은 요리 차례가 아니다'] };
  if (state.dishesThisTurn.length >= data.rules.session.maxDishesPerTurn) {
    return { ok: false, errors: [`한 끼에 요리는 ${data.rules.session.maxDishesPerTurn}개까지다`] };
  }
  const input = resolveSelection(state, sel, data);
  if ('errors' in input) return { ok: false, errors: input.errors };
  const v = validateDish(input, data);
  if (!v.ok) return { ok: false, errors: v.errors };
  const dish = scoreDish(input, { weather: currentWeather(state), history: state.history }, data);
  const used = new Set(sel.ingredientUids);
  state.pantry = state.pantry.filter((p) => !used.has(p.uid));
  state.dishesThisTurn.push(dish);
  const golden = dish.multipliers.filter((m) => m.id.startsWith('fresh:') && m.id.endsWith(':golden')).length;
  earn(state, `골든타임 재료 ${golden}개 사용`, golden * data.rules.economy.goldenIngredientReward);
  // 양념 용량·도구 내구도를 깎고, 다 쓴 것은 치운다.
  const lim = data.rules.limits;
  const usedUp: string[] = [];
  for (const id of sel.seasoningIds) {
    const o = state.seasonings.find((x) => x.id === id)!;
    o.usesLeft -= lim.seasoningUsePerDish;
    if (o.usesLeft <= 0) usedUp.push(`${data.seasoning.get(id)!.name} 다 씀`);
  }
  const cw = state.cookware.find((x) => x.id === sel.cookwareId)!;
  cw.durabilityLeft -= lim.cookwareUsePerDish;
  if (cw.durabilityLeft <= 0) usedUp.push(`${data.cookware.get(cw.id)!.name} 망가짐`);
  state.seasonings = state.seasonings.filter((o) => o.usesLeft > 0);
  state.cookware = state.cookware.filter((o) => o.durabilityLeft > 0);
  return { ok: true, dish, usedUp };
}

export interface TurnSummary {
  day: number;
  meal: number;
  dishes: DishResult[];
  skipped: boolean;
  turnScore: number;
  spoiled: string[];
  wastePenalty: number;
  conditionChange: number;
  settlement: DailySettlement | null;
  finished: boolean;
}

function changeCondition(state: GameState, delta: number, data: GameData): void {
  state.condition = Math.max(0, Math.min(data.rules.condition.max, state.condition + delta));
}

function gameOver(state: GameState, reason: string): void {
  state.finished = true;
  state.marketOffers = null;
  state.outcome = { result: 'gameover', reasons: [reason], finalScore: state.score, finalCondition: state.condition };
}

// 끼니를 끝낸다. 요리를 못 했으면 점수·컨디션 벌점. 끼니마다 그날 날씨로 유통기한을 깎고 상한 재료는 버린다(벌점).
// 저녁이면 일일 결산 뒤 다음 날로 넘어가고, 7일이 끝나면 승패를 판정한다. 컨디션 0이면 그 자리에서 게임 오버.
export function endTurn(state: GameState, data: GameData): TurnSummary {
  if (phaseOf(state) !== 'cooking') throw new Error('지금은 요리 차례가 아니다');
  const s = data.rules.session;
  const cond = data.rules.condition;
  const conditionBefore = state.condition;
  const weather = currentWeather(state);
  const skipped = state.dishesThisTurn.length === 0;
  const turnScore = skipped ? s.skipPenalty : state.dishesThisTurn.reduce((t, d) => t + d.score, 0);
  const summary: TurnSummary = {
    day: state.dayIndex,
    meal: state.mealIndex,
    dishes: state.dishesThisTurn,
    skipped,
    turnScore,
    spoiled: [],
    wastePenalty: 0,
    conditionChange: 0,
    settlement: null,
    finished: false,
  };
  state.history.push({ day: state.dayIndex, meal: state.mealIndex, dishes: state.dishesThisTurn, skipped, turnScore });
  state.score += turnScore;
  if (skipped) changeCondition(state, cond.skipMealDamage, data);

  const { kept, spoiled, log } = applyTurnDecay(state.pantry, weather, s.mealsPerDay, (id) => data.ingredient.get(id)!, data.rules.weatherDecay);
  for (const l of log) {
    state.freshnessLog.push({
      day: state.dayIndex,
      meal: state.mealIndex,
      uid: l.item.uid,
      cardId: l.item.cardId,
      before: l.before,
      decay: l.decay,
      after: l.item.dDay,
      state: freshnessState(l.item.dDay, data.rules.freshness),
    });
  }
  state.pantry = kept;
  if (spoiled.length) {
    const penalty = spoiled.length * data.rules.freshness.wastePenaltyPerCard;
    state.wasteLog.push({ day: state.dayIndex, cardIds: spoiled.map((p) => p.cardId), penalty });
    state.score += penalty;
    changeCondition(state, spoiled.length * cond.wasteDamagePerCard, data);
    Object.assign(summary, { spoiled: spoiled.map((p) => p.cardId), wastePenalty: penalty });
  }
  state.dishesThisTurn = [];

  const finish = () => {
    summary.conditionChange = state.condition - conditionBefore;
    summary.finished = state.finished;
    return summary;
  };
  if (state.condition <= 0) {
    gameOver(state, skipped ? '끼니를 걸러 컨디션이 바닥났다' : '상한 재료를 버리다 컨디션이 바닥났다');
    return finish();
  }

  state.mealIndex++;
  if (state.mealIndex < s.mealsPerDay) {
    startTurn(state);
    return finish();
  }

  const settled = settleDay(state, state.dayIndex, data);
  changeCondition(state, settled.conditionChange, data);
  state.score += settled.bonusScore;
  const eco = data.rules.economy;
  earn(state, `결산: ${settled.grade}`, eco.gradeRewards[settled.grade] ?? 0);
  const cookedAll = state.history.filter((h) => h.day === state.dayIndex && !h.skipped).length === data.rules.session.mealsPerDay;
  if (cookedAll && !state.wasteLog.some((w) => w.day === state.dayIndex)) earn(state, '세 끼 다 먹고 버린 재료 없는 하루', eco.noWasteDayReward);
  const nextWeather = state.forecast[state.dayIndex + 1] ?? null;
  const settlement: DailySettlement = { ...settled, conditionAfter: state.condition, nextWeather };
  state.settlements.push(settlement);
  summary.settlement = settlement;
  if (state.condition <= 0) {
    gameOver(state, `일일 결산(${settlement.grade})으로 컨디션이 바닥났다`);
    return finish();
  }
  state.mealIndex = 0;
  state.dayIndex++;
  if (state.dayIndex >= state.forecast.length) {
    state.finished = true;
    state.outcome = judgeRun(state, data);
  } else {
    startDay(state, data);
  }
  return finish();
}

export interface DishPreview {
  valid: boolean;
  errors: string[];
  dishName: string | null;
  base: number;
  factors: Record<MultiplierCategory, number>;
  totalMultiplier: number;
  expectedScore: number;
  multipliers: DishResult['multipliers'];
}

// 제출 전 실시간 미리보기: '기본 영양 점수 × 날씨 × 신선도 × 맛 시너지(× 식단 흐름)'의 예상 수치.
// 상태를 바꾸지 않는다. 조합이 아직 성립하지 않아도 재료만으로 낼 수 있는 숫자(영양·신선도)는 채워서 돌려준다.
export function previewDish(state: GameState, sel: DishSelection, data: GameData): DishPreview {
  const ctx = { weather: currentWeather(state), history: state.history };
  // 도구를 아직 안 골랐으면 재료가 가장 많이 들어가는 도구를 임시로 넣어 숫자만 계산한다.
  const roomiest = [...state.cookware].sort((a, b) => data.cookware.get(b.id)!.capacity - data.cookware.get(a.id)!.capacity)[0];
  const input = resolveSelection(state, { ...sel, cookwareId: sel.cookwareId || (roomiest?.id ?? '') }, data);
  if ('errors' in input) {
    return { valid: false, errors: input.errors, dishName: null, base: 0, factors: multiplierFactors([]), totalMultiplier: 1, expectedScore: 0, multipliers: [] };
  }
  const v = validateDish(input, data);
  // 도구를 아직 안 골랐으면 임시로 넣은 도구 때문에 생긴 조리법 오류는 숨긴다.
  const methodReasons = new Set(data.rules.validity.methodRequirements.map((r) => r.reason));
  const errors = sel.cookwareId
    ? v.errors
    : ['가열기구를 고르세요', ...v.errors.filter((e) => !methodReasons.has(e) && !e.includes('비가열') && !e.includes('까지 넣을 수 있다'))];
  if (errors.length === 0) {
    const dish = scoreDish(input, ctx, data);
    return {
      valid: true,
      errors: [],
      dishName: dish.dishName,
      base: dish.nutrition.base,
      factors: multiplierFactors(dish.multipliers),
      totalMultiplier: dish.totalMultiplier,
      expectedScore: dish.score,
      multipliers: dish.multipliers,
    };
  }
  const base = nutritionScore(input.ingredients.map((i) => i.card), state.history, data).base;
  const multipliers = freshnessMultipliers(input.ingredients, data);
  const total = capMultiplier(multipliers.reduce((p, m) => p * m.value, 1), data);
  return { valid: false, errors, dishName: null, base, factors: multiplierFactors(multipliers), totalMultiplier: total, expectedScore: Math.round(base * total), multipliers };
}

export interface FridgeItemView {
  index: number;
  uid: string;
  cardId: string;
  name: string;
  dDay: number;
  dDayLabel: string;
  state: FreshnessState;
  stateLabel: string;
  golden: boolean;
  warning: boolean;
  needsHeat: boolean;
}

export interface StatusView {
  progress: string;
  day: number;
  totalDays: number;
  meal: string;
  phase: Phase;
  weather: DayWeather;
  score: number;
  targetScore: number;
  condition: number;
  maxCondition: number;
  fridge: FridgeItemView[];
  takeOutLimit: number;
  goldenCount: number;
  warningCount: number;
}

// 화면이 한눈에 보여 줄 상태값: 진행도 'Day X / 7 - 아침', 컨디션, 점수, 냉장고 재료의 D-Day와 골든타임·경고 표시(기한 짧은 순).
export function statusView(state: GameState, data: GameData): StatusView {
  const totalDays = state.forecast.length;
  const day = Math.min(state.dayIndex + 1, totalDays);
  const meal = data.rules.session.mealNames[state.mealIndex] ?? '';
  const fridge = [...state.pantry].sort((a, b) => a.dDay - b.dDay).map((item, index) => {
    const uid = item.uid;
    const card = data.ingredient.get(item.cardId)!;
    const st = freshnessState(item.dDay, data.rules.freshness);
    return {
      index,
      uid,
      cardId: card.id,
      name: card.name,
      dDay: item.dDay,
      dDayLabel: dDayLabel(item.dDay),
      state: st,
      stateLabel: FRESHNESS_LABEL[st],
      golden: st === 'golden',
      warning: st === 'imminent' || st === 'spoiled',
      needsHeat: card.needsHeat,
    };
  });
  return {
    progress: `Day ${day} / ${totalDays} - ${meal}`,
    day,
    totalDays,
    meal,
    phase: phaseOf(state),
    weather: currentWeather(state),
    score: state.score,
    targetScore: data.rules.clear.targetScore,
    condition: state.condition,
    maxCondition: data.rules.condition.max,
    fridge,
    takeOutLimit: data.rules.session.takeOutLimit,
    goldenCount: fridge.filter((h) => h.golden).length,
    warningCount: fridge.filter((h) => h.warning).length,
  };
}
