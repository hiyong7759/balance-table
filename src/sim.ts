// 사람 없이 한 판을 끝까지 돌리는 자동 플레이. 밸런스 측정(scripts/balance.ts)과 테스트가 쓴다.
// 전략: normal(추천 가게 구매), noshop(가게 안 씀), unlimited(돈이 무한인 것처럼 가게에서 원하는 것을 다 삼),
// careless(normal과 같되 요리할 때 유통기한을 신경 쓰지 않고 싱싱한 재료부터 씀).

import type { GameData } from './rules.ts';
import type { GameState } from './types.ts';
import { buyFromShop, chooseOffer, cook, createGame, endTurn, phaseOf } from './engine.ts';
import { bestDish, suggestOffer, suggestShopping } from './solver.ts';
import { presetForecast } from './weather.ts';

export type ShopStrategy = 'normal' | 'noshop' | 'unlimited' | 'careless';

export interface SimResult {
  score: number;
  result: string;
  skippedMeals: number;
  waste: number;
  earned: number;
  spent: number;
  unspentAtLastMarket: number;
  earnedBeforeLastMarket: number;
  state: GameState;
}

export function simulate(data: GameData, preset: string, seed: number, shop: ShopStrategy): SimResult {
  const state = createGame(data, seed, presetForecast(preset, { days: data.rules.session.days, startDate: '2026-12-17' }));
  let spent = 0;
  let unspentAtLastMarket = 0;
  let earnedBeforeLastMarket = 0;
  while (phaseOf(state) !== 'finished') {
    if (phaseOf(state) === 'market') {
      if (shop !== 'noshop') {
        const real = state.money;
        if (shop === 'unlimited') state.money = 1e9;
        for (const b of suggestShopping(state, data)) {
          const before = state.money;
          buyFromShop(state, b.kind, b.id, data);
          spent += before - state.money;
        }
        if (shop === 'unlimited') state.money = real;
      }
      if (state.dayIndex === data.rules.session.days - 1) {
        unspentAtLastMarket = state.money;
        earnedBeforeLastMarket = state.earnings.reduce((n, e) => n + e.amount, 0);
      }
      chooseOffer(state, suggestOffer(state, data), data);
      continue;
    }
    const best = bestDish(state, data, shop === 'careless');
    if (best) cook(state, best.selection, data);
    endTurn(state, data);
  }
  return {
    score: state.score,
    result: state.outcome?.result ?? '',
    skippedMeals: state.history.filter((h) => h.skipped).length,
    waste: state.wasteLog.reduce((n, w) => n + w.cardIds.length, 0),
    earned: state.earnings.reduce((n, e) => n + e.amount, 0),
    spent,
    unspentAtLastMarket,
    earnedBeforeLastMarket,
    state,
  };
}
