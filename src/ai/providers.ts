// 멘트를 만들어 줄 AI 연결 방법들. 실제 소형 모델은 OpenAI 호환 채팅 API(llama.cpp server·Ollama 등
// 로컬 서버가 제공)로 붙이고, 모델이 없을 때와 폴백 시험용 가짜 AI를 함께 둔다.

import type { CommentaryProvider } from './commentary.ts';
import { Rng } from '../rng.ts';

// OpenAI 호환 /v1/chat/completions 로 프롬프트를 보낸다. 주소·모델 이름은 실행할 때 정한다.
export class OpenAICompatibleProvider implements CommentaryProvider {
  name: string;
  constructor(
    private readonly baseUrl: string,
    private readonly model: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.name = `openai-compatible(${model})`;
  }

  async complete(system: string, user: string, signal: AbortSignal): Promise<string> {
    const res = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, '')}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal,
      body: JSON.stringify({
        model: this.model,
        temperature: 1.0,
        max_tokens: 200,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { choices?: { message?: { content?: unknown } }[] };
    const content = body.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('응답에 message.content가 없음');
    return content;
  }
}

// 폴백을 시험하기 위한 가짜 AI. 정상 JSON, 일부 칸 누락, 깨진 JSON, 시간 초과를 섞어 낸다.
export class MockProvider implements CommentaryProvider {
  name = 'mock';
  private rng: Rng;
  constructor(seed = 7) {
    this.rng = new Rng(seed);
  }

  async complete(_system: string, user: string, signal: AbortSignal): Promise<string> {
    const input = JSON.parse(user) as { dish: { name: string } };
    const roll = this.rng.next();
    if (roll < 0.55) {
      return JSON.stringify({
        chef_line: `${input.dish.name}에 오늘의 우주 기운을 한 꼬집 넣었다.`,
        mood: '포크가 노래를 부른다',
        combo_nickname: `${input.dish.name.slice(0, 4)} 대작전`,
      });
    }
    if (roll < 0.7) return `여기 있어요! {"chef_line": "칼질이 리듬을 탔다", "mood": 123}`;
    if (roll < 0.85) return '오늘은 말하기 싫은 주방장입니다';
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('시간 초과')), { once: true });
    });
  }
}
