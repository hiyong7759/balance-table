// 터미널에서 바로 해 보는 프로토타입 화면. 룰 엔진을 직접 만져 보며 규칙·밸런스를 확인하려고 둔다.
// --auto 는 매 끼 가장 점수 높은 조합을 골라 끝까지 돌려, 숫자를 바꾼 뒤 밸런스를 빨리 보게 한다.
//
// 실행: npm run play -- [--days 7] [--seed 42] [--weather live|synthetic|preset:heatwave] [--start 2026-12-17]
//                       [--lat 37.5665 --lon 126.978] [--ai none|mock|http://localhost:8080 --ai-model 이름]
//                       [--auto] [--log] [--verbose]
//   --log: 끼니마다 덱 전체의 D-Day 차감 로그를 찍는다.

import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';
import { loadGameData, type GameData } from './rules.ts';
import { buyFromShop, chooseOffer, cook, createGame, currentWeather, endTurn, phaseOf, previewDish, statusView, type DishPreview, type TurnSummary } from './engine.ts';
import { bestDish, suggestOffer, suggestShopping } from './solver.ts';
import { loadForecast, OpenMeteoProvider, PresetWeatherProvider, describeWeather, todayKst, type WeatherProvider } from './weather.ts';
import { dailyDecay, dDayLabel } from './freshness.ts';
import { buildCommentaryInput, generateCommentary, type CommentaryProvider } from './ai/commentary.ts';
import { MockProvider, OpenAICompatibleProvider } from './ai/providers.ts';
import type { DishResult, DishSelection, GameState } from './types.ts';
import { NUTRIENT_KEYS } from './types.ts';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

const METHOD_LABEL: Record<string, string> = { stirfry: '볶기', boil: '끓이기', bake: '굽기', steam: '찌기', raw: '비가열' };
const NUTRIENT_LABEL: Record<string, string> = { carb: '탄수', protein: '단백', fat: '지방', fiber: '섬유', vitamin: '비타' };

function aiProvider(): CommentaryProvider | null {
  const ai = arg('ai', 'none');
  if (ai === 'none') return null;
  if (ai === 'mock') return new MockProvider(Number(arg('seed', '42')));
  return new OpenAICompatibleProvider(ai, arg('ai-model', 'local'));
}

function weatherProviders(): WeatherProvider[] {
  const w = arg('weather', 'live');
  if (w === 'live') return [new OpenMeteoProvider()];
  if (w.startsWith('preset:')) return [new PresetWeatherProvider(w.slice(7))];
  return [];
}

function gauge(value: number, max: number): string {
  const n = Math.round((value / max) * 10);
  return '█'.repeat(n) + '░'.repeat(10 - n);
}

function showState(state: GameState, data: GameData): void {
  const v = statusView(state, data);
  const w = currentWeather(state);
  console.log(`\n━━ ${v.progress} | ${describeWeather(w)}`);
  console.log(`   컨디션 ${gauge(v.condition, v.maxCondition)} ${v.condition}/${v.maxCondition} · 점수 ${v.score}/${v.targetScore}`);
  console.log(`냉장고(기한 짧은 순, 한 끼에 ${v.takeOutLimit}개까지 꺼낼 수 있음):`);
  for (const h of v.fridge) {
    const decay = dailyDecay(data.ingredient.get(h.cardId)!, w, data.rules.weatherDecay);
    const mark = h.golden ? ' ★골든타임' : h.warning ? ' ⚠임박/폐기 위험' : '';
    console.log(`  ${h.index + 1}. ${h.name.padEnd(5)} ${h.dDayLabel} (${h.dDay.toFixed(2)}일)${mark} · 오늘 하루 감소 ${decay}일${h.needsHeat ? ' · 익혀야 함' : ''}`);
  }
  console.log('양념(남은 횟수): ' + state.seasonings.map((o, i) => `${String.fromCharCode(97 + i)}.${data.seasoning.get(o.id)!.name}(${o.usesLeft})`).join('  '));
  console.log(
    '도구(내구도·재료 용량): ' +
      state.cookware.map((o, i) => { const c = data.cookware.get(o.id)!; return `${i + 1}.${c.name}(${o.durabilityLeft}회·${c.capacity}개)`; }).join('  '),
  );
  
}

