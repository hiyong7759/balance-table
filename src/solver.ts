// 지금 패로 만들 수 있는 요리를 모두 따져 보는 곳. '이 패로는 요리가 하나도 안 된다'를 판정하고,
// 힌트와 자동 플레이(밸런스 시험용)에 가장 점수가 높은 조합을 알려 준다.

import type { DishResult, DishSelection, GameState } from './types.ts';
import type { GameData } from './rules.ts';
import { resolveSelection, currentWeather } from './engine.ts';
import { scoreDish, validateDish } from './cook.ts';

function subsets<T>(items: T[], min: number, max: number): T[][] {
  const out: T[][] = [];
  const rec = (start: number, acc: T[]) => {
    if (acc.length >= min) out.push([...acc]);
    if (acc.length === max) return;
    for (let i = start; i < items.length; i++) {
      acc.push(items[i]);
      rec(i + 1, acc);
      acc.pop();
    }
  };
  rec(0, []);
  return out;
}

export interface Candidate {
  selection: DishSelection;
  dish: DishResult;
}

export function enumerateDishes(state: GameState, data: GameData): Candidate[] {
  const { limits } = data.rules;
  const out: Candidate[] = [];
  const ctx = { weather: currentWeather(state), history: state.history };
  const seasoningSets = subsets(state.seasonings, 0, limits.maxSeasonings);
  for (const ing of subsets(state.hand, limits.minIngredients, limits.maxIngredients)) {
    for (const ses of seasoningSets) {
      for (const cw of state.cookware) {
        const selection = { ingredientUids: ing, seasoningIds: ses, cookwareId: cw };
        const input = resolveSelection(state, selection, data);
        if ('errors' in input || !validateDish(input, data).ok) continue;
        out.push({ selection, dish: scoreDish(input, ctx, data) });
      }
    }
  }
  return out.sort((a, b) => b.dish.score - a.dish.score);
}

export function bestDish(state: GameState, data: GameData): Candidate | null {
  return enumerateDishes(state, data)[0] ?? null;
}
