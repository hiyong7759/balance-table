// data/cards.json·data/rules.json을 읽어 타입을 붙여 주는 곳. 규칙 숫자는 JSON에만 두고
// 코드는 이 파일을 거쳐 읽게 해서, 밸런스 조정이 코드 수정 없이 끝나게 한다.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { CardCatalog, CookMethod, IngredientCard, NutrientKey, SeasoningCard, CookwareCard } from './types.ts';

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');

export interface MatchGroup {
  anyOf: string[];
  min?: number;
}

export interface Recipe {
  id: string;
  name: string;
  methods: CookMethod[];
  ingredients: MatchGroup[];
  seasonings: MatchGroup[];
  multiplier: number;
}

export interface SynergyRule {
  id: string;
  label: string;
  when: {
    flavorsAll?: string[];
    flavorCountAtLeast?: number;
    ingredients?: MatchGroup[];
    methods?: CookMethod[];
    weather?: { tempMaxAtLeast?: number; tempMaxAtMost?: number; rainy?: boolean };
  };
  multiplier: number;
}

export interface Rules {
  session: {
    days: number;
    mealsPerDay: number;
    mealNames: string[];
    handSize: number;
    maxDishesPerTurn: number;
    mulligansPerTurn: number;
    skipPenalty: number;
    starterIngredients: string[];
    starterSeasonings: string[];
    starterCookware: string[];
  };
  condition: {
    start: number;
    max: number;
    skipMealDamage: number;
    wasteDamagePerCard: number;
    dailyTargetMultiplier: number;
    balanceGrades: { minIndex: number; label: string; condition: number; bonusScore: number }[];
    severeShortfallCoverage: number;
    severeShortfallDamage: number;
  };
  clear: { requireEveryMeal: boolean; targetScore: number; minFinalCondition: number };
  market: { offersPerDay: number; ingredientsPerBundle: number; extraCardChance: number };
  limits: { minIngredients: number; maxIngredients: number; maxSeasonings: number; cookwareCount: number };
  validity: {
    rawForbidsNeedsHeat: boolean;
    methodRequirements: { method: CookMethod; anyOf: string[]; reason: string }[];
    forbiddenPairs: { a: string; b: string; reason: string }[];
  };
  recipes: { improvisedName: string; list: Recipe[] };
  synergies: { list: SynergyRule[] };
  freshness: {
    goldenMaxDays: number;
    goldenMinDays: number;
    goldenMultiplier: number;
    imminentMultiplier: number;
    wastePenaltyPerCard: number;
  };
  weatherDecay: {
    referenceTempC: number;
    q10: number;
    humidityThresholdPct: number;
    humidityAdd: number;
    rainAdd: number;
    minDailyDecay: number;
    maxDailyDecay: number;
  };
  nutrition: {
    targets: Record<NutrientKey, number>;
    weight: number;
    overCap: number;
    overPenaltyRate: number;
    recentMeals: number;
    deficitWeightBoost: number;
    balanceBonus: number;
    balanceCategories: string[][];
  };
  variety: { lookback: number; repeatDishMultiplier: number; repeatProteinMultiplier: number };
  multiplierCap: { max: number; min: number };
}

// 엔진이 카드 id로 바로 찾을 수 있게 목록을 사전으로 묶은 것.
export interface GameData {
  catalog: CardCatalog;
  rules: Rules;
  ingredient: Map<string, IngredientCard>;
  seasoning: Map<string, SeasoningCard>;
  cookware: Map<string, CookwareCard>;
}

export function buildGameData(catalog: CardCatalog, rules: Rules): GameData {
  return {
    catalog,
    rules,
    ingredient: new Map(catalog.ingredients.map((c) => [c.id, c])),
    seasoning: new Map(catalog.seasonings.map((c) => [c.id, c])),
    cookware: new Map(catalog.cookware.map((c) => [c.id, c])),
  };
}

export function loadGameData(dir: string = DATA_DIR): GameData {
  const catalog = JSON.parse(readFileSync(join(dir, 'cards.json'), 'utf8')) as CardCatalog;
  const rules = JSON.parse(readFileSync(join(dir, 'rules.json'), 'utf8')) as Rules;
  return buildGameData(catalog, rules);
}

export function loadJson<T>(file: string): T {
  return JSON.parse(readFileSync(join(DATA_DIR, file), 'utf8')) as T;
}
