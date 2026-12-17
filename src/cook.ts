// 룰 엔진의 핵심: 고른 본재료+양념+가열기구가 요리로 성립하는지 가리고, 성립하면
// 영양 기본점수 × (레시피·맛 시너지·날씨·신선도·식단 흐름) 곱연산 배수로 점수를 확정한다.
// 같은 입력이면 늘 같은 결과가 나와야 하므로 난수·AI·시계를 쓰지 않는다.

import type {
  AppliedMultiplier,
  CookMethod,
  MultiplierCategory,
  CookwareCard,
  DayWeather,
  DishResult,
  IngredientCard,
  MealRecord,
  NutrientBreakdown,
  Nutrition,
  SeasoningCard,
  ValidationResult,
} from './types.ts';
import { NUTRIENT_KEYS } from './types.ts';
import type { GameData, MatchGroup, Recipe, SynergyRule } from './rules.ts';
import { FRESHNESS_LABEL, freshnessMultiplier, freshnessState, round2 } from './freshness.ts';

// 검증·점수 계산에 필요한 카드 실물. 본재료는 남은 기한(dDay)을 함께 들고 온다.
export interface DishInput {
  ingredients: { card: IngredientCard; dDay: number }[];
  seasonings: SeasoningCard[];
  cookware: CookwareCard;
}

export interface CookContext {
  weather: DayWeather;
  history: MealRecord[];
  // 같은 재료 조합의 영양 점수를 여러 번 계산하지 않게 하는 저장소(힌트·자동 플레이처럼 조합을 많이 따질 때만).
  nutritionCache?: Map<string, NutrientBreakdown>;
}

// 'ingredient:cat:protein', 'seasoning:flavor:fat', 'cookware:method:boil' 같은 규칙 문자열을 조합에 비춰 본다.
function matchesScoped(spec: string, dish: DishInput): boolean {
  const [scope, ...rest] = spec.split(':');
  const inner = rest.join(':');
  if (scope === 'ingredient') return dish.ingredients.some((i) => matchIngredient(inner, i.card));
  if (scope === 'seasoning') return dish.seasonings.some((s) => matchSeasoning(inner, s));
  if (scope === 'cookware') {
    const [kind, value] = inner.split(':');
    return kind === 'method' ? dish.cookware.method === value : dish.cookware.id === value;
  }
  throw new Error(`알 수 없는 규칙 범위: ${spec}`);
}

export function matchIngredient(spec: string, card: IngredientCard): boolean {
  const [kind, value] = spec.split(':');
  if (kind === 'id') return card.id === value;
  if (kind === 'tag') return card.tags.includes(value);
  if (kind === 'cat') return card.category === value;
  throw new Error(`알 수 없는 재료 조건: ${spec}`);
}

export function matchSeasoning(spec: string, card: SeasoningCard): boolean {
  const [kind, value] = spec.split(':');
  if (kind === 'id') return card.id === value;
  if (kind === 'flavor') return card.flavors.includes(value);
  throw new Error(`알 수 없는 양념 조건: ${spec}`);
}

function groupsSatisfied<T>(groups: MatchGroup[], items: T[], match: (spec: string, item: T) => boolean): boolean {
  return groups.every((g) => items.filter((it) => g.anyOf.some((spec) => match(spec, it))).length >= (g.min ?? 1));
}

// 요리 성립 검사. 어긴 규칙을 모두 모아 사람이 읽을 이유로 돌려준다.
export function validateDish(dish: DishInput, data: GameData): ValidationResult {
  const { limits, validity, freshness } = data.rules;
  const errors: string[] = [];
  const n = dish.ingredients.length;
  if (n < limits.minIngredients) errors.push(`본재료는 ${limits.minIngredients}개 이상이어야 한다`);
  if (n > dish.cookware.capacity) errors.push(`${dish.cookware.name}에는 본재료를 ${dish.cookware.capacity}개까지 넣을 수 있다`);
  if (new Set(dish.seasonings.map((s) => s.id)).size !== dish.seasonings.length) errors.push('같은 양념을 두 번 고를 수 없다');

  for (const i of dish.ingredients) {
    if (freshnessState(i.dDay, freshness) === 'spoiled') errors.push(`${i.card.name}은(는) 상해서 쓸 수 없다`);
  }
  if (validity.rawForbidsNeedsHeat && !dish.cookware.heat) {
    for (const i of dish.ingredients) {
      if (i.card.needsHeat) errors.push(`${i.card.name}은(는) 익혀야 해서 비가열 조리에 쓸 수 없다`);
    }
  }
  for (const req of validity.methodRequirements) {
    if (req.method === dish.cookware.method && !req.anyOf.some((s) => matchesScoped(s, dish))) errors.push(req.reason);
  }
  for (const pair of validity.forbiddenPairs) {
    if (matchesScoped(pair.a, dish) && matchesScoped(pair.b, dish)) errors.push(pair.reason);
  }
  return { ok: errors.length === 0, errors };
}