function showPreview(p: DishPreview): void {
  const f = p.factors;
  console.log(
    `  ≈ 예상 ${p.expectedScore}점 = 영양 ${p.base} × 날씨 ${f.weather} × 신선도 ${f.freshness} × 맛 시너지 ${f.synergy}` +
      `${f.variety !== 1 ? ` × 식단 흐름 ${f.variety}` : ''} (최종 ×${p.totalMultiplier})${p.dishName ? ` → ${p.dishName}` : ''}`,
  );
  p.errors.forEach((e) => console.log(`    ✗ ${e}`));
}

function showDish(dish: DishResult, data: GameData): void {
  const names = dish.ingredientIds.map((id) => data.ingredient.get(id)!.name).join('+');
  const ses = dish.seasoningIds.map((id) => data.seasoning.get(id)!.name).join('+') || '양념 없음';
  console.log(`  ▶ ${dish.dishName} (${METHOD_LABEL[dish.method]}) ${names} / ${ses}`);
  const n = dish.nutrition;
  console.log(`    영양 기본점수 ${n.base} (영양 ${n.nutrientScore}${n.balanceBonus ? ` + 균형 ${n.balanceBonus}` : ''})`);
  console.log(`    배수 ${dish.multipliers.map((m) => `${m.label}×${m.value}`).join(' · ') || '없음'} → ×${dish.totalMultiplier}`);
  console.log(`    점수 ${dish.score}`);
}

async function comment(state: GameState, dish: DishResult, data: GameData, provider: CommentaryProvider | null): Promise<void> {
  if (!provider) return; // AI는 나중에 붙인다(사용자 결정). 기본 실행은 멘트 없이 엔진만 돈다.
  const c = await generateCommentary(provider, buildCommentaryInput(state, dish, data));
  const tag = (s: 'ai' | 'fallback') => (s === 'ai' ? '' : '·기본');
  console.log(`    🧑‍🍳 "${c.chefLine}"${tag(c.source.chefLine)}  기분: ${c.mood}${tag(c.source.mood)}  별명: ${c.comboNickname}${tag(c.source.comboNickname)}`);
  if (c.error && flag('verbose')) console.log(`    (AI 폴백 이유: ${c.error})`);
}

function showTurnEnd(state: GameState, s: TurnSummary, data: GameData): void {
  console.log(s.skipped ? `  끼니를 걸렀다: ${s.turnScore}점` : `  이번 끼 ${s.turnScore}점`);
  if (flag('log')) {
    const rows = state.freshnessLog.filter((l) => l.day === s.day && l.meal === s.meal);
    console.log(`  [D-Day 로그] ${rows.map((l) => `${data.ingredient.get(l.cardId)!.name} ${l.before}→${l.after}(-${l.decay})`).join(', ')}`);
  }
  if (s.spoiled.length) console.log(`  🗑 폐기 ${s.spoiled.map((id) => data.ingredient.get(id)!.name).join(', ')} (${s.wastePenalty}점)`);
  if (s.conditionChange) console.log(`  컨디션 ${s.conditionChange > 0 ? '+' : ''}${s.conditionChange} → ${state.condition}`);
  const st = s.settlement;
  if (st) {
    console.log(`══ Day ${st.day + 1} 결산: ${st.grade} (균형 지수 ${st.balanceIndex})`);
    console.log(`   하루 섭취 충족률 ${NUTRIENT_KEYS.map((k) => `${NUTRIENT_LABEL[k]} ${Math.round(st.coverage[k] * 100)}%`).join(' · ')}`);
    if (st.shortfalls.length) console.log(`   크게 모자람: ${st.shortfalls.map((k) => NUTRIENT_LABEL[k]).join(', ')}`);
    console.log(`   컨디션 ${st.conditionChange >= 0 ? '+' : ''}${st.conditionChange} → ${st.conditionAfter} · 보너스 ${st.bonusScore}점`);
    if (st.nextWeather) console.log(`   다음 날 날씨: ${describeWeather(st.nextWeather)}`);
  }
}

function showMarket(state: GameState, data: GameData): void {
  console.log(`\n══ ${statusView(state, data).progress.replace(/ - .*/, '')} 아침 장보기 | ${describeWeather(currentWeather(state))}`);
  console.log(`   가진 돈 ${state.money.toLocaleString()}원 · 냉장고 ${state.pantry.length}칸 · 장바구니는 하나 공짜, 건너뛰면 +${data.rules.economy.skipBasketReward.toLocaleString()}원`);
  state.marketOffers!.forEach((o, i) => {
    const items = `[${o.themeName}] ` + o.ingredients.map((id) => data.ingredient.get(id)!.name).join(', ');
    const extra = o.seasoningId ? ` + 양념 ${data.seasoning.get(o.seasoningId)!.name}` : o.cookwareId ? ` + 도구 ${data.cookware.get(o.cookwareId)!.name}` : '';
    console.log(`  ${i + 1}. ${items}${extra}`);
  });
}

