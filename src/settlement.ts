// 하루 마지막 끼니 뒤의 일일 결산과 한 판의 승패 판정.
// 하루치 영양 균형으로 컨디션(체력)을 올리거나 깎아, 한 끼 점수만 좇지 않고 하루 식단 전체를 챙기게 하는 것이 목적이다.

import type { DailySettlement, GameOutcome, GameState, NutrientKey, Nutrition } from './types.ts';
import { NUTRIENT_KEYS } from './types.ts';
import type { GameData } from './rules.ts';
import { round2 } from './freshness.ts';

// 그날 먹은 영양 합계를 하루 목표(끼니 목표 × 배수)와 비교해 균형 지수(0~1)와 등급을 낸다.
// 균형 지수는 영양소별 충족률(넘치면 넘친 만큼 깎음)의 평균이라, 한 영양소만 많이 먹어도 오르지 않는다.
export function settleDay(state: GameState, day: number, data: GameData): Omit<DailySettlement, 'conditionAfter' | 'nextWeather'> {
  const n = data.rules.nutrition;
  const c = data.rules.condition;
  const totals = {} as Nutrition;
  const coverage = {} as Nutrition;
  const meals = state.history.filter((m) => m.day === day);
  let sum = 0;
  const shortfalls: NutrientKey[] = [];
  for (const k of NUTRIENT_KEYS) {
    totals[k] = round2(meals.reduce((s, m) => s + m.dishes.reduce((t, d) => t + d.nutrition.totals[k], 0), 0));
    const target = n.targets[k] * c.dailyTargetMultiplier;
    const cov = Math.min(n.overCap, totals[k] / target);
    coverage[k] = round2(cov);
    sum += cov <= 1 ? cov : 1 - (cov - 1) * n.overPenaltyRate;
    if (cov < c.severeShortfallCoverage) shortfalls.push(k);
  }
  const balanceIndex = round2(sum / NUTRIENT_KEYS.length);
  const grade = c.balanceGrades.find((g) => balanceIndex >= g.minIndex) ?? c.balanceGrades[c.balanceGrades.length - 1];
  return {
    day,
    totals,
    coverage,
    balanceIndex,
    grade: grade.label,
    conditionChange: grade.condition + shortfalls.length * c.severeShortfallDamage,
    bonusScore: grade.bonusScore,
    shortfalls,
  };
}

// 7일을 마쳤을 때의 클리어/실패 판정. 컨디션 0으로 중간에 끝난 경우는 엔진이 바로 'gameover'로 정한다.
export function judgeRun(state: GameState, data: GameData): GameOutcome {
  const cl = data.rules.clear;
  const reasons: string[] = [];
  const skipped = state.history.filter((h) => h.skipped).length;
  if (cl.requireEveryMeal && skipped > 0) reasons.push(`요리를 못 한 끼니 ${skipped}번`);
  if (state.score < cl.targetScore) reasons.push(`점수 ${state.score} < 목표 ${cl.targetScore}`);
  if (state.condition < cl.minFinalCondition) reasons.push(`컨디션 ${state.condition} < 기준 ${cl.minFinalCondition}`);
  return { result: reasons.length ? 'fail' : 'clear', reasons, finalScore: state.score, finalCondition: state.condition };
}