export function findRecipe(dish: DishInput, recipes: Recipe[]): Recipe | null {
  const cards = dish.ingredients.map((i) => i.card);
  return (
    recipes.find(
      (r) =>
        r.methods.includes(dish.cookware.method) &&
        groupsSatisfied(r.ingredients, cards, matchIngredient) &&
        groupsSatisfied(r.seasonings, dish.seasonings, matchSeasoning),
    ) ?? null
  );
}

// 최근 몇 끼 동안 영양소별로 목표를 얼마나 못 채웠는지(0~1). 모자랐던 영양소일수록 이번 끼니 가중치를 올린다.
export function recentDeficits(history: MealRecord[], data: GameData): Nutrition {
  const cfg = data.rules.nutrition;
  const recent = history.slice(-cfg.recentMeals);
  const out = {} as Nutrition;
  for (const k of NUTRIENT_KEYS) {
    if (recent.length === 0) {
      out[k] = 0;
      continue;
    }
    const avg =
      recent.reduce((sum, m) => sum + Math.min(1, m.dishes.reduce((s, d) => s + d.nutrition.totals[k], 0) / cfg.targets[k]), 0) /
      recent.length;
    out[k] = round2(Math.max(0, 1 - avg));
  }
  return out;
}

export function nutritionScore(cards: IngredientCard[], history: MealRecord[], data: GameData): NutrientBreakdown {
  const cfg = data.rules.nutrition;
  const deficits = recentDeficits(history, data);
  const totals = {} as Nutrition;
  const coverage = {} as Nutrition;
  const weights = {} as Nutrition;
  let nutrientScore = 0;
  for (const k of NUTRIENT_KEYS) {
    totals[k] = round2(cards.reduce((s, c) => s + c.nutrition[k], 0));
    const c = Math.min(cfg.overCap, totals[k] / cfg.targets[k]);
    coverage[k] = round2(c);
    weights[k] = round2(cfg.weight * (1 + deficits[k] * cfg.deficitWeightBoost));
    const effective = c <= 1 ? c : 1 - (c - 1) * cfg.overPenaltyRate;
    nutrientScore += weights[k] * effective;
  }
  const cats = new Set(cards.map((c) => c.category as string));
  const balanced = cfg.balanceCategories.every((group) => group.some((g) => cats.has(g)));
  const balanceBonus = balanced ? cfg.balanceBonus : 0;
  nutrientScore = round2(nutrientScore);
  return { totals, coverage, weights, nutrientScore, balanceBonus, base: round2(nutrientScore + balanceBonus) };
}

function synergyApplies(rule: SynergyRule, dish: DishInput, flavors: Set<string>, weather: DayWeather): boolean {
  const w = rule.when;
  if (w.flavorsAll && !w.flavorsAll.every((f) => flavors.has(f))) return false;
  if (w.flavorCountAtLeast !== undefined && flavors.size < w.flavorCountAtLeast) return false;
  if (w.ingredients && !groupsSatisfied(w.ingredients, dish.ingredients.map((i) => i.card), matchIngredient)) return false;
  if (w.methods && !w.methods.includes(dish.cookware.method)) return false;
  if (w.weather) {
    if (w.weather.tempMaxAtLeast !== undefined && weather.tempMaxC < w.weather.tempMaxAtLeast) return false;
    if (w.weather.tempMaxAtMost !== undefined && weather.tempMaxC > w.weather.tempMaxAtMost) return false;
    if (w.weather.rainy !== undefined && w.weather.rainy !== weather.precipitationMm > 0) return false;
  }
  return true;
}

