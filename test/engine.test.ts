// 룰 엔진이 약속을 지키는지 확인한다: 요리 성립 규칙, 날씨-유통기한 연동, 곱연산 점수, 미리보기,
// 7일·21끼 진행과 일일 결산·컨디션·승패, 같은 시드면 같은 결과.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGameData } from '../src/rules.ts';
import { validateDish, scoreDish, type DishInput } from '../src/cook.ts';
import { dailyDecay, dDayLabel, freshnessState } from '../src/freshness.ts';
import { buyFromShop, chooseOffer, cook, createGame, endTurn, phaseOf, previewDish, statusView } from '../src/engine.ts';
import { bestDish, suggestOffer } from '../src/solver.ts';
import { judgeRun } from '../src/settlement.ts';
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
      const pick = suggestOffer(state, data);
      chooseOffer(state, pick, data);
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
  assert.equal(validateDish(dish(['rice', 'egg', 'onion', 'carrot', 'cabbage', 'tofu'], ['salt', 'soy', 'garlic', 'pepper'], 'pot'), data).ok, true, '패 안의 재료·양념은 몇 개든');
  assert.equal(validateDish(dish(['chicken', 'potato', 'carrot', 'onion'], ['salt'], 'oven'), data).ok, false, '에어프라이어 용량 3개 초과');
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
  const ref = { ...mild, tempMaxC: w.referenceTempC, tempMinC: w.referenceTempC };
  assert.equal(dailyDecay(chicken, ref, w), 1, '기준 온도·보통 습도·맑음이면 하루 1일');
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
  const p = previewDish(state, { ingredientUids: [state.pantry[0].uid], seasoningIds: [], cookwareId: '' }, data);
  assert.equal(p.valid, false);
  assert.ok(p.errors.includes('가열기구를 고르세요'));
  assert.ok(p.base > 0);
});

test('상태 표시: Day X / 7 - 아침, 냉장고 전체를 기한 짧은 순으로, 골든타임·경고 표시', () => {
  const state = createGame(data, 5, presetForecast('mild', { days: 7, startDate: '2026-12-17' }));
  chooseOffer(state, 0, data);
  state.pantry[3].dDay = 1.2;
  state.pantry[5].dDay = 0.3;
  const v = statusView(state, data);
  assert.equal(v.progress, 'Day 1 / 7 - 아침');
  assert.equal(v.fridge.length, state.pantry.length, '냉장고 전체가 보인다');
  assert.equal(v.fridge[0].warning, true, '기한 짧은 순');
  assert.equal(v.fridge[0].dDayLabel, 'D-0');
  assert.equal(v.fridge[1].golden, true);
  assert.equal(v.fridge[1].dDayLabel, 'D-1');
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
  const item = state.pantry[0];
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

test('클리어는 목표 점수만 본다(끼니를 걸러도 컨디션이 낮아도 점수만 넘으면 클리어)', () => {
  const state = createGame(data, 42, presetForecast('mild', { days: 1, startDate: '2026-12-17' }));
  chooseOffer(state, 0, data);
  endTurn(state, data); // 한 끼 거름
  playAuto(state);
  assert.equal(state.outcome?.result, state.score >= data.rules.clear.targetScore ? 'clear' : 'fail');
  state.score = data.rules.clear.targetScore;
  state.condition = 1;
  assert.equal(judgeRun(state, data).result, 'clear');
  state.score -= 1;
  assert.equal(judgeRun(state, data).result, 'fail');
});

test('양념은 쓸 때마다 용량이 줄고 0이 되면 없어진다, 도구는 내구도가 0이면 망가진다', () => {
  const state = createGame(data, 8, presetForecast('mild', { days: 7, startDate: '2026-12-17' }));
  chooseOffer(state, 0, data);
  const salt = state.seasonings.find((o) => o.id === 'salt')!;
  salt.usesLeft = 1;
  const pot = state.cookware.find((o) => o.id === 'pot')!;
  pot.durabilityLeft = 1;
  const uid = state.pantry.find((p) => data.ingredient.get(p.cardId)!.category !== 'fruit')!.uid;
  const out = cook(state, { ingredientUids: [uid], seasoningIds: ['salt'], cookwareId: 'pot' }, data);
  assert.ok(out.ok, JSON.stringify(out));
  assert.deepEqual(out.usedUp, ['소금 다 씀', '냄비 망가짐']);
  assert.equal(state.seasonings.some((o) => o.id === 'salt'), false);
  assert.equal(state.cookware.some((o) => o.id === 'pot'), false);
});

test('장바구니: 하루 3개가 서로 다른 테마이고, 바구니 안 재료는 겹치지 않으며 테마 목록 안에서 나온다', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const state = createGame(data, seed, presetForecast('mild', { days: 7, startDate: '2026-12-17' }));
    const offers = state.marketOffers!;
    assert.equal(offers.length, data.rules.market.offersPerDay);
    assert.equal(new Set(offers.map((o) => o.themeId)).size, offers.length);
    for (const o of offers) {
      const theme = data.rules.market.themes.find((t) => t.id === o.themeId)!;
      assert.equal(new Set(o.ingredients).size, o.ingredients.length, '중복 없음');
      assert.ok(o.ingredients.every((id) => theme.pool.includes(id)));
      assert.equal(o.ingredients.length, Math.min(theme.pool.length, data.rules.market.ingredientsPerBundle));
      const extra = o.seasoningId ?? o.cookwareId;
      if (extra) assert.ok(theme.extras.includes(extra));
    }
  }
});

