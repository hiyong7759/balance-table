// 밸런스 측정기: data/balance.json의 판단 기준대로 자동 플레이를 돌려 지표를 재고, 기준 통과 여부와
// 기준에 맞는 목표 점수를 보여 준다. 규칙 파일을 고치지 않고 값을 바꿔 보려면 --set 경로=값 을 쓴다.
//
// 실행: npm run balance -- [--set economy.noWasteDayReward=500 --set cards.cookware.pan.price=9000] [--apply]
//   --apply: 기준에 맞춘 목표 점수를 data/rules.json(clear.targetScore)에 써 넣는다.
//   --set 경로: rules.json은 'economy.goldenIngredientReward'처럼, cards.json은 'cards.<분류>.<id>.<필드>'.

import { readFileSync, writeFileSync } from 'node:fs';
import { buildGameData, type Rules } from '../src/rules.ts';
import { RAW_DATA } from '../src/data.ts';
import { simulate, type ShopStrategy, type SimResult } from '../src/sim.ts';
import type { CardCatalog } from '../src/types.ts';

interface Criterion { id: string; label: string; min?: number; max?: number; why: string }
interface BalanceFile {
  sample: { presets: string[]; seeds: number[] };
  targetScore: { percentile: number; roundTo: number };
  criteria: Criterion[];
}

const balance = JSON.parse(readFileSync('data/balance.json', 'utf8')) as BalanceFile;
const rules = structuredClone(RAW_DATA.rules) as unknown as Rules;
const cards = structuredClone(RAW_DATA.cards) as unknown as CardCatalog;

function argList(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => a === `--${name}` && process.argv[i + 1] && out.push(process.argv[i + 1]));
  return out;
}

// --set 값 적용. cards.<분류>.<id>.<필드> 는 카드 목록에서 id로 찾는다.
for (const kv of argList('set')) {
  const [path, raw] = kv.split('=');
  const value = JSON.parse(raw);
  const parts = path.split('.');
  let obj: Record<string, unknown>;
  if (parts[0] === 'cards') {
    const list = (cards as unknown as Record<string, { id: string }[]>)[parts[1]];
    obj = list.find((c) => c.id === parts[2]) as unknown as Record<string, unknown>;
    if (!obj) throw new Error(`없는 카드: ${path}`);
    obj[parts[3]] = value;
  } else {
    obj = rules as unknown as Record<string, unknown>;
    for (const p of parts.slice(0, -1)) obj = obj[p] as Record<string, unknown>;
    if (!(parts[parts.length - 1] in obj)) throw new Error(`없는 규칙: ${path}`);
    obj[parts[parts.length - 1]] = value;
  }
  console.log(`set ${path} = ${raw}`);
}

const data = buildGameData(cards, rules);
const runAll = (shop: ShopStrategy): SimResult[] =>
  balance.sample.presets.flatMap((p) => balance.sample.seeds.map((s) => simulate(data, p, s, shop)));
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

const t0 = Date.now();
const normal = runAll('normal');
const noshop = runAll('noshop');
const unlimited = runAll('unlimited');
const careless = runAll('careless');

const scores = normal.map((r) => r.score).sort((a, b) => a - b);
const pIdx = Math.min(scores.length - 1, Math.floor(balance.targetScore.percentile * scores.length));
const suggestedTarget = Math.round(scores[pIdx] / balance.targetScore.roundTo) * balance.targetScore.roundTo;
const base = avg(normal.map((r) => r.score));
const earnedBefore = avg(normal.map((r) => r.earnedBeforeLastMarket));

const metrics: Record<string, number> = {
  skippedMealsPerRun: avg(normal.map((r) => r.skippedMeals)),
  gameOverRate: normal.filter((r) => r.result === 'gameover').length / normal.length,
  wastePerRun: avg(normal.map((r) => r.waste)),
  carelessWastePerRun: avg(careless.map((r) => r.waste)),
  freshnessValue: base / avg(careless.map((r) => r.score)) - 1,
  moneyBottleneck: avg(unlimited.map((r) => r.score)) / base - 1,
  shopValue: base / avg(noshop.map((r) => r.score)) - 1,
  unspentRatio: earnedBefore ? avg(normal.map((r) => r.unspentAtLastMarket)) / earnedBefore : 0,
  clearRate: normal.filter((r) => r.score >= suggestedTarget).length / normal.length,
};

const fmt = (n: number) => (Math.abs(n) < 10 ? n.toFixed(2) : n.toFixed(0));
console.log(`\n자동 플레이 ${normal.length}판 × 4전략 (${((Date.now() - t0) / 1000).toFixed(0)}초)`);
console.log(`점수 평균 ${base.toFixed(0)} · 최저 ${scores[0]} · 최고 ${scores[scores.length - 1]} · 가게 안 씀 ${avg(noshop.map((r) => r.score)).toFixed(0)} · 돈 무한 ${avg(unlimited.map((r) => r.score)).toFixed(0)} · 기한 무시 ${avg(careless.map((r) => r.score)).toFixed(0)}`);
console.log(`돈: 판당 번 돈 ${avg(normal.map((r) => r.earned)).toFixed(0)} · 쓴 돈 ${avg(normal.map((r) => r.spent)).toFixed(0)}`);
console.log(`목표 점수 제안: ${suggestedTarget} (${balance.targetScore.percentile * 100}번째 백분위) · 지금 ${rules.clear.targetScore}\n`);
let fails = 0;
for (const c of balance.criteria) {
  const v = metrics[c.id];
  const ok = (c.min === undefined || v >= c.min) && (c.max === undefined || v <= c.max);
  if (!ok) fails++;
  const range = `${c.min ?? ''}~${c.max ?? ''}`;
  console.log(`${ok ? '통과' : '실패'}  ${c.label.padEnd(18)} ${fmt(v).padStart(7)}  기준 ${range.padEnd(10)} ${c.why}`);
}
console.log(`\n${fails ? `기준 ${fails}개 실패` : '모든 기준 통과'}`);

if (process.argv.includes('--apply')) {
  const raw = JSON.parse(readFileSync('data/rules.json', 'utf8'));
  raw.clear.targetScore = suggestedTarget;
  writeFileSync('data/rules.json', JSON.stringify(raw, null, 2));
  console.log(`data/rules.json clear.targetScore = ${suggestedTarget} 로 씀`);
}
