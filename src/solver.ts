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

// 양념은 한 요리에 HINT_MAX_SEASONINGS개까지, 하나씩 더해 점수가 가장 많이 오르는 것을 고르는 식으로 찾는다
// (규칙 제한이 아니라 계산량 때문: 양념 11종의 3개 조합 232가지를 다 보면 끼니당 0.7초, 2026-12-17 측정).
export const HINT_MAX_SEASONINGS = 3;
// 후보로 볼 재료 종류 수. 종류마다 기한이 가장 짧은 1장만 본다(근거 없음, 끼니당 계산 시간 0.2초 안쪽이 되게 잡은 값).
export const HINT_CANDIDATES = 8;

// 후보 재료: 같은 재료는 기한 가장 짧은 1장, 분류마다 기한 짧은 것 2종씩 먼저, 남은 자리는 기한 짧은 순.
// careless: 유통기한을 신경 쓰지 않는 플레이(밸런스 측정용) — 같은 재료는 가장 싱싱한 것, 싱싱한 순으로 본다.
function candidateUids(state: GameState, data: GameData, careless = false): string[] {
  const byCard = new Map<string, { uid: string; dDay: number }>();
  const better = (a: number, b: number) => (careless ? a > b : a < b);
  for (const p of state.pantry) {
    const cur = byCard.get(p.cardId);
    if (p.dDay > 0 && (!cur || better(p.dDay, cur.dDay))) byCard.set(p.cardId, { uid: p.uid, dDay: p.dDay });
  }
  const ranked = [...byCard.entries()].sort((a, b) => (careless ? b[1].dDay - a[1].dDay : a[1].dDay - b[1].dDay));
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

export function enumerateDishes(state: GameState, data: GameData, careless = false): Candidate[] {
  const out: Candidate[] = [];
  const ctx = { weather: currentWeather(state), history: state.history, nutritionCache: new Map() };
  const owned = state.seasonings.map((o) => o.id);
  const maxCap = Math.min(data.rules.session.takeOutLimit, Math.max(0, ...state.cookware.map((o) => data.cookware.get(o.id)!.capacity)));
  const tryDish = (ing: string[], ses: string[], cw: string): Candidate | null => {
    const selection = { ingredientUids: ing, seasoningIds: ses, cookwareId: cw };
    const input = resolveSelection(state, selection, data);
    if ('errors' in input || !validateDish(input, data).ok) return null;
    return { selection, dish: scoreDish(input, ctx, data, true) };
  };
  for (const ing of subsets(candidateUids(state, data, careless), data.rules.limits.minIngredients, maxCap)) {
    for (const cw of state.cookware) {
      if (ing.length > data.cookware.get(cw.id)!.capacity) continue;
      // 양념 없이 시작해(또는 기름 등 필요한 양념 하나로 시작해) 점수가 오르는 양념을 하나씩 더한다.
      let best: Candidate | null = tryDish(ing, [], cw.id);
      if (!best) for (const s of owned) { const c = tryDish(ing, [s], cw.id); if (c && (!best || c.dish.score > best.dish.score)) best = c; }
      while (best && best.selection.seasoningIds.length < HINT_MAX_SEASONINGS) {
        let next: Candidate | null = null;
        for (const s of owned) {
          if (best.selection.seasoningIds.includes(s)) continue;
          const c = tryDish(ing, [...best.selection.seasoningIds, s], cw.id);
          if (c && c.dish.score > (next?.dish.score ?? best.dish.score)) next = c;
        }
        if (!next) break;
        best = next;
      }
      if (best) out.push(best);
    }
  }
  // careless는 고를 때 신선도 배수(골든타임·임박)를 보지 않는다.
  const rank = (c: Candidate) =>
    careless ? c.dish.score / c.dish.multipliers.filter((m) => m.category === 'freshness').reduce((p, m) => p * m.value, 1) : c.dish.score;
  return out.sort((a, b) => rank(b) - rank(a));
}

export function bestDish(state: GameState, data: GameData, careless = false): Candidate | null {
  return enumerateDishes(state, data, careless)[0] ?? null;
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

// 추천 가게 구매(자동 플레이·밸런스 측정용). 우선순위: 떨어져 가는 도구 → 떨어져 가는 양념 → 없는 양념 → 없는 도구.
// 돈 안에서 앞에서부터 산다. '떨어져 감' 기준은 rules.json economy.lowStock.
export function suggestShopping(state: GameState, data: GameData): { kind: 'seasoning' | 'cookware'; id: string }[] {
  const low = data.rules.economy.lowStock;
  const out: { kind: 'seasoning' | 'cookware'; id: string }[] = [];
  let money = state.money;
  const S = (id: string) => ({ kind: 'seasoning' as const, id, price: data.seasoning.get(id)!.price });
  const C = (id: string) => ({ kind: 'cookware' as const, id, price: data.cookware.get(id)!.price });
  const want = [
    ...state.cookware.filter((o) => o.durabilityLeft <= low.cookwareDurability).map((o) => C(o.id)),
    ...state.seasonings.filter((o) => o.usesLeft <= low.seasoningUses).map((o) => S(o.id)),
    ...data.catalog.seasonings.filter((c) => !state.seasonings.some((o) => o.id === c.id)).map((c) => S(c.id)),
    ...data.catalog.cookware.filter((c) => !state.cookware.some((o) => o.id === c.id)).map((c) => C(c.id)),
  ];
  for (const w of want) {
    if (w.price <= money) {
      out.push({ kind: w.kind, id: w.id });
      money -= w.price;
    }
  }
  return out;
}