test('돈: 바구니는 공짜, 골든타임 재료·결산 등급·세 끼 다 먹고 버린 것 없는 하루로 번다', () => {
  const e = data.rules.economy;
  const state = createGame(data, 3, presetForecast('mild', { days: 7, startDate: '2026-12-17' }));
  assert.equal(state.money, e.startingMoney);
  chooseOffer(state, 0, data);
  assert.equal(state.money, e.startingMoney, '바구니는 공짜');
  const tofu = state.pantry.find((p) => p.cardId === 'tofu')!;
  tofu.dDay = 1.5;
  assert.ok(cook(state, { ingredientUids: [tofu.uid], seasoningIds: ['salt'], cookwareId: 'board' }, data).ok);
  assert.equal(state.money, e.startingMoney + e.goldenIngredientReward);
  for (let k = 0; k < 2; k++) {
    endTurn(state, data);
    const best = bestDish(state, data)!;
    assert.ok(cook(state, best.selection, data).ok);
  }
  const before = state.money;
  const s = endTurn(state, data);
  const grade = e.gradeRewards[s.settlement!.grade] ?? 0;
  const noWaste = state.wasteLog.some((w) => w.day === 0) ? 0 : e.noWasteDayReward;
  const golden = state.earnings.filter((x) => x.day === 0 && x.reason.startsWith('골든')).reduce((n, x) => n + x.amount, 0) - e.goldenIngredientReward;
  assert.equal(state.money - before, grade + noWaste, `결산 ${grade} + 무폐기 ${noWaste}`);
  assert.ok(golden >= 0);
});

test('세 끼를 다 먹지 않은 날은 버린 재료가 없어도 무폐기 보상이 없다', () => {
  const state = createGame(data, 3, presetForecast('coldwave', { days: 7, startDate: '2026-12-17' }));
  chooseOffer(state, 0, data);
  endTurn(state, data);
  endTurn(state, data);
  endTurn(state, data);
  assert.equal(state.earnings.some((x) => x.reason.includes('버린 재료 없는')), false);
});

test('가게: 돈이 있으면 양념·도구를 사고, 모자라면 못 산다, 장보기 때만 열린다', () => {
  const state = createGame(data, 3, presetForecast('mild', { days: 7, startDate: '2026-12-17' }));
  assert.throws(() => buyFromShop(state, 'cookware', 'oven', data), /돈이 모자란다/);
  state.money = 100000;
  buyFromShop(state, 'cookware', 'oven', data);
  assert.equal(state.money, 100000 - data.cookware.get('oven')!.price);
  assert.ok(state.cookware.some((o) => o.id === 'oven'));
  const soy = state.seasonings.find((o) => o.id === 'soy')!.usesLeft;
  buyFromShop(state, 'seasoning', 'soy', data);
  assert.equal(state.seasonings.find((o) => o.id === 'soy')!.usesLeft, soy + data.seasoning.get('soy')!.capacity);
  chooseOffer(state, 0, data);
  assert.throws(() => buyFromShop(state, 'seasoning', 'salt', data), /장보기 때만/);
});

test('장바구니 하나만 냉장고로 들어간다', () => {
  const state = createGame(data, 3, presetForecast('mild', { days: 7, startDate: '2026-12-17' }));
  const before = state.pantry.length;
  const offer = state.marketOffers![1];
  chooseOffer(state, 1, data);
  assert.equal(state.pantry.length, before + offer.ingredients.length);
  assert.equal(state.marketOffers, null);
});

test('한 끼에 냉장고에서 꺼낼 수 있는 개수를 넘으면 요리 안 됨', () => {
  const state = createGame(data, 3, presetForecast('mild', { days: 7, startDate: '2026-12-17' }));
  chooseOffer(state, 0, data);
  const limit = data.rules.session.takeOutLimit;
  const uids = state.pantry.slice(0, limit + 1).map((p) => p.uid);
  const out = cook(state, { ingredientUids: uids, seasoningIds: [], cookwareId: 'pot' }, data);
  assert.equal(out.ok, false);
  assert.ok(!out.ok && out.errors.some((e) => e.includes(`${limit}개까지 꺼낼 수 있다`)));
});

test('장보기: 가진 양념은 용량을 채우고, 가진 도구는 내구도를 새로 채운다', () => {
  const state = createGame(data, 8, presetForecast('mild', { days: 7, startDate: '2026-12-17' }));
  state.seasonings.find((o) => o.id === 'soy')!.usesLeft = 2;
  state.cookware.find((o) => o.id === 'pan')!.durabilityLeft = 1;
  const t = { themeId: 't', themeName: '시험', themeAbout: '' };
  state.marketOffers = [{ ...t, ingredients: [], seasoningId: 'soy' }, { ...t, ingredients: [], cookwareId: 'pan' }];
  chooseOffer(state, 0, data);
  assert.equal(state.seasonings.find((o) => o.id === 'soy')!.usesLeft, 2 + data.seasoning.get('soy')!.capacity);
  const s2 = createGame(data, 8, presetForecast('mild', { days: 7, startDate: '2026-12-17' }));
  s2.cookware.find((o) => o.id === 'pan')!.durabilityLeft = 1;
  s2.marketOffers = [{ ...t, ingredients: [], cookwareId: 'pan' }];
  chooseOffer(s2, 0, data);
  assert.equal(s2.cookware.find((o) => o.id === 'pan')!.durabilityLeft, data.cookware.get('pan')!.durability);
});

test('골든타임 보상은 재료마다 ×2로 곱해진다', () => {
  const fresh = scoreDish(dish(['tofu', 'cabbage'], ['salt'], 'board', 5), { weather: mild, history: [] }, data);
  const golden = scoreDish(dish(['tofu', 'cabbage'], ['salt'], 'board', 1.5), { weather: mild, history: [] }, data);
  assert.equal(golden.totalMultiplier, Math.round(fresh.totalMultiplier * 4 * 100) / 100);
});