function shopItems(data: GameData): { kind: 'seasoning' | 'cookware'; id: string; label: string; price: number }[] {
  return [
    ...data.catalog.seasonings.map((c) => ({ kind: 'seasoning' as const, id: c.id, label: `양념 ${c.name} +${c.capacity}회`, price: c.price })),
    ...data.catalog.cookware.map((c) => ({ kind: 'cookware' as const, id: c.id, label: `도구 ${c.name} 내구 ${c.durability}·재료 ${c.capacity}개`, price: c.price })),
  ];
}

function showPantry(state: GameState, data: GameData): void {
  const rows = [...state.pantry].sort((a, b) => a.dDay - b.dDay);
  console.log(`  덱 전체 ${rows.length}장: ${rows.map((p) => `${data.ingredient.get(p.cardId)!.name} ${dDayLabel(p.dDay)}`).join(', ')}`);
}

// 입력 줄을 줄 서기로 받아 둔다. 붙여 넣기·파이프로 여러 줄이 한꺼번에 들어와도 잃지 않게 하려는 것.
function lineReader() {
  const rl = createInterface({ input: stdin });
  const queue: string[] = [];
  const waiting: ((line: string | null) => void)[] = [];
  let closed = false;
  rl.on('line', (line) => (waiting.length ? waiting.shift()!(line) : queue.push(line)));
  rl.on('close', () => {
    closed = true;
    while (waiting.length) waiting.shift()!(null);
  });
  return {
    async question(prompt: string): Promise<string> {
      stdout.write(prompt);
      const line = queue.length ? queue.shift()! : closed ? null : await new Promise<string | null>((r) => waiting.push(r));
      if (line === null) throw new Error('입력 끝');
      if (!stdin.isTTY) stdout.write(line + '\n');
      return line;
    },
    close: () => rl.close(),
  };
}

function parseNumbers(text: string): number[] {
  return text.split(/[\s,]+/).filter(Boolean).map((t) => Number(t) - 1);
}

async function interactive(state: GameState, data: GameData, provider: CommentaryProvider | null): Promise<void> {
  const rl = lineReader();
  try {
    while (phaseOf(state) !== 'finished') {
      if (phaseOf(state) === 'market') {
        showMarket(state, data);
        const a = (await rl.question('바구니 번호(0=건너뛰고 돈 받기, b=가게): ')).trim();
        if (a === 'b') {
          const items = shopItems(data);
          items.forEach((it, i) => console.log(`  ${i + 1}. ${it.label} — ${it.price.toLocaleString()}원`));
          const it = items[Number((await rl.question('살 번호(엔터=나가기): ')).trim()) - 1];
          if (it) {
            try {
              buyFromShop(state, it.kind, it.id, data);
              console.log(`  산 것: ${it.label} · 남은 돈 ${state.money.toLocaleString()}원`);
            } catch (e) {
              console.log(`  ✗ ${(e as Error).message}`);
            }
          }
          continue;
        }
        const n = Number(a);
        if (!Number.isInteger(n) || n < 0 || n > state.marketOffers!.length) continue;
        try {
          chooseOffer(state, n === 0 ? null : n - 1, data);
        } catch (e) {
          console.log(`  ✗ ${(e as Error).message}`);
        }
        continue;
      }
      showState(state, data);
      const cmd = (await rl.question('[c]요리 [h]힌트 [s]끼니 거르기 [q]그만: ')).trim();
      if (cmd === 'q') break;
      if (cmd === 'p') showPantry(state, data);
      else if (cmd === 'h') {
        const best = bestDish(state, data);
        if (best) showDish(best.dish, data);
        else console.log('  냉장고 재료로는 성립하는 요리가 없다. 끼니를 거른다.');
      } else if (cmd === 's') {
        if ((await rl.question('끼니를 거르면 점수·컨디션 벌점이고 클리어할 수 없다. 정말? (y): ')).trim() === 'y') {
          showTurnEnd(state, endTurn(state, data), data);
        }
      } else if (cmd === 'c') {
        const sel: DishSelection = { ingredientUids: [], seasoningIds: [], cookwareId: '' };
        const fridge = statusView(state, data).fridge;
        sel.ingredientUids = parseNumbers(await rl.question('꺼낼 재료 번호(예: 1 3): ')).map((i) => fridge[i]?.uid).filter((u): u is string => Boolean(u));
        showPreview(previewDish(state, sel, data));
        sel.seasoningIds = (await rl.question('양념 글자(예: a c, 없으면 엔터): '))
          .split(/[\s,]+/)
          .filter(Boolean)
          .map((ch) => state.seasonings[ch.charCodeAt(0) - 97]?.id)
          .filter(Boolean);
        showPreview(previewDish(state, sel, data));
        sel.cookwareId = state.cookware[parseNumbers(await rl.question('도구 번호: '))[0]]?.id ?? '';
        const preview = previewDish(state, sel, data);
        showPreview(preview);
        if (!preview.valid) continue;
        if ((await rl.question('이대로 완성할까? (엔터=예, n=다시): ')).trim() === 'n') continue;
        const out = cook(state, sel, data);
        if (!out.ok) {
          out.errors.forEach((e) => console.log(`  ✗ ${e}`));
          continue;
        }
        showDish(out.dish, data);
        if (out.usedUp.length) console.log(`    🔧 ${out.usedUp.join(', ')}`);
        await comment(state, out.dish, data, provider);
        showTurnEnd(state, endTurn(state, data), data);
      }
    }
  } catch (e) {
    if ((e as Error).message !== '입력 끝') throw e;
  } finally {
    rl.close();
  }
}

