// 웹 브라우저에서 플레이하는 화면. 터미널 프로토타입과 같은 룰 엔진(src/engine.ts 등)을 그대로 불러,
// 아침마다 번 돈으로 가게에서 양념·도구를 사고 특색 있는 장바구니 3개 중 하나를 공짜로 골라 냉장고에 넣으며, 끼니마다 냉장고에서 정해진 개수까지 골라 꺼내 요리한다.
// 카드를 눌러 고르면 확정 전에 예상 점수가 바로 바뀌고, 장보기·일일 결산·결과를 창으로 보여 준다.
// 화면은 상태(게임 + 고른 카드)로부터 매번 다시 그린다. 진행 중인 판은 브라우저에 저장해 새로고침해도 이어진다.

import { loadGameData } from '../rules.ts';
import { buyFromShop, chooseOffer, cook, createGame, currentWeather, endTurn, phaseOf, previewDish, statusView, type TurnSummary } from '../engine.ts';
import { bestDish, suggestOffer } from '../solver.ts';
import { loadForecast, OpenMeteoProvider, PresetWeatherProvider, type WeatherProvider } from '../weather.ts';
import { dDayLabel, freshnessState, FRESHNESS_LABEL } from '../freshness.ts';
import type { DailySettlement, DayWeather, GameState, IngredientCard, MarketOffer } from '../types.ts';
import { NUTRIENT_KEYS } from '../types.ts';

const data = loadGameData();
const R = data.rules;
const LOW = R.economy.lowStock;
// 브라우저 저장 이름. 저장하는 게임 상태의 모양이 바뀌면 숫자를 올려 맞지 않는 저장을 읽지 않게 한다.
const STORE = 'balance-table:v5';
const NUT_LABEL: Record<string, string> = { carb: '탄수화물', protein: '단백질', fat: '지방', fiber: '식이섬유', vitamin: '비타민' };
const METHOD_LABEL: Record<string, string> = { stirfry: '볶기', boil: '끓이기', bake: '굽기', steam: '찌기', raw: '비가열' };
const WEATHER_CHOICES: [string, string][] = [
  ['live', '실제 예보(서울)'],
  ['synthetic', '계절 가상 날씨'],
  ['preset:mild', '프리셋: 무난한 한 주'],
  ['preset:heatwave', '프리셋: 폭염'],
  ['preset:monsoon', '프리셋: 장마'],
  ['preset:coldwave', '프리셋: 한파'],
];

interface LogItem { cls: string; text: string }
// 게임 상태 말고 화면만 쓰는 상태: 고른 카드, 열린 창, 기록.
interface Ui {
  game: GameState | null;
  weatherNote: string;
  sel: { ing: string[]; ses: string[]; cw: string };
  dialog: null | 'settlement' | 'end';
  settlement: DailySettlement | null;
  confirmSkip: boolean;
  log: LogItem[];
  setup: { weather: string; seed: string };
  busy: boolean;
}

const ui: Ui = {
  game: null,
  weatherNote: '',
  sel: { ing: [], ses: [], cw: '' },
  dialog: null,
  settlement: null,
  confirmSkip: false,
  log: [],
  setup: { weather: 'live', seed: String(Math.floor(Math.random() * 100000)) },
  busy: false,
};

const app = document.getElementById('app')!;