function mainProtein(cards: IngredientCard[]): string | null {
  return cards.find((c) => c.category === 'protein')?.id ?? null;
}

export function freshnessMultipliers(ingredients: DishInput['ingredients'], data: GameData): AppliedMultiplier[] {
  const out: AppliedMultiplier[] = [];
  for (const i of ingredients) {
    const state = freshnessState(i.dDay, data.rules.freshness);
    const m = freshnessMultiplier(state, data.rules.freshness);
    if (m !== 1) out.push({ id: `fresh:${i.card.id}:${state}`, label: `${i.card.name} ${FRESHNESS_LABEL[state]}`, value: m, category: 'freshness' });
  }
  return out;
}

// 배수를 '맛 시너지 / 날씨 / 신선도 / 식단 흐름' 네 묶음으로 곱해 보여 준다(상한·하한 적용 전).
export function multiplierFactors(multipliers: AppliedMultiplier[]): Record<MultiplierCategory, number> {
  const f: Record<MultiplierCategory, number> = { synergy: 1, weather: 1, freshness: 1, variety: 1 };
  for (const m of multipliers) f[m.category] = round2(f[m.category] * m.value);
  return f;
}

export function capMultiplier(product: number, data: GameData): number {
  const cap = data.rules.multiplierCap;
  return round2(Math.min(cap.max, Math.max(cap.min, product)));
}

// 성립한 요리의 점수를 확정한다. 성립하지 않으면 예외를 던지므로 먼저 validateDish로 거른다.
export function scoreDish(dish: DishInput, ctx: CookContext, data: GameData, alreadyValidated = false): DishResult {
  if (!alreadyValidated) {
    const v = validateDish(dish, data);
    if (!v.ok) throw new Error(`성립하지 않는 요리: ${v.errors.join(', ')}`);
  }
  const rules = data.rules;
  const cards = dish.ingredients.map((i) => i.card);
  const multipliers: AppliedMultiplier[] = [];

  const recipe = findRecipe(dish, rules.recipes.list);
  if (recipe) multipliers.push({ id: `recipe:${recipe.id}`, label: `레시피 ${recipe.name}`, value: recipe.multiplier, category: 'synergy' });

  const flavors = new Set(dish.seasonings.flatMap((s) => s.flavors));
  for (const rule of rules.synergies.list) {
    if (synergyApplies(rule, dish, flavors, ctx.weather)) {
      multipliers.push({ id: `synergy:${rule.id}`, label: rule.label, value: rule.multiplier, category: rule.when.weather ? 'weather' : 'synergy' });
    }
  }

  multipliers.push(...freshnessMultipliers(dish.ingredients, data));

  const recent = ctx.history.slice(-rules.variety.lookback).flatMap((m) => m.dishes);
  if (recipe && recent.some((d) => d.recipeId === recipe.id)) {
    multipliers.push({ id: 'variety:repeat_dish', label: `또 ${recipe.name}`, value: rules.variety.repeatDishMultiplier, category: 'variety' });
  }
  const protein = mainProtein(cards);
  if (protein && recent.some((d) => mainProtein(d.ingredientIds.map((id) => data.ingredient.get(id)!)) === protein)) {
    multipliers.push({ id: 'variety:repeat_protein', label: '같은 단백질 연속', value: rules.variety.repeatProteinMultiplier, category: 'variety' });
  }

  const totalMultiplier = capMultiplier(multipliers.reduce((p, m) => p * m.value, 1), data);
  const key = cards.map((c) => c.id).sort().join(',');
  let nutrition = ctx.nutritionCache?.get(key);
  if (!nutrition) {
    nutrition = nutritionScore(cards, ctx.history, data);
    ctx.nutritionCache?.set(key, nutrition);
  }
  return {
    recipeId: recipe?.id ?? null,
    dishName: recipe?.name ?? rules.recipes.improvisedName,
    method: dish.cookware.method as CookMethod,
    ingredientIds: cards.map((c) => c.id),
    seasoningIds: dish.seasonings.map((s) => s.id),
    nutrition,
    multipliers,
    totalMultiplier,
    score: Math.round(nutrition.base * totalMultiplier),
  };
}