// 자동 플레이: 장보기는 추천 바구니(냉장고에 모자란 분류를 채우는 것), 요리는 후보 중 가장 점수 높은 조합.
async function autoplay(state: GameState, data: GameData, provider: CommentaryProvider | null): Promise<void> {
  while (phaseOf(state) !== 'finished') {
    if (phaseOf(state) === 'market') {
      showMarket(state, data);
      for (const b of suggestShopping(state, data)) {
        buyFromShop(state, b.kind, b.id, data);
        console.log(`  가게: ${b.kind === 'seasoning' ? data.seasoning.get(b.id)!.name : data.cookware.get(b.id)!.name} 구입 · 남은 돈 ${state.money.toLocaleString()}원`);
      }
      const pick = suggestOffer(state, data);
      console.log(`  → ${pick + 1}번 선택`);
      chooseOffer(state, pick, data);
      continue;
    }
    showState(state, data);
    const best = bestDish(state, data);
    if (best) {
      showPreview(previewDish(state, best.selection, data));
      const out = cook(state, best.selection, data);
      showDish(best.dish, data);
      if (out.ok && out.usedUp.length) console.log(`    🔧 ${out.usedUp.join(', ')}`);
      await comment(state, best.dish, data, provider);
    }
    showTurnEnd(state, endTurn(state, data), data);
  }
}

async function main(): Promise<void> {
  const data = loadGameData();
  const days = Number(arg('days', String(data.rules.session.days)));
  const seed = Number(arg('seed', String(Date.now() % 100000)));
  const { forecast, provider, errors } = await loadForecast(
    { days, startDate: arg('start', todayKst()), latitude: Number(arg('lat', '37.5665')), longitude: Number(arg('lon', '126.978')), seed },
    weatherProviders(),
  );
  console.log(`시드 ${seed} · ${days}일 ${days * data.rules.session.mealsPerDay}끼 · 날씨 출처 ${provider}${errors.length ? ` (실패: ${errors.join('; ')})` : ''}`);
  forecast.forEach((w, i) => console.log(`  Day ${i + 1} ${describeWeather(w)}`));
  console.log(`목표: 7일 뒤 점수 ${data.rules.clear.targetScore} 이상이면 클리어 · 컨디션이 0이 되면 즉시 게임 오버`);

  const state = createGame(data, seed, forecast);
  const ai = aiProvider();
  if (flag('auto')) await autoplay(state, data, ai);
  else await interactive(state, data, ai);

  const o = state.outcome;
  const label = o ? { clear: '클리어', fail: '실패', gameover: '게임 오버' }[o.result] : '중단';
  console.log(`\n■ 결과: ${label}${o?.reasons.length ? ` — ${o.reasons.join(', ')}` : ''}`);
  console.log(
    `  점수 ${state.score} · 컨디션 ${state.condition} · 끼니 ${state.history.length} · 거른 끼니 ${state.history.filter((h) => h.skipped).length}` +
      ` · 폐기 ${state.wasteLog.reduce((n, w) => n + w.cardIds.length, 0)}장`,
  );
  console.log(`  일별 결산: ${state.settlements.map((s) => `D${s.day + 1} ${s.grade}(${s.balanceIndex}) 컨디션 ${s.conditionAfter}`).join(' | ')}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