function esc(v: unknown): string {
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ── 저장: 새로고침·새 버전에도 판이 이어지게 브라우저에 둔다(없거나 막혀도 그냥 진행).
type Saved = Pick<Ui, 'game' | 'weatherNote' | 'log' | 'setup' | 'dialog' | 'settlement'>;
function snapshot(): Saved {
  return { game: ui.game, weatherNote: ui.weatherNote, log: ui.log, setup: ui.setup, dialog: ui.dialog, settlement: ui.settlement };
}
function save(): void {
  try {
    localStorage.setItem(STORE, JSON.stringify(snapshot()));
  } catch {
    /* 저장 안 되는 브라우저는 저장 없이 진행 */
  }
}
function restore(saved: Partial<Saved> | null | undefined): void {
  if (!saved || !saved.game) return;
  Object.assign(ui, saved);
}

// ── 재료 그림: 분류별 모양에 재료 고유색. 그림 하나로 무엇인지 알아보게 한다.
const COLOR: Record<string, [string, string]> = {
  rice: ['#f4f1ea', '#c9c1b2'], noodle: ['#f3dc9a', '#c9a64e'], bread: ['#e7b36a', '#a8702c'], potato: ['#d9b27a', '#9c7442'],
  chicken: ['#f2c8a0', '#c98a58'], pork: ['#f0a3a0', '#c0605c'], egg: ['#fff7e0', '#f2b705'], tofu: ['#fbfaf4', '#cfcab8'],
  salmon: ['#ff9a6b', '#d9663a'], shrimp: ['#ff8a6e', '#d6523a'],
  cabbage: ['#cfe8a8', '#7ea84a'], spinach: ['#4f9a3f', '#2c6a23'], onion: ['#e9c7d9', '#a86b8c'], tomato: ['#e84a35', '#a82618'],
  carrot: ['#f28a2e', '#b85a10'], mushroom: ['#c9a27a', '#7d5a3a'], kimchi: ['#e2563a', '#a8321c'],
  apple: ['#d9362b', '#8f1d14'], banana: ['#f6d743', '#b89a12'],
};

function icon(card: IngredientCard): string {
  const [fill, edge] = COLOR[card.id] ?? ['#ccc', '#888'];
  const shadow = '<ellipse cx="32" cy="58" rx="20" ry="3.5" fill="#000" opacity=".12"/>';
  let body = '';
  if (card.category === 'grain') {
    body = `<path d="M10 30h44a22 22 0 0 1-44 0z" fill="#fff" stroke="#b9b2a6" stroke-width="2"/>
      <path d="M14 30c2-10 34-10 36 0z" fill="${fill}" stroke="${edge}" stroke-width="2"/>
      <path d="M18 34h28" stroke="#d8d2c6" stroke-width="2"/>`;
  } else if (card.category === 'protein') {
    body = `<path d="M14 40c-4-14 8-26 22-24s20 14 14 26-32 12-36-2z" fill="${fill}" stroke="${edge}" stroke-width="2.5"/>
      <path d="M22 30c6-6 16-6 22 0" stroke="#fff" stroke-width="3" fill="none" opacity=".7" stroke-linecap="round"/>`;
  } else if (card.category === 'vegetable') {
    body = `<path d="M32 54C14 46 12 22 32 10c20 12 18 36 0 44z" fill="${fill}" stroke="${edge}" stroke-width="2.5"/>
      <path d="M32 54V18M32 40l-8-8M32 32l8-8" stroke="${edge}" stroke-width="2" fill="none" stroke-linecap="round"/>`;
  } else {
    body = `<circle cx="32" cy="36" r="18" fill="${fill}" stroke="${edge}" stroke-width="2.5"/>
      <path d="M32 18c0-5 2-8 5-10" stroke="#6b4a2a" stroke-width="2.5" fill="none" stroke-linecap="round"/>
      <path d="M34 14c6-4 12-2 12 2-5 3-9 2-12-2z" fill="#5a9a3a"/>
      <circle cx="25" cy="30" r="4" fill="#fff" opacity=".45"/>`;
  }
  return `<svg viewBox="0 0 64 64" aria-hidden="true">${shadow}${body}</svg>`;
}

function weatherIcon(w: DayWeather): string {
  if (w.precipitationMm > 0) {
    return `<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M9 18a6 6 0 0 1 2-11 8 8 0 0 1 14 3 4 4 0 0 1-1 8z" fill="#cfd8dc" stroke="#78909c"/>
      <path d="M11 22l-2 5M17 22l-2 5M23 22l-2 5" stroke="#2f7fd6" stroke-width="2" stroke-linecap="round"/></svg>`;
  }
  if (w.tempMaxC <= 5) {
    return `<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 4v24M6 10l20 12M26 10L6 22" stroke="#5aa9e6" stroke-width="2.5" stroke-linecap="round"/></svg>`;
  }
  const c = w.tempMaxC >= 28 ? '#ff7a1a' : '#f2b705';
  return `<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="7" fill="${c}"/>
    <path d="M16 3v4M16 25v4M3 16h4M25 16h4M7 7l3 3M22 22l3 3M7 25l3-3M22 10l3-3" stroke="${c}" stroke-width="2.5" stroke-linecap="round"/></svg>`;
}

function miniIng(id: string): string {
  const c = data.ingredient.get(id)!;
  return `<span class="mini">${icon(c)}${esc(c.name)}</span>`;
}

// ── 화면 조각들
function header(g: GameState): string {
  const v = statusView(g, data);
  const cPct = (v.condition / v.maxCondition) * 100;
  const sPct = Math.min(100, (v.score / v.targetScore) * 100);
  const days = g.forecast
    .map((w, i) => {
      const cls = i === g.dayIndex && !g.finished ? 'now' : i < g.dayIndex ? 'past' : '';
      return `<div class="day ${cls}"><b>Day ${i + 1}</b>${weatherIcon(w)}${Math.round(w.tempMinC)}~${Math.round(w.tempMaxC)}°<br>${w.humidityPct}%</div>`;
    })
    .join('');
  return `<header class="band"><div class="top">
      <div><h1>밸런스 테이블</h1><div class="prog">${esc(g.finished ? '판 종료' : v.phase === 'market' ? `Day ${v.day} / ${v.totalDays} - 장보기` : v.progress)}</div></div>
      <div class="meters">
        <div class="meter"><small>컨디션</small> <b>${v.condition}</b><small> / ${v.maxCondition}</small><div class="bar"><i style="width:${cPct}%"></i></div></div>
        <div class="meter" style="flex:0 1 auto"><small>가진 돈</small> <b>${g.money.toLocaleString()}</b><small>원</small></div>
        <div class="meter"><small>점수</small> <b>${v.score}</b><small> / 목표 ${v.targetScore}</small><div class="bar"><i style="width:${sPct}%"></i></div></div>
      </div></div>
      <div class="week">${days}</div></header>`;
}

// 냉장고 전체를 기한 짧은 순으로 보여 주고, 한 끼에 꺼낼 수 있는 개수까지 눌러 고르게 한다.
function fridgeSection(g: GameState): string {
  const v = statusView(g, data);
  const full = ui.sel.ing.length >= v.takeOutLimit;
  const cards = v.fridge
    .map((h) => {
      const card = data.ingredient.get(h.cardId)!;
      const on = ui.sel.ing.includes(h.uid);
      const badge = h.golden
        ? `<span class="tag gold">${h.dDayLabel} 골든타임 ×${R.freshness.goldenMultiplier}</span>`
        : h.warning
          ? `<span class="tag warn">${h.dDayLabel} 임박</span>`
          : `<span class="tag">${h.dDayLabel}</span>`;
      const nut = NUTRIENT_KEYS.map((k) => `<i style="height:${Math.max(8, (card.nutrition[k] / 4) * 100)}%" title="${NUT_LABEL[k]} ${card.nutrition[k]}"></i>`).join('');
      return `<button class="card ${on ? 'on' : ''} ${h.golden ? 'golden' : ''} ${full && !on ? 'off' : ''}" data-act="ing" data-id="${esc(h.uid)}" aria-pressed="${on}">
        ${icon(card)}<span class="nm">${esc(card.name)}</span>${badge}${card.needsHeat ? '<span class="tag">익혀야 함</span>' : ''}
        <span class="nut" aria-label="영양">${nut}</span></button>`;
    })
    .join('');
  return `<section class="sec"><h2>냉장고 ${v.fridge.length}칸 · 꺼낸 재료 ${ui.sel.ing.length}/${v.takeOutLimit}</h2>
    <p class="hint">기한 짧은 순 · 한 끼에 ${v.takeOutLimit}개까지 골라 꺼내고, 꺼낸 재료로 요리한다(도구 용량까지 들어간다) · 오늘 날씨 ${esc(describeDay(currentWeather(g)))}</p>
    <div class="hand">${cards || '<p>냉장고가 비었다.</p>'}</div></section>`;
}

function toolsSection(g: GameState): string {
  const ses = g.seasonings
    .map((o) => {
      const c = data.seasoning.get(o.id)!;
      const on = ui.sel.ses.includes(o.id);
      return `<button class="chip ${on ? 'on' : ''} ${o.usesLeft <= LOW.seasoningUses ? 'low' : ''}" data-act="ses" data-id="${esc(o.id)}" aria-pressed="${on}">${esc(c.name)} <small>${o.usesLeft}회</small></button>`;
    })
    .join('');
  const cw = g.cookware
    .map((o) => {
      const c = data.cookware.get(o.id)!;
      const on = ui.sel.cw === o.id;
      return `<button class="chip ${on ? 'on' : ''} ${o.durabilityLeft <= LOW.cookwareDurability ? 'low' : ''}" data-act="cw" data-id="${esc(o.id)}" aria-pressed="${on}">${esc(c.name)} <small>${METHOD_LABEL[c.method]} · 재료 ${c.capacity}개 · 내구 ${o.durabilityLeft}</small></button>`;
    })
    .join('');
  return `<section class="sec"><h2>양념</h2><p class="hint">숫자는 남은 횟수, 0이 되면 사라진다</p><div class="chips">${ses || '<p>양념이 다 떨어졌다.</p>'}</div></section>
    <section class="sec"><h2>가열기구</h2><p class="hint">하나 고르기 · 내구도 0이면 망가진다</p><div class="chips">${cw || '<p>쓸 도구가 없다.</p>'}</div></section>`;
}

function counter(g: GameState): string {
  const sel = { ingredientUids: ui.sel.ing, seasoningIds: ui.sel.ses, cookwareId: ui.sel.cw };
  const has = ui.sel.ing.length > 0;
  const p = has ? previewDish(g, sel, data) : null;
  const f = p?.factors ?? { synergy: 1, weather: 1, freshness: 1, variety: 1 };
  const row = (label: string, val: number, cls = '') => {
    const w = Math.max(4, Math.min(100, (val / 4) * 100));
    return `<div class="factor"><span>${label}</span><span class="fb"><i class="${cls}" style="width:${w}%"></i></span><b>×${val}</b></div>`;
  };
  const base = p?.base ?? 0;
  const mults = (p?.multipliers ?? []).map((m) => `<span class="tag ${m.category === 'freshness' && m.value > 1 ? 'gold' : m.value < 1 ? 'warn' : ''}">${esc(m.label)} ×${m.value}</span>`).join('');
  const errs = (p?.errors ?? []).map((e) => `<li>${esc(e)}</li>`).join('');
  return `<aside class="counter"><h2>조리대</h2>
    <div class="score"><span class="num">${p ? p.expectedScore : '—'}</span><span>예상 점수</span></div>
    <div class="dish">${p?.dishName ? esc(p.dishName) : has ? '조합 중…' : '재료를 골라 보자'}</div>
    <div class="factors">
      <div class="factor"><span>영양 기본</span><span class="fb"><i style="width:${Math.min(100, base)}%"></i></span><b>${base}</b></div>
      ${row('날씨', f.weather)}${row('신선도', f.freshness, 'g')}${row('맛 시너지', f.synergy)}${f.variety !== 1 ? row('식단 흐름', f.variety) : ''}
      <div class="factor"><span><b>최종 배수</b></span><span></span><b>×${p?.totalMultiplier ?? 1}</b></div>
    </div>
    <div class="mults">${mults}</div><ul class="errs">${errs}</ul>
    <div class="btns">
      <button class="btn main" data-act="cook" ${p?.valid ? '' : 'disabled'}>요리 완성</button>
      <button class="btn" data-act="hint">추천 조합 담기</button>
      <button class="btn" data-act="clear">비우기</button>
      <button class="btn danger" data-act="skip">${ui.confirmSkip ? `정말 거르기 (점수 ${R.session.skipPenalty}, 컨디션 ${R.condition.skipMealDamage})` : '끼니 거르기'}</button>
    </div></aside>`;
}

function lowerSection(g: GameState, withFridge = true): string {
  const pantry = [...g.pantry]
    .sort((a, b) => a.dDay - b.dDay)
    .map((p) => {
      const st = freshnessState(p.dDay, R.freshness);
      const c = data.ingredient.get(p.cardId)!;
      return `<span class="tag ${st === 'golden' ? 'gold' : st === 'imminent' ? 'warn' : ''}">${esc(c.name)} ${dDayLabel(p.dDay)}</span>`;
    })
    .join('');
  const log = ui.log.map((l) => `<li class="${l.cls}">${esc(l.text)}</li>`).join('');
  const fridge = withFridge ? `<section class="sec"><h2>냉장고 ${g.pantry.length}칸</h2><p class="hint">유통기한 짧은 순 · 오늘 날씨: ${esc(describeDay(currentWeather(g)))}</p><div class="pantry">${pantry}</div></section>` : '';
  return `${fridge}
    <section class="sec"><h2>기록</h2><ul class="log">${log || '<li>아직 기록이 없다.</li>'}</ul></section>`;
}

function describeDay(w: DayWeather): string {
  return `${w.tempMinC}~${w.tempMaxC}°C, 습도 ${w.humidityPct}%${w.precipitationMm > 0 ? `, 비 ${w.precipitationMm}mm` : ''}`;
}

function offerHtml(o: MarketOffer, i: number, recommended: boolean): string {
  const extra = o.seasoningId
    ? `<span class="tag gold">양념 ${esc(data.seasoning.get(o.seasoningId)!.name)} +${data.seasoning.get(o.seasoningId)!.capacity}회</span>`
    : o.cookwareId
      ? `<span class="tag gold">도구 ${esc(data.cookware.get(o.cookwareId)!.name)} (내구 ${data.cookware.get(o.cookwareId)!.durability})</span>`
      : '';
  return `<button class="offer" data-act="offer" data-id="${i}">
    <span class="row"><b>${esc(o.themeName)}</b>${recommended ? '<span class="tag gold">추천</span>' : ''}<small class="about">${esc(o.themeAbout)}</small></span>
    <span class="row">${o.ingredients.map(miniIng).join('')}</span>${extra ? `<span class="row">${extra}</span>` : ''}</button>`;
}

// 장보기 판단에 필요한 현황(냉장고 분류별 개수, 곧 상할 재료)과 가게(번 돈으로 양념·도구 사기).
function statusPanel(g: GameState): string {
  const e = R.economy;
  const cats: [string, string][] = [['grain', '곡물'], ['protein', '단백질'], ['vegetable', '채소'], ['fruit', '과일']];
  const max = Math.max(6, ...cats.map(([c]) => g.pantry.filter((p) => data.ingredient.get(p.cardId)!.category === c).length));
  const rows = cats
    .map(([c, l]) => {
      const n = g.pantry.filter((p) => data.ingredient.get(p.cardId)!.category === c).length;
      return `<div class="factor"><span>${l}</span><span class="fb"><i class="g" style="width:${(n / max) * 100}%"></i></span><b>${n}</b></div>`;
    })
    .join('');
  const soon = [...g.pantry]
    .filter((p) => freshnessState(p.dDay, R.freshness) !== 'fresh')
    .sort((a, b) => a.dDay - b.dDay)
    .map((p) => `<span class="tag ${freshnessState(p.dDay, R.freshness) === 'golden' ? 'gold' : 'warn'}">${esc(data.ingredient.get(p.cardId)!.name)} ${dDayLabel(p.dDay)}</span>`)
    .join('');
  const shopRow = (kind: 'seasoning' | 'cookware', id: string, name: string, have: string, low: boolean, price: number) =>
    `<div class="shop"><span>${esc(name)} <small class="${low ? 'neg' : ''}">${have}</small></span><button class="buy" data-act="buy" data-id="${kind}:${esc(id)}" ${price > g.money ? 'disabled' : ''}>${price.toLocaleString()}원</button></div>`;
  const ses = data.catalog.seasonings
    .map((c) => {
      const o = g.seasonings.find((x) => x.id === c.id);
      return shopRow('seasoning', c.id, c.name, o ? `${o.usesLeft}회 남음` : '없음', !o || o.usesLeft <= LOW.seasoningUses, c.price);
    })
    .join('');
  const cw = data.catalog.cookware
    .map((c) => {
      const o = g.cookware.find((x) => x.id === c.id);
      return shopRow('cookware', c.id, c.name, o ? `내구 ${o.durabilityLeft}` : '없음', !!o && o.durabilityLeft <= LOW.cookwareDurability, c.price);
    })
    .join('');
  const grades = Object.entries(e.gradeRewards).filter(([, v]) => v > 0).map(([k, v]) => `${k} +${v.toLocaleString()}`).join(', ');
  return `<aside class="status">
    <h3>가진 돈</h3>
    <p class="money"><b class="num">${g.money.toLocaleString()}</b>원</p>
    <p class="hint">버는 법: 골든타임 재료 1개당 +${e.goldenIngredientReward} · 세 끼 다 먹고 버린 재료 없는 하루 +${e.noWasteDayReward.toLocaleString()} · 결산 ${grades}</p>
    <h3>냉장고 ${g.pantry.length}칸</h3><div class="cov">${rows}</div>
    ${soon ? `<p class="hint">곧 상함</p><div class="chips tight">${soon}</div>` : ''}
    <h3>가게 · 양념</h3><div class="shopl">${ses}</div>
    <h3>가게 · 가열기구</h3><p class="hint">가진 도구를 사면 새것이 된다</p><div class="shopl">${cw}</div>
  </aside>`;
}

function marketDialog(g: GameState): string {
  const w = currentWeather(g);
  const rec = suggestOffer(g, data);
  return `<div class="ov"><div class="dlg wide" role="dialog" aria-modal="true" aria-labelledby="mt">
    <h2 id="mt">Day ${g.dayIndex + 1} 아침 장보기</h2>
    <p class="lead">특색이 다른 장바구니 중 하나를 공짜로 골라 냉장고에 넣는다. 번 돈은 가게에서 양념·도구에 쓴다(바구니 고르기 전에). 오늘 날씨 ${esc(describeDay(w))}.</p>
    <div class="mk"><div><div class="offers">${g.marketOffers!.map((o, i) => offerHtml(o, i, i === rec)).join('')}</div>
</div>
    ${statusPanel(g)}</div></div></div>`;
}

function settlementDialog(s: DailySettlement): string {
  const cov = NUTRIENT_KEYS.map((k) => {
    const pct = Math.round(s.coverage[k] * 100);
    return `<div class="factor"><span>${NUT_LABEL[k]}</span><span class="fb"><i class="${pct < 40 ? '' : 'g'}" style="width:${Math.min(100, pct / 1.5)}%"></i></span><b>${pct}%</b></div>`;
  }).join('');
  const sign = (n: number) => (n > 0 ? `+${n}` : String(n));
  return `<div class="ov"><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="st">
    <h2 id="st">Day ${s.day + 1} 결산 · ${esc(s.grade)}</h2>
    <p class="lead">하루 동안 먹은 영양을 하루 목표와 비교했다. 균형 지수 ${s.balanceIndex}${s.shortfalls.length ? ` · 크게 모자람: ${s.shortfalls.map((k) => NUT_LABEL[k]).join(', ')}` : ''}</p>
    <div class="cov">${cov}</div>
    <p><b class="num big">${sign(s.conditionChange)}</b> 컨디션 → ${s.conditionAfter} &nbsp; <b class="num" style="font-size:28px">${sign(s.bonusScore)}</b> 보너스 점수</p>
    ${s.nextWeather ? `<p>내일 날씨: ${esc(describeDay(s.nextWeather))}</p>` : ''}
    <div class="btns"><button class="btn main" data-act="close">${s.nextWeather ? '다음 날로' : '결과 보기'}</button></div></div></div>`;
}

function endDialog(g: GameState): string {
  const o = g.outcome!;
  const title = { clear: '클리어!', fail: '아쉽게 실패', gameover: '게임 오버' }[o.result];
  const waste = g.wasteLog.reduce((n, w) => n + w.cardIds.length, 0);
  const days = g.settlements.map((s) => `<span class="tag">Day ${s.day + 1} ${esc(s.grade)}</span>`).join('');
  return `<div class="ov"><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="et">
    <h2 id="et">${title}</h2>
    <p class="lead">${o.reasons.length ? esc(o.reasons.join(' · ')) : `목표 ${R.clear.targetScore}점을 넘겼다.`}</p>
    <p><b class="num big">${o.finalScore}</b> 점 &nbsp; 컨디션 ${o.finalCondition} · 끼니 ${g.history.length} · 거른 끼니 ${g.history.filter((h) => h.skipped).length} · 폐기 ${waste}장</p>
    <div class="chips" style="margin-bottom:14px">${days}</div>
    <div class="btns"><button class="btn main" data-act="new">새 판 시작</button><button class="btn" data-act="close">판 돌아보기</button></div></div></div>`;
}

function setupScreen(): string {
  const opts = WEATHER_CHOICES.map(([v, l]) => `<option value="${v}" ${ui.setup.weather === v ? 'selected' : ''}>${l}</option>`).join('');
  return `<header class="band"><div class="top"><div><h1>밸런스 테이블</h1><div class="prog">7일 · 21끼 요리 덱 빌딩</div></div></div></header>
    <main class="band"><div>
      <h2>한 판 규칙</h2>
      <ul class="rules">
        <li>매일 아침 특색이 다른 장바구니 3개 중 하나를 공짜로 골라 냉장고에 넣는다.</li>
        <li>돈은 골든타임 재료를 쓰거나, 세 끼 다 먹고 재료를 안 버린 하루, 좋은 결산 등급으로 번다. 번 돈은 아침 가게에서 양념·도구를 사는 데 쓴다.</li>
        <li>끼니마다 냉장고에서 재료를 ${R.session.takeOutLimit}개까지 골라 꺼내고, 양념과 가열기구 하나로 요리 1개를 완성한다.</li>
        <li>점수 = 영양 기본 점수 × 날씨 × 신선도 × 맛 시너지 × 식단 흐름.</li>
        <li>유통기한은 끼니마다 날씨만큼 줄어든다. D-1 골든타임 재료는 장당 ×${R.freshness.goldenMultiplier}, D-0은 감점, 기한이 지나면 버려지고 벌점.</li>
        <li>양념은 쓸 때마다 횟수가 줄고, 도구는 내구도가 닳는다. 장바구니에 붙어 오는 양념·도구로 채운다.</li>
        <li>저녁 뒤 일일 결산에서 하루 영양 균형으로 컨디션이 오르내린다. 컨디션 0이면 즉시 게임 오버.</li>
        <li>7일 뒤 ${R.clear.targetScore}점 이상이면 클리어.</li>
      </ul></div>
      <div class="counter"><h2>새 판</h2>
        <form class="form" id="setup">
          <label for="w">날씨<select id="w">${opts}</select></label>
          <label for="seed">시드(같으면 같은 패·장바구니)<input id="seed" inputmode="numeric" value="${esc(ui.setup.seed)}"></label>
          <button class="btn main" type="submit" ${ui.busy ? 'disabled' : ''}>${ui.busy ? '날씨 불러오는 중…' : '시작'}</button>
        </form>
        <p class="hint" style="color:var(--mute);font-size:14px">실제 예보를 못 받으면 계절 가상 날씨로 시작한다.</p>
      </div></main>`;
}

function render(): void {
  const g = ui.game;
  if (!g) {
    app.innerHTML = setupScreen();
    return;
  }
  const phase = phaseOf(g);
  let dialog = '';
  if (ui.dialog === 'settlement' && ui.settlement) dialog = settlementDialog(ui.settlement);
  else if (ui.dialog === 'end' && g.outcome) dialog = endDialog(g);
  else if (phase === 'market') dialog = marketDialog(g);
  const body =
    phase === 'cooking'
      ? `<div>${fridgeSection(g)}${toolsSection(g)}${lowerSection(g, false)}</div><div>${counter(g)}</div>`
      : `<div>${lowerSection(g)}</div><div>${g.finished ? `<aside class="counter"><h2>판 종료</h2><p>${esc(ui.weatherNote)}</p><div class="btns"><button class="btn main" data-act="new">새 판 시작</button><button class="btn" data-act="result">결과 다시 보기</button></div></aside>` : ''}</div>`;
  // 같은 창을 다시 그릴 때(가게에서 여러 번 사기 등)는 창 스크롤을 그대로 두고, 새 창이 열릴 때만 첫 버튼에 초점을 준다.
  const key = ui.dialog ?? (phase === 'market' ? `market-${g.dayIndex}` : '');
  const keepScroll = key && key === lastDialogKey ? app.querySelector('.ov')?.scrollTop ?? 0 : null;
  app.innerHTML = `${header(g)}<main class="band">${body}</main><footer>${esc(ui.weatherNote)} · 시드 ${g.seed}</footer>${dialog}`;
  const ov = app.querySelector('.ov');
  if (ov && keepScroll !== null) ov.scrollTop = keepScroll;
  else app.querySelector<HTMLElement>('.dlg button')?.focus({ preventScroll: true });
  lastDialogKey = key;
}
let lastDialogKey = '';

function pushLog(cls: string, text: string): void {
  ui.log.unshift({ cls, text });
  ui.log = ui.log.slice(0, 60);
}

function mealName(day: number, meal: number): string {
  return `Day ${day + 1} ${R.session.mealNames[meal]}`;
}

function afterTurn(s: TurnSummary, earnedFrom: number): void {
  const g = ui.game!;
  for (const e of g.earnings.slice(earnedFrom)) pushLog('money', `+${e.amount.toLocaleString()}원 · ${e.reason}`);
  if (s.skipped) pushLog('bad', `${mealName(s.day, s.meal)} 끼니를 걸렀다 (${s.turnScore}점)`);
  if (s.spoiled.length) pushLog('bad', `폐기: ${s.spoiled.map((id) => data.ingredient.get(id)!.name).join(', ')} (${s.wastePenalty}점)`);
  if (s.settlement) {
    const st = s.settlement;
    pushLog('settle', `Day ${st.day + 1} 결산: ${st.grade} · 컨디션 ${st.conditionChange >= 0 ? '+' : ''}${st.conditionChange} → ${st.conditionAfter} · 보너스 ${st.bonusScore}점`);
    ui.settlement = st;
    ui.dialog = 'settlement';
  } else if (g.finished) {
    ui.dialog = 'end';
  }
  ui.sel = { ing: [], ses: [], cw: '' };
  ui.confirmSkip = false;
}

function act(kind: string, id: string): void {
  const g = ui.game;
  if (kind === 'new') {
    ui.game = null;
    ui.dialog = null;
    ui.settlement = null;
    ui.log = [];
    ui.setup.seed = String(Math.floor(Math.random() * 100000));
    return;
  }
  if (!g) return;
  if (kind === 'close') {
    if (ui.dialog === 'settlement' && g.finished) ui.dialog = 'end';
    else ui.dialog = null;
    return;
  }
  if (kind === 'result') {
    ui.dialog = 'end';
    return;
  }
  if (kind === 'offer') {
    const i = Number(id);
    const name = g.marketOffers![i].themeName;
    chooseOffer(g, i, data);
    pushLog('', `Day ${g.dayIndex + 1} ${name} 받음`);
    return;
  }
  if (kind === 'buy') {
    const [k, cid] = id.split(':') as ['seasoning' | 'cookware', string];
    buyFromShop(g, k, cid, data);
    const c = k === 'seasoning' ? data.seasoning.get(cid)! : data.cookware.get(cid)!;
    pushLog('', `가게: ${c.name} ${c.price.toLocaleString()}원 · 남은 돈 ${g.money.toLocaleString()}원`);
    return;
  }
  if (kind !== 'skip') ui.confirmSkip = false;
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  if (kind === 'ing') {
    if (!ui.sel.ing.includes(id) && ui.sel.ing.length >= R.session.takeOutLimit) return; // 꺼내기 한도
    ui.sel.ing = toggle(ui.sel.ing, id);
  }
  else if (kind === 'ses') ui.sel.ses = toggle(ui.sel.ses, id);
  else if (kind === 'cw') ui.sel.cw = ui.sel.cw === id ? '' : id;
  else if (kind === 'clear') ui.sel = { ing: [], ses: [], cw: '' };
  else if (kind === 'hint') {
    const best = bestDish(g, data);
    if (best) ui.sel = { ing: best.selection.ingredientUids, ses: best.selection.seasoningIds, cw: best.selection.cookwareId };
    else pushLog('bad', '냉장고 재료로는 만들 수 있는 요리가 없다. 끼니를 거른다.');
  }
  const earned0 = g.earnings.length;
  if (kind === 'skip') {
    if (!ui.confirmSkip) {
      ui.confirmSkip = true;
      return;
    }
    afterTurn(endTurn(g, data), earned0);
  } else if (kind === 'cook') {
    const day = g.dayIndex;
    const meal = g.mealIndex;
    const out = cook(g, { ingredientUids: ui.sel.ing, seasoningIds: ui.sel.ses, cookwareId: ui.sel.cw }, data);
    if (!out.ok) {
      pushLog('bad', out.errors.join(' / '));
      return;
    }
    const d = out.dish;
    pushLog('', `${mealName(day, meal)} ${d.dishName} ${d.score}점 (영양 ${d.nutrition.base} × ${d.totalMultiplier})${out.usedUp.length ? ` · ${out.usedUp.join(', ')}` : ''}`);
    afterTurn(endTurn(g, data), earned0);
  }
}

app.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!el || (el as HTMLButtonElement).disabled) return;
  try {
    act(el.dataset.act!, el.dataset.id ?? '');
  } catch (err) {
    pushLog('bad', (err as Error).message);
  }
  save();
  render();
});

