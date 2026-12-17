// 냉장고 재료로 만들 수 있는 요리를 따져 보는 곳. 힌트와 자동 플레이(밸런스 시험용)에 점수가 높은 조합을 알려 준다.
// 냉장고 전체 조합은 너무 많아(30칸에서 5개 고르기만 17만 가지) 후보 재료를 추려서 본다. 그래서 최고점이 아닐 수 있다.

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

// 양념은 한 요리에 HINT_MAX_SEASONINGS개까지만 따진다(규칙 제한이 아니라 계산량 때문).
export const HINT_MAX_SEASONINGS = 3;
// 후보로 볼 재료 종류 수. 종류마다 기한이 가장 짧은 1장만 본다(근거 없음, 끼니당 계산 시간 0.2초 안쪽이 되게 잡은 값).
export const HINT_CANDIDATES = 8;

// 후보 재료: 같은 재료는 기한 가장 짧은 1장, 분류마다 기한 짧은 것 2종씩 먼저, 남은 자리는 기한 짧은 순.
function candidateUids(state: GameState, data: GameData): string[] {
  const byCard = new Map<string, { uid: string; dDay: number }>();
  for (const p of state.pantry) {
    const cur = byCard.get(p.cardId);
    if (p.dDay > 0 && (!cur || p.dDay < cur.dDay)) byCard.set(p.cardId, { uid: p.uid, dDay: p.dDay });
  }
  const ranked = [...byCard.entries()].sort((a, b) => a[1].dDay - b[1].dDay);
  const picked: string[] = [];
  const perCat = new Map<string, number>();
  for (const [cardId, v] of ranked) {
    const cat = data.ingredient.get(cardId)!.category;
    if ((perCat.get(cat) ?? 0) < 2) {
      picked.push(v.uid);
      perCat.set(cat, (perCat.get(cat) ?? 0) + 1);
    }
  }
  for (const [, v] of ranked) if (picked.length < HINT_CANDIDATES && !picked.includes(v.uid)) picked.push(v.uid);
  return picked.slice(0, HINT_CANDIDATES);
}

export function enumerateDishes(state: GameState, data: GameData): Candidate[] {
  const out: Candidate[] = [];
  const ctx = { weather: currentWeather(state), history: state.history };
  const seasoningSets = subsets(state.seasonings.map((o) => o.id), 0, HINT_MAX_SEASONINGS);
  const maxCap = Math.min(data.rules.session.takeOutLimit, Math.max(0, ...state.cookware.map((o) => data.cookware.get(o.id)!.capacity)));
  for (const ing of subsets(candidateUids(state, data), data.rules.limits.minIngredients, maxCap)) {
    for (const ses of seasoningSets) {
      for (const cw of state.cookware) {
        if (ing.length > data.cookware.get(cw.id)!.capacity) continue;
        const selection = { ingredientUids: ing, seasoningIds: ses, cookwareId: cw.id };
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

// 추천 장바구니: 냉장고에 적은 분류(곡물·단백질·채소·과일)를 채워 주는 바구니일수록 높게 친다.
// 양념·도구가 거의 떨어졌거나 없는 것이 붙어 있으면 더 높게 친다. 화면의 '추천' 표시와 자동 플레이가 쓴다.
export function suggestOffer(state: GameState, data: GameData): number {
  const offers = state.marketOffers ?? [];
  const catCount = new Map<string, number>();
  for (const p of state.pantry) {
    const c = data.ingredient.get(p.cardId)!.category;
    catCount.set(c, (catCount.get(c) ?? 0) + 1);
  }
  let best = 0;
  let bestScore = -Infinity;
  offers.forEach((o, i) => {
    const counts = new Map(catCount);
    let score = 0;
    for (const id of o.ingredients) {
      const c = data.ingredient.get(id)!.category;
      score += 1 / (1 + (counts.get(c) ?? 0));
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    if (o.seasoningId) score += (state.seasonings.find((s) => s.id === o.seasoningId)?.usesLeft ?? 0) <= 2 ? 1 : 0.3;
    if (o.cookwareId) score += (state.cookware.find((c) => c.id === o.cookwareId)?.durabilityLeft ?? 0) <= 2 ? 1.5 : 0.3;
    if (score > bestScore) [best, bestScore] = [i, score];
  });
  return best;
}

// 추천 가게 구매(자동 플레이용): 곧 망가질 도구를 먼저 새것으로, 그다음 거의 떨어진 양념을 채운다. 돈 안에서만.
export function suggestShopping(state: GameState, data: GameData): { kind: 'seasoning' | 'cookware'; id: string }[] {
  const out: { kind: 'seasoning' | 'cookware'; id: string }[] = [];
  let money = state.money;
  const want = [
    ...state.cookware.filter((o) => o.durabilityLeft <= 2).map((o) => ({ kind: 'cookware' as const, id: o.id, price: data.cookware.get(o.id)!.price })),
    ...state.seasonings.filter((o) => o.usesLeft <= 2).map((o) => ({ kind: 'seasoning' as const, id: o.id, price: data.seasoning.get(o.id)!.price })),
  ];
  for (const w of want) {
    if (w.price <= money) {
      out.push({ kind: w.kind, id: w.id });
      money -= w.price;
    }
  }
  return out;
}
