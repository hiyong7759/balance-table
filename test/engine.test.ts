// 룰 엔진이 약속을 지키는지 확인한다: 요리 성립 규칙, 날씨-유통기한 연동, 곱연산 점수, 미리보기,
// 7일·21끼 진행과 일일 결산·컨디션·승패, 같은 시드면 같은 결과.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGameData } from '../src/rules.ts';
import { validateDish, scoreDish, type DishInput } from '../src/cook.ts';
import { dailyDecay, dDayLabel, freshnessState } from '../src/freshness.ts';
import { chooseOffer, cook, createGame, endTurn, phaseOf, previewDish, statusView } from '../src/engine.ts';
import { bestDish } from '../src/solver.ts';
import { presetForecast } from '../src/weather.ts';
import type { DayWeather, GameState } from '../src/types.ts';

const data = loadGameData();
const mild: DayWeather = { date: '2026-12-17', tempMaxC: 20, tempMinC: 20, humidityPct: 50, precipitationMm: 0, source: 'fixture' };
const hot: DayWeather = { ...mild, tempMaxC: 35, tempMinC: 27, humidityPct: 85, precipitationMm: 5 };
const cold: DayWeather = { ...mild, tempMaxC: 2, tempMinC: -8 };

function dish(ingredients: string[], seasonings: string[], cookware: string, dDay = 10): DishInput {
  return {
    ingredients: ingredients.map((id) => ({ card: data.ingredient.get(id)!, dDay })),
    seasonings: seasonings.map((id) => data.seasoning.get(id)!),
    cookware: data.cookware.get(cookware)!,
  };
}

function playAuto(state: GameState): void {
  while (phaseOf(state) !== 'finished') {
    if (phaseOf(state) === 'market') {
      chooseOffer(state, 0, data);
      continue;
    }
    const best = bestDish(state, data);
    if (best) cook(state, best.selection, data);
    endTurn(state, data);
  }
}

test('요리 성립: 익혀야 하는 재료는 비가열 불가, 볶음은 기름 필요, 과일+된장 불가', () => {
  assert.equal(validateDish(dish(['pork'], ['salt'], 'board'), data).ok, false);
  assert.equal(validateDish(dish(['cabbage'], ['salt'], 'pan'), data).ok, false);
  assert.equal(validateDish(dish(['cabbage'], ['sesame_oil'], 'pan'), data).ok, true);
  assert.equal(validateDish(dish(['apple'], ['doenjang'], 'board'), data).ok, false);
  assert.equal(validateDish(dish(['rice', 'egg', 'onion', 'carrot'], [], 'pot'), data).ok, false, '재료 4개는 상한 초과');
  assert.equal(validateDish(dish(['tofu'], ['salt'], 'board', 0), data).ok, false, '폐기 재료는 못 씀');
});

test('레시피 인식과 곱연산: 최종 배수는 적용된 배수의 곱', () => {
  const r = scoreDish(dish(['kimchi', 'pork'], ['doenjang'], 'pot'), { weather: cold, history: [] }, data);
  assert.equal(r.dishName, '김치찌개');
  const ids = r.multipliers.map((m) => m.id);
  assert.ok(ids.includes('synergy:cold_day_boil'), '추운 날 국물');
  assert.ok(ids.includes('synergy:double_ferment'), '발효 겹침');
  const product = r.multipliers.reduce((p, m) => p * m.value, 1);
  assert.equal(r.totalMultiplier, Math.round(product * 100) / 100);
  assert.equal(r.score, Math.round(r.nutrition.base * r.totalMultiplier));
});

test('같은 입력이면 같은 점수(결정론)', () => {
  const a = scoreDish(dish(['rice', 'egg', 'onion'], ['sesame_oil', 'soy'], 'pan'), { weather: mild, history: [] }, data);
  const b = scoreDish(dish(['rice', 'egg', 'onion'], ['sesame_oil', 'soy'], 'pan'), { weather: mild, history: [] }, data);
  assert.deepEqual(a, b);
});

test('날씨-유통기한: 덥고 습할수록 빨리 줄고, 잘 상하는 재료가 더 영향받는다', () => {
  const chicken = data.ingredient.get('chicken')!;
  const onion = data.ingredient.get('onion')!;
  const w = data.rules.weatherDecay;
  assert.equal(dailyDecay(chicken, mild, w), 1);
  assert.ok(dailyDecay(chicken, hot, w) > dailyDecay(chicken, mild, w));
  assert.ok(dailyDecay(chicken, cold, w) < dailyDecay(chicken, mild, w));
  assert.ok(dailyDecay(chicken, hot, w) > dailyDecay(onion, hot, w));
});

