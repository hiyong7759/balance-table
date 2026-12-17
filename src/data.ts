// data/*.json 규칙 파일을 코드에 묶어 넣는 곳. 파일 시스템 없이 읽으므로 터미널(Node)과 웹 브라우저가
// 같은 룰 엔진·같은 규칙 파일을 그대로 쓴다.

import cards from '../data/cards.json' with { type: 'json' };
import rules from '../data/rules.json' with { type: 'json' };
import weatherPresets from '../data/weather-presets.json' with { type: 'json' };
import fallbackLines from '../data/fallback-lines.json' with { type: 'json' };

export const RAW_DATA = { cards, rules, weatherPresets, fallbackLines } as const;