app.addEventListener('change', (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id === 'w') ui.setup.weather = t.value;
  if (t.id === 'seed') ui.setup.seed = t.value;
});

app.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (ui.busy) return;
  ui.setup.weather = (document.getElementById('w') as HTMLSelectElement).value;
  ui.setup.seed = (document.getElementById('seed') as HTMLInputElement).value;
  const seed = Number.parseInt(ui.setup.seed, 10) || 1;
  const w = ui.setup.weather;
  const providers: WeatherProvider[] = w === 'live' ? [new OpenMeteoProvider()] : w.startsWith('preset:') ? [new PresetWeatherProvider(w.slice(7))] : [];
  ui.busy = true;
  render();
  const r = await loadForecast({ days: R.session.days, startDate: localToday(), latitude: 37.5665, longitude: 126.978, seed }, providers);
  ui.busy = false;
  const label = r.provider === 'open-meteo' ? '실제 예보(Open-Meteo, 서울)' : r.provider === 'synthetic' ? '계절 가상 날씨' : WEATHER_CHOICES.find(([v]) => v === r.provider)?.[1] ?? r.provider;
  ui.weatherNote = `날씨: ${label}${w === 'live' && r.provider !== 'open-meteo' ? ' (실제 예보 연결 실패)' : ''}`;
  ui.game = createGame(data, seed, r.forecast);
  ui.log = [];
  pushLog('', `새 판 시작 · ${ui.weatherNote}`);
  save();
  render();
});

const hot = (window as unknown as { claude?: { hot?: { snapshot(fn: () => unknown): void; ready?(fn: (d: unknown) => void): void; data?: unknown } } }).claude?.hot;
hot?.snapshot(() => snapshot());
function start(d: unknown): void {
  let saved = d as Partial<Saved> | null;
  if (!saved?.game) {
    try {
      saved = JSON.parse(localStorage.getItem(STORE) ?? 'null');
    } catch {
      saved = null;
    }
  }
  try {
    restore(saved);
    if (ui.game) statusView(ui.game, data);
  } catch {
    ui.game = null;
  }
  render();
}
if (hot?.ready) hot.ready(start);
else start(hot?.data ?? null);