test('신선도 상태와 D-Day 표시: D-1 골든타임, D-0 임박, 0 이하 폐기', () => {
  const f = data.rules.freshness;
  assert.equal(freshnessState(1.5, f), 'golden');
  assert.equal(dDayLabel(1.5), 'D-1');
  assert.equal(freshnessState(0.4, f), 'imminent');
  assert.equal(dDayLabel(0.4), 'D-0');
  assert.equal(freshnessState(0, f), 'spoiled');
  assert.equal(freshnessState(3, f), 'fresh');
});

test('미리보기는 상태를 바꾸지 않고, 실제 완성 점수와 같다', () => {
  const state = createGame(data, 11, presetForecast('mild', { days: 7, startDate: '2026-12-17' }));
  chooseOffer(state, 0, data);
  const best = bestDish(state, data)!;
  const before = JSON.stringify(state);
  const p = previewDish(state, best.selection, data);
  assert.equal(JSON.stringify(state), before);
  assert.equal(p.valid, true);
  const f = p.factors;
  assert.ok(Math.abs(f.synergy * f.weather * f.freshness * f.variety - p.totalMultiplier) < 0.02);
  const out = cook(state, best.selection, data);
  assert.ok(out.ok && out.dish.score === p.expectedScore);
});

test('미리보기: 도구를 안 골라도 재료만으로 영양 점수를 보여 준다', () => {
  const state = createGame(data, 11, presetForecast('mild', { days: 7, startDate: '2026-12-17' }));
  chooseOffer(state, 0, data);
  const p = previewDish(state, { ingredientUids: [state.hand[0]], seasoningIds: [], cookwareId: '' }, data);
  assert.equal(p.valid, false);
  assert.ok(p.errors.includes('가열기구를 고르세요'));
  assert.ok(p.base > 0);
});

test('상태 표시: Day X / 7 - 아침, 골든타임·경고 표시', () => {
  const state = createGame(data, 5, presetForecast('mild', { days: 7, startDate: '2026-12-17' }));
  chooseOffer(state, 0, data);
  state.pantry.find((p) => p.uid === state.hand[0])!.dDay = 1.2;
  state.pantry.find((p) => p.uid === state.hand[1])!.dDay = 0.3;
  const v = statusView(state, data);
  assert.equal(v.progress, 'Day 1 / 7 - 아침');
  assert.equal(v.hand[0].golden, true);
  assert.equal(v.hand[0].dDayLabel, 'D-1');
  assert.equal(v.hand[1].warning, true);
  assert.equal(v.hand[1].dDayLabel, 'D-0');
});

test('한 판: 7일 21끼를 돌고, 하루 7번 결산하고, 승패가 정해진다. 같은 시드면 같은 결과', () => {
  const run = () => {
    const s = createGame(data, 42, presetForecast('heatwave', { days: 7, startDate: '2026-12-17' }));
    playAuto(s);
    return s;
  };
  const a = run();
  const b = run();
  assert.equal(a.history.length, 21);
  assert.equal(a.settlements.length, 7);
  assert.ok(a.outcome && ['clear', 'fail'].includes(a.outcome.result));
  assert.equal(a.score, b.score);
  assert.deepEqual(a.outcome, b.outcome);
  assert.ok(a.freshnessLog.length > 0);
});

test('끼니마다 유통기한이 그날 감소량의 1/3씩 줄어든다', () => {
  const state = createGame(data, 3, presetForecast('heatwave', { days: 7, startDate: '2026-12-17' }));
  chooseOffer(state, 0, data);
  const item = state.pantry.find((p) => !state.hand.includes(p.uid))!;
  const before = item.dDay;
  endTurn(state, data);
  const after = state.pantry.find((p) => p.uid === item.uid)?.dDay ?? 0;
  const expected = dailyDecay(data.ingredient.get(item.cardId)!, state.forecast[0], data.rules.weatherDecay) / 3;
  assert.ok(Math.abs(before - after - expected) < 0.02);
});

test('컨디션이 0이 되면 즉시 게임 오버', () => {
  const state = createGame(data, 9, presetForecast('mild', { days: 7, startDate: '2026-12-17' }));
  chooseOffer(state, 0, data);
  state.condition = 10;
  const s = endTurn(state, data); // 요리 없이 끝 = 끼니 거름
  assert.equal(s.skipped, true);
  assert.equal(state.finished, true);
  assert.equal(state.outcome?.result, 'gameover');
});

test('끼니를 하나라도 거르면 점수가 높아도 클리어 아님', () => {
  const state = createGame(data, 42, presetForecast('mild', { days: 1, startDate: '2026-12-17' }));
  chooseOffer(state, 0, data);
  endTurn(state, data);
  playAuto(state);
  assert.equal(state.outcome?.result, 'fail');
  assert.ok(state.outcome!.reasons.some((r) => r.includes('요리를 못 한 끼니')));
});
