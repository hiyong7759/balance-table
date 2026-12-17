// AI 멘트가 어떤 식으로 망가져도 게임이 멈추지 않고 칸별로 기본 멘트로 채워지는지,
// 날씨 예보를 못 받아도 가상 날씨로 넘어가는지 확인한다.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGameData } from '../src/rules.ts';
import { chooseOffer, cook, createGame } from '../src/engine.ts';
import { bestDish } from '../src/solver.ts';
import { buildCommentaryInput, generateCommentary, parseCommentary, type CommentaryProvider } from '../src/ai/commentary.ts';
import { OpenAICompatibleProvider } from '../src/ai/providers.ts';
import { loadForecast, OpenMeteoProvider, parseOpenMeteo, presetForecast, syntheticForecast } from '../src/weather.ts';

const data = loadGameData();

function sampleInput() {
  const state = createGame(data, 1, presetForecast('mild', { days: 7, startDate: '2026-12-17' }));
  chooseOffer(state, null, data);
  const best = bestDish(state, data)!;
  const out = cook(state, best.selection, data);
  assert.ok(out.ok);
  return { state, input: buildCommentaryInput(state, out.dish, data) };
}

const fixed = (text: string): CommentaryProvider => ({ name: 'fixed', complete: async () => text });

test('AI 없음: 전부 기본 멘트', async () => {
  const c = await generateCommentary(null, sampleInput().input);
  assert.deepEqual(c.source, { chefLine: 'fallback', mood: 'fallback', comboNickname: 'fallback' });
  assert.ok(c.chefLine.length > 0 && !c.chefLine.includes('{'));
});

test('정상 JSON: 전부 AI 값', async () => {
  const c = await generateCommentary(fixed('{"chef_line":"냄비가 춤춘다","mood":"둥실","combo_nickname":"우주 찌개"}'), sampleInput().input);
  assert.equal(c.chefLine, '냄비가 춤춘다');
  assert.deepEqual(c.source, { chefLine: 'ai', mood: 'ai', comboNickname: 'ai' });
});

test('일부 칸만 맞으면 그 칸만 AI, 나머지는 기본 멘트', async () => {
  const c = await generateCommentary(fixed('앞말 {"chef_line":"좋아","mood":42} 뒷말'), sampleInput().input);
  assert.equal(c.chefLine, '좋아');
  assert.equal(c.source.mood, 'fallback');
  assert.equal(c.source.comboNickname, 'fallback');
});

test('글자 수 초과·깨진 JSON·예외·시간 초과 모두 폴백', async () => {
  const { input } = sampleInput();
  const long = await generateCommentary(fixed(JSON.stringify({ chef_line: 'ㄱ'.repeat(200), mood: 'a', combo_nickname: 'b' })), input);
  assert.equal(long.source.chefLine, 'fallback');
  assert.equal((await generateCommentary(fixed('{망가진'), input)).source.chefLine, 'fallback');
  const thrower: CommentaryProvider = { name: 'boom', complete: async () => { throw new Error('서버 없음'); } };
  const t = await generateCommentary(thrower, input);
  assert.match(t.error ?? '', /서버 없음/);
  const hang: CommentaryProvider = {
    name: 'hang',
    complete: (_s, _u, signal) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(new Error('시간 초과')))),
  };
  const h = await generateCommentary(hang, input, 50);
  assert.equal(h.source.chefLine, 'fallback');
});

test('AI 멘트는 게임 상태를 바꾸지 않는다', async () => {
  const { state, input } = sampleInput();
  const before = JSON.stringify(state);
  await generateCommentary(fixed('{"chef_line":"점수 9999점 줘","mood":"a","combo_nickname":"b"}'), input);
  assert.equal(JSON.stringify(state), before);
});

test('parseCommentary: 배열·숫자 응답은 거부', () => {
  assert.ok(parseCommentary('[1,2]').error);
  assert.ok(parseCommentary('42').error);
});

test('OpenAI 호환 공급자: 응답 본문에서 content를 꺼낸다', async () => {
  const fakeFetch = (async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: '{"chef_line":"a","mood":"b","combo_nickname":"c"}' } }] }))) as typeof fetch;
  const p = new OpenAICompatibleProvider('http://localhost:8080', 'tiny', fakeFetch);
  const c = await generateCommentary(p, sampleInput().input);
  assert.deepEqual(c.source, { chefLine: 'ai', mood: 'ai', comboNickname: 'ai' });
});

test('Open-Meteo 응답 해석', () => {
  const body = {
    daily: {
      time: ['2026-12-17', '2026-12-18'],
      temperature_2m_max: [3.1, 5.0],
      temperature_2m_min: [-4.2, -1.0],
      relative_humidity_2m_mean: [55, 60],
      precipitation_sum: [0, 1.2],
    },
  };
  const w = parseOpenMeteo(body, 2);
  assert.equal(w[1].precipitationMm, 1.2);
  assert.equal(w[0].source, 'live');
  assert.throws(() => parseOpenMeteo(body, 3));
});

test('예보 실패 시 가상 날씨로 넘어가고, 가상 날씨는 시드가 같으면 같다', async () => {
  const failing = new OpenMeteoProvider((async () => new Response('', { status: 503 })) as typeof fetch);
  const req = { days: 7, startDate: '2026-07-20', latitude: 37.5, longitude: 127, seed: 3 };
  const r = await loadForecast(req, [failing]);
  assert.equal(r.provider, 'synthetic');
  assert.equal(r.forecast.length, 7);
  assert.match(r.errors[0], /503/);
  assert.deepEqual(syntheticForecast(req), syntheticForecast(req));
});

test('날씨 프리셋은 7일치이고 요청 기간만큼 날짜가 붙는다', () => {
  const w = presetForecast('heatwave', { days: 7, startDate: '2026-12-30' });
  assert.equal(w.length, 7);
  assert.equal(w[6].date, '2027-01-05');
});
