// 게임 전체가 주고받는 데이터의 모양. 카드(본재료·양념·가열기구), 다일 날씨, 유통기한, 턴·요리 결과를
// 한곳에 정의해 룰 엔진·AI·화면이 같은 모양을 보게 한다.

export type NutrientKey = 'carb' | 'protein' | 'fat' | 'fiber' | 'vitamin';
export type Nutrition = Record<NutrientKey, number>;
export const NUTRIENT_KEYS: NutrientKey[] = ['carb', 'protein', 'fat', 'fiber', 'vitamin'];

export type IngredientCategory = 'grain' | 'protein' | 'vegetable' | 'fruit';
export type CookMethod = 'stirfry' | 'boil' | 'bake' | 'steam' | 'raw';

// 본재료 카드: 먹으면 사라지고, 유통기한과 날씨 민감도(perishability)가 있다.
export interface IngredientCard {
  id: string;
  name: string;
  category: IngredientCategory;
  tags: string[];
  needsHeat: boolean;
  shelfLifeDays: number;
  perishability: number;
  nutrition: Nutrition;
}

// 양념 카드: 맛 태그로 시너지를 만든다. 용량(넣을 수 있는 횟수)을 다 쓰면 없어진다.
export interface SeasoningCard {
  id: string;
  name: string;
  flavors: string[];
  capacity: number;
  price: number;
}

// 가열기구 카드: 조리법을 정해 요리 성립 여부와 날씨 시너지를 가른다.
// 내구도(쓸 수 있는 횟수)가 0이 되면 망가지고, 용량(한 번에 넣는 본재료 수)이 한 요리의 재료 수 상한이다.
export interface CookwareCard {
  id: string;
  name: string;
  method: CookMethod;
  heat: boolean;
  durability: number;
  capacity: number;
  price: number;
}

// 가진 양념 하나와 남은 용량.
export interface OwnedSeasoning {
  id: string;
  usesLeft: number;
}

// 가진 가열기구 하나와 남은 내구도.
export interface OwnedCookware {
  id: string;
  durabilityLeft: number;
}

export interface CardCatalog {
  ingredients: IngredientCard[];
  seasonings: SeasoningCard[];
  cookware: CookwareCard[];
}

// 덱 안의 본재료 한 장. 같은 재료라도 산 날이 다르면 남은 기한이 다르므로 장마다 따로 센다.
export interface PantryItem {
  uid: string;
  cardId: string;
  dDay: number;
}

// 하루치 날씨. 유통기한 감소와 날씨 시너지 계산의 입력이다.
export interface DayWeather {
  date: string;
  tempMaxC: number;
  tempMinC: number;
  humidityPct: number;
  precipitationMm: number;
  source: 'live' | 'synthetic' | 'fixture';
}

export type FreshnessState = 'fresh' | 'golden' | 'imminent' | 'spoiled';

// 플레이어가 한 요리를 위해 고른 카드.
export interface DishSelection {
  ingredientUids: string[];
  seasoningIds: string[];
  cookwareId: string;
}

// 배수의 종류. 미리보기에서 '날씨 × 신선도 × 맛 시너지 × 식단 흐름'으로 묶어 보여 준다.
export type MultiplierCategory = 'synergy' | 'weather' | 'freshness' | 'variety';

export interface AppliedMultiplier {
  id: string;
  label: string;
  value: number;
  category: MultiplierCategory;
}

export interface NutrientBreakdown {
  totals: Nutrition;
  coverage: Nutrition;
  weights: Nutrition;
  nutrientScore: number;
  balanceBonus: number;
  base: number;
}

// 룰 엔진이 확정한 요리 결과. 점수에 관한 모든 것은 여기서 끝나고 AI는 읽기만 한다.
export interface DishResult {
  recipeId: string | null;
  dishName: string;
  method: CookMethod;
  ingredientIds: string[];
  seasoningIds: string[];
  nutrition: NutrientBreakdown;
  multipliers: AppliedMultiplier[];
  totalMultiplier: number;
  score: number;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

// 아침 장보기에 나오는 장바구니 하나. 테마(특색)가 있고 안의 재료는 겹치지 않는다.
export interface MarketOffer {
  themeId: string;
  themeName: string;
  themeAbout: string;
  ingredients: string[];
  seasoningId?: string;
  cookwareId?: string;
}

// 한 판의 상태. 같은 시드와 같은 선택이면 항상 같은 결과가 나오도록 난수 상태도 들고 있다.
export interface GameState {
  seed: number;
  rngState: number;
  forecast: DayWeather[];
  dayIndex: number;
  mealIndex: number;
  pantry: PantryItem[];
  seasonings: OwnedSeasoning[];
  cookware: OwnedCookware[];
  dishesThisTurn: DishResult[];
  history: MealRecord[];
  score: number;
  wasteLog: { day: number; cardIds: string[]; penalty: number }[];
  marketOffers: MarketOffer[] | null;
  money: number;
  earnings: Earning[];
  nextUid: number;
  finished: boolean;
  condition: number;
  settlements: DailySettlement[];
  freshnessLog: FreshnessLogEntry[];
  outcome: GameOutcome | null;
}

// 하루 마지막 끼니 뒤의 일일 결산. 그날 먹은 영양 균형으로 컨디션과 보너스 점수를 정한다.
export interface DailySettlement {
  day: number;
  totals: Nutrition;
  coverage: Nutrition;
  balanceIndex: number;
  grade: string;
  conditionChange: number;
  bonusScore: number;
  shortfalls: NutrientKey[];
  conditionAfter: number;
  nextWeather: DayWeather | null;
}

// 끼니가 끝날 때마다 재료별로 기한이 얼마나 줄었는지. 테스트·밸런스 확인용 로그.
export interface FreshnessLogEntry {
  day: number;
  meal: number;
  uid: string;
  cardId: string;
  before: number;
  decay: number;
  after: number;
  state: FreshnessState;
}

export interface GameOutcome {
  result: 'clear' | 'fail' | 'gameover';
  reasons: string[];
  finalScore: number;
  finalCondition: number;
}

// 돈을 번 기록. 화면이 '왜 돈이 들어왔는지'를 보여 주는 데 쓴다.
export interface Earning {
  day: number;
  reason: string;
  amount: number;
}

// 끝난 한 끼의 기록. '최근 식단 흐름' 계산과 결과 화면에 쓴다.
export interface MealRecord {
  day: number;
  meal: number;
  dishes: DishResult[];
  skipped: boolean;
  turnScore: number;
}
