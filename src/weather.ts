// 게임 기간(예: 3·5·7일) 만큼의 날씨를 시작할 때 한 번에 가져오는 곳.
// 실제 예보(Open-Meteo)를 먼저 시도하고, 네트워크가 안 되거나 응답이 이상하면 같은 시드로 늘 같은 값이 나오는
// 계절 기반 가상 날씨로 바꿔 게임이 멈추지 않게 한다.

import type { DayWeather } from './types.ts';
import { Rng } from './rng.ts';
import { loadJson } from './rules.ts';

export interface ForecastRequest {
  days: number;
  startDate: string; // YYYY-MM-DD (KST)
  latitude: number;
  longitude: number;
  seed: number;
}

export interface WeatherProvider {
  name: string;
  fetchForecast(req: ForecastRequest): Promise<DayWeather[]>;
}

// Open-Meteo 무료 예보 API(키 불필요, 최대 16일). 일별 최고·최저기온, 평균 습도, 강수량을 받는다.
export class OpenMeteoProvider implements WeatherProvider {
  name = 'open-meteo';
  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 5000,
  ) {}

  async fetchForecast(req: ForecastRequest): Promise<DayWeather[]> {
    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.searchParams.set('latitude', String(req.latitude));
    url.searchParams.set('longitude', String(req.longitude));
    url.searchParams.set('daily', 'temperature_2m_max,temperature_2m_min,relative_humidity_2m_mean,precipitation_sum');
    url.searchParams.set('timezone', 'Asia/Seoul');
    url.searchParams.set('start_date', req.startDate);
    url.searchParams.set('end_date', addDays(req.startDate, req.days - 1));
    const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(this.timeoutMs) });
    if (!res.ok) throw new Error(`open-meteo HTTP ${res.status}`);
    return parseOpenMeteo(await res.json(), req.days);
  }
}

export function parseOpenMeteo(body: unknown, days: number): DayWeather[] {
  const d = (body as { daily?: Record<string, unknown[]> }).daily;
  if (!d || !Array.isArray(d.time)) throw new Error('open-meteo 응답에 daily가 없음');
  const out: DayWeather[] = [];
  for (let i = 0; i < Math.min(days, d.time.length); i++) {
    const tMax = num(d.temperature_2m_max?.[i]);
    const tMin = num(d.temperature_2m_min?.[i]);
    if (tMax === null || tMin === null) throw new Error(`open-meteo ${i}일째 기온 없음`);
    out.push({
      date: String(d.time[i]),
      tempMaxC: tMax,
      tempMinC: tMin,
      humidityPct: num(d.relative_humidity_2m_mean?.[i]) ?? 60,
      precipitationMm: num(d.precipitation_sum?.[i]) ?? 0,
      source: 'live',
    });
  }
  if (out.length < days) throw new Error(`open-meteo가 ${days}일 중 ${out.length}일만 줌`);
  return out;
}

// 서울 월별 평균 최고·최저기온 근사값(기상청 1991~2020 평년값을 기억에 의해 반올림한 값, 재확인 안 함)과
// 월별 평균 습도·비 올 확률(근거 없음, 계절감용). 실제 예보를 못 받을 때만 쓴다.
const MONTHLY = [
  { max: 2, min: -6, hum: 58, rain: 0.15 },
  { max: 5, min: -3, hum: 57, rain: 0.15 },
  { max: 11, min: 2, hum: 58, rain: 0.25 },
  { max: 18, min: 8, hum: 58, rain: 0.3 },
  { max: 23, min: 13, hum: 63, rain: 0.3 },
  { max: 27, min: 18, hum: 70, rain: 0.35 },
  { max: 29, min: 22, hum: 80, rain: 0.55 },
  { max: 30, min: 23, hum: 77, rain: 0.45 },
  { max: 26, min: 18, hum: 70, rain: 0.3 },
  { max: 20, min: 10, hum: 64, rain: 0.2 },
  { max: 12, min: 3, hum: 62, rain: 0.25 },
  { max: 4, min: -3, hum: 60, rain: 0.2 },
];

export class SyntheticWeatherProvider implements WeatherProvider {
  name = 'synthetic';
  async fetchForecast(req: ForecastRequest): Promise<DayWeather[]> {
    return syntheticForecast(req);
  }
}

export function syntheticForecast(req: ForecastRequest): DayWeather[] {
  const rng = new Rng(req.seed ^ 0x9e3779b9);
  const out: DayWeather[] = [];
  for (let i = 0; i < req.days; i++) {
    const date = addDays(req.startDate, i);
    const m = MONTHLY[Number(date.slice(5, 7)) - 1];
    const swing = (rng.next() - 0.5) * 8;
    const rainy = rng.next() < m.rain;
    out.push({
      date,
      tempMaxC: round1(m.max + swing),
      tempMinC: round1(m.min + swing * 0.8),
      humidityPct: Math.round(Math.min(98, m.hum + (rainy ? 15 : 0) + (rng.next() - 0.5) * 10)),
      precipitationMm: rainy ? round1(1 + rng.next() * 20) : 0,
      source: 'synthetic',
    });
  }
  return out;
}

// 예보 제공자를 차례로 시도하고, 모두 실패하면 가상 날씨를 쓴다. 어떤 것을 썼는지와 실패 이유를 함께 돌려준다.
export async function loadForecast(
  req: ForecastRequest,
  providers: WeatherProvider[],
): Promise<{ forecast: DayWeather[]; provider: string; errors: string[] }> {
  const errors: string[] = [];
  for (const p of providers) {
    try {
      const forecast = await p.fetchForecast(req);
      return { forecast, provider: p.name, errors };
    } catch (e) {
      errors.push(`${p.name}: ${(e as Error).message}`);
    }
  }
  return { forecast: syntheticForecast(req), provider: 'synthetic', errors };
}

export function describeWeather(w: DayWeather): string {
  const rain = w.precipitationMm > 0 ? ` 비 ${w.precipitationMm}mm` : ' 맑음/흐림';
  return `${w.date} ${w.tempMinC}~${w.tempMaxC}°C 습도 ${w.humidityPct}%${rain}`;
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function todayKst(): string {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

interface PresetFile {
  presets: Record<string, { about: string; days: Omit<DayWeather, 'date' | 'source'>[] }>;
}

// data/weather-presets.json의 시뮬레이션 날씨(폭염·장마·한파 등)로 같은 조건을 반복 시험할 때 쓴다.
// 프리셋보다 긴 기간을 요청하면 마지막 날 날씨를 반복한다.
export class PresetWeatherProvider implements WeatherProvider {
  name: string;
  constructor(private readonly preset: string) {
    this.name = `preset:${preset}`;
  }
  async fetchForecast(req: ForecastRequest): Promise<DayWeather[]> {
    return presetForecast(this.preset, req);
  }
}

export function presetNames(): string[] {
  return Object.keys(loadJson<PresetFile>('weather-presets.json').presets);
}

export function presetForecast(preset: string, req: Pick<ForecastRequest, 'days' | 'startDate'>): DayWeather[] {
  const p = loadJson<PresetFile>('weather-presets.json').presets[preset];
  if (!p) throw new Error(`없는 날씨 프리셋: ${preset} (있는 것: ${presetNames().join(', ')})`);
  return Array.from({ length: req.days }, (_, i) => ({
    ...p.days[Math.min(i, p.days.length - 1)],
    date: addDays(req.startDate, i),
    source: 'fixture' as const,
  }));
}
