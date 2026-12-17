// 날씨가 유통기한(D-Day)을 깎는 계산과, 남은 기한에 따른 신선도 상태·배수.
// 더운 날·습한 날이 이어지면 상하기 쉬운 재료부터 빨리 골든타임·임박·폐기로 넘어가게 하는 것이 목적이다.

import type { DayWeather, FreshnessState, IngredientCard, PantryItem } from './types.ts';
import type { Rules } from './rules.ts';

// 그날 날씨에서 이 재료의 기한이 하루에 몇 일씩 줄어드는지.
export function dailyDecay(card: IngredientCard, weather: DayWeather, cfg: Rules['weatherDecay']): number {
  const meanTemp = (weather.tempMaxC + weather.tempMinC) / 2;
  const tempFactor = Math.pow(cfg.q10, (meanTemp - cfg.referenceTempC) / 10);
  const humidity = weather.humidityPct >= cfg.humidityThresholdPct ? cfg.humidityAdd : 0;
  const rain = weather.precipitationMm > 0 ? cfg.rainAdd : 0;
  const raw = 1 + card.perishability * (tempFactor - 1 + humidity + rain);
  return round2(Math.min(cfg.maxDailyDecay, Math.max(cfg.minDailyDecay, raw)));
}

export function freshnessState(dDay: number, cfg: Rules['freshness']): FreshnessState {
  if (dDay <= 0) return 'spoiled';
  if (dDay < cfg.goldenMinDays) return 'imminent';
  if (dDay < cfg.goldenMaxDays) return 'golden';
  return 'fresh';
}

// 화면에 보이는 D-숫자(남은 일수 버림). 폐기는 'D-0'이 아니라 '폐기'로 따로 보인다.
export function dDayLabel(dDay: number): string {
  return dDay <= 0 ? '폐기' : `D-${Math.floor(dDay)}`;
}

export function freshnessMultiplier(state: FreshnessState, cfg: Rules['freshness']): number {
  if (state === 'golden') return cfg.goldenMultiplier;
  if (state === 'imminent') return cfg.imminentMultiplier;
  return 1;
}

export const FRESHNESS_LABEL: Record<FreshnessState, string> = {
  fresh: '신선',
  golden: '골든타임',
  imminent: '임박/폐기 위험',
  spoiled: '폐기',
};

// 끼니가 끝날 때 덱 전체의 기한을 그날 하루 감소량의 1/끼니수만큼 깎고, 폐기된 재료를 골라낸다.
export function applyTurnDecay(
  pantry: PantryItem[],
  weather: DayWeather,
  mealsPerDay: number,
  getCard: (id: string) => IngredientCard,
  cfg: Rules['weatherDecay'],
): { kept: PantryItem[]; spoiled: PantryItem[]; log: { item: PantryItem; before: number; decay: number }[] } {
  const kept: PantryItem[] = [];
  const spoiled: PantryItem[] = [];
  const log: { item: PantryItem; before: number; decay: number }[] = [];
  for (const item of pantry) {
    const decay = round2(dailyDecay(getCard(item.cardId), weather, cfg) / mealsPerDay);
    const next = { ...item, dDay: round2(item.dDay - decay) };
    log.push({ item: next, before: item.dDay, decay });
    (next.dDay <= 0 ? spoiled : kept).push(next);
  }
  return { kept, spoiled, log };
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
