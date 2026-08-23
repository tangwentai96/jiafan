export type Category = "全部" | "肉菜" | "素菜" | "鱼虾" | "汤羹" | "主食";

export type Ingredient = {
  name: string;
  amount: string;
};

export type Dish = {
  id: string;
  name: string;
  category: Exclude<Category, "全部">;
  emoji: string;
  accent: string;
  photo?: string;
  minutes: number;
  difficulty: "简单" | "家常" | "拿手菜";
  tags: string[];
  ingredients: Ingredient[];
  steps: string[];
  note: string;
  updatedAt: string;
  deletedAt?: string;
};

export type OrderSubmission = {
  id: string;
  deviceId: string;
  member: string;
  dishIds: string[];
  note: string;
  createdAt: string;
  updatedAt?: string;
  status?: "submitted";
};

export type MealRound = {
  id: string;
  title: string;
  date: string;
  status: "choosing" | "confirmed";
  /** Device that created this round and is allowed to make the final call. */
  collectorDeviceId?: string;
  localDishIds: string[];
  /** Draft note kept only on the current device until the user submits. */
  localNote?: string;
  submissions: OrderSubmission[];
  /** Set after the collector has manually adjusted the suggested menu. */
  menuEdited?: boolean;
  finalDishIds: string[];
  note: string;
  updatedAt: string;
};

export type AppState = {
  schemaVersion: 1;
  householdId: string;
  householdName: string;
  deviceId: string;
  memberName: string;
  dishes: Dish[];
  currentRound: MealRound;
  history: MealRound[];
  revision: number;
  updatedAt: string;
};

export type SyncReport = {
  added: number;
  updated: number;
  deleted: number;
  conflicts: number;
};

export const categories: Category[] = [
  "全部",
  "肉菜",
  "素菜",
  "鱼虾",
  "汤羹",
  "主食",
];

const seedUpdatedAt = "2026-08-04T08:00:00.000Z";

export const seedDishes: Dish[] = [
  {
    id: "dish-hongshaorou",
    name: "红烧肉",
    category: "肉菜",
    emoji: "🥩",
    accent: "#b94732",
    minutes: 70,
    difficulty: "拿手菜",
    tags: ["下饭", "周末", "偏甜"],
    ingredients: [
      { name: "五花肉", amount: "500 克" },
      { name: "冰糖", amount: "20 克" },
      { name: "生抽", amount: "2 勺" },
      { name: "老抽", amount: "1 勺" },
      { name: "姜、八角", amount: "适量" },
    ],
    steps: [
      "五花肉切成约 3 厘米方块，冷水下锅焯水，捞出沥干。",
      "小火把冰糖炒成琥珀色，放入五花肉翻炒均匀。",
      "加入姜片、八角、生抽和老抽，倒入没过肉的热水。",
      "小火炖 50 分钟，最后开大火收汁，尝味后再补盐。",
    ],
    note: "家里喜欢偏甜口，最后十分钟再放盐，肉更软。",
    updatedAt: seedUpdatedAt,
  },
  {
    id: "dish-tomato-egg",
    name: "番茄炒蛋",
    category: "素菜",
    emoji: "🍅",
    accent: "#e7653a",
    minutes: 15,
    difficulty: "简单",
    tags: ["快手", "下饭", "孩子爱吃"],
    ingredients: [
      { name: "番茄", amount: "2 个" },
      { name: "鸡蛋", amount: "3 个" },
      { name: "糖", amount: "半勺" },
      { name: "盐、葱花", amount: "适量" },
    ],
    steps: [
      "鸡蛋加一小撮盐打散，番茄切块。",
      "热锅多放一点油，把鸡蛋炒至刚凝固后盛出。",
      "原锅炒软番茄，加糖和少量盐炒出汁。",
      "倒回鸡蛋快速翻匀，撒葱花出锅。",
    ],
    note: "番茄要炒出汁，鸡蛋回锅后不要炒太久。",
    updatedAt: seedUpdatedAt,
  },
  {
    id: "dish-steamed-fish",
    name: "清蒸鲈鱼",
    category: "鱼虾",
    emoji: "🐟",
    accent: "#3f8b80",
    minutes: 25,
    difficulty: "家常",
    tags: ["清淡", "宴客", "高蛋白"],
    ingredients: [
      { name: "鲈鱼", amount: "1 条（约 600 克）" },
      { name: "姜、葱", amount: "适量" },
      { name: "蒸鱼豉油", amount: "2 勺" },
      { name: "食用油", amount: "1 勺" },
    ],
    steps: [
      "鲈鱼清理干净，在鱼身两侧划两刀，垫上姜片。",
      "水开后上锅，大火蒸 8 分钟，关火焖 2 分钟。",
      "倒掉盘中腥水，取出旧姜片，铺上新的葱姜丝。",
      "淋蒸鱼豉油，再浇一勺烧热的油。",
    ],
    note: "鱼超过 700 克时多蒸 1—2 分钟，不要一开始就放豉油。",
    updatedAt: seedUpdatedAt,
  },
  {
    id: "dish-cola-wings",
    name: "可乐鸡翅",
    category: "肉菜",
    emoji: "🍗",
    accent: "#8f5237",
    minutes: 35,
    difficulty: "家常",
    tags: ["孩子爱吃", "偏甜", "下饭"],
    ingredients: [
      { name: "鸡中翅", amount: "10 个" },
      { name: "可乐", amount: "330 毫升" },
      { name: "生抽", amount: "2 勺" },
      { name: "姜", amount: "3 片" },
    ],
    steps: [
      "鸡翅两面划刀，冷水下锅焯水后擦干。",
      "平底锅少油，把鸡翅两面煎至微黄。",
      "加入姜片、生抽和可乐，中小火焖 20 分钟。",
      "开大火收至汤汁浓稠，不需要另外加糖。",
    ],
    note: "最后收汁要守在锅边，含糖汤汁很容易焦。",
    updatedAt: seedUpdatedAt,
  },
  {
    id: "dish-broccoli",
    name: "蒜蓉西兰花",
    category: "素菜",
    emoji: "🥦",
    accent: "#5f9853",
    minutes: 12,
    difficulty: "简单",
    tags: ["快手", "清淡", "少油"],
    ingredients: [
      { name: "西兰花", amount: "1 颗" },
      { name: "蒜", amount: "4 瓣" },
      { name: "盐、蚝油", amount: "适量" },
    ],
    steps: [
      "西兰花切小朵，用淡盐水浸泡后洗净。",
      "沸水中加少许盐和油，焯西兰花约 1 分钟。",
      "热锅少油炒香蒜末，倒入西兰花快速翻炒。",
      "加少量盐和蚝油，翻匀立即出锅。",
    ],
    note: "焯水不要超过 90 秒，颜色和口感最好。",
    updatedAt: seedUpdatedAt,
  },
  {
    id: "dish-egg-soup",
    name: "紫菜蛋花汤",
    category: "汤羹",
    emoji: "🥣",
    accent: "#6d7289",
    minutes: 10,
    difficulty: "简单",
    tags: ["快手", "清淡", "搭配汤"],
    ingredients: [
      { name: "紫菜", amount: "1 小把" },
      { name: "鸡蛋", amount: "1 个" },
      { name: "虾皮", amount: "少许" },
      { name: "香油、盐", amount: "适量" },
    ],
    steps: [
      "紫菜撕小块，鸡蛋充分打散。",
      "锅中水烧开，放入紫菜和虾皮煮 1 分钟。",
      "保持微沸，沿锅边缓慢淋入蛋液。",
      "蛋花凝固后关火，加盐和几滴香油。",
    ],
    note: "蛋液下锅后不要马上搅，等浮起来再轻推。",
    updatedAt: seedUpdatedAt,
  },
  {
    id: "dish-beef-potato",
    name: "土豆炖牛腩",
    category: "肉菜",
    emoji: "🍲",
    accent: "#a36c3e",
    minutes: 95,
    difficulty: "拿手菜",
    tags: ["炖菜", "周末", "下饭"],
    ingredients: [
      { name: "牛腩", amount: "500 克" },
      { name: "土豆", amount: "2 个" },
      { name: "番茄", amount: "1 个" },
      { name: "葱姜、香叶", amount: "适量" },
    ],
    steps: [
      "牛腩切块冷水焯水，洗净浮沫。",
      "炒香葱姜，下牛腩和番茄翻炒，加生抽调色。",
      "加入热水和香叶，小火炖约 60 分钟。",
      "加入土豆再炖 20 分钟，最后加盐并收浓汤汁。",
    ],
    note: "土豆不要放太早，留一点汤拌饭最好吃。",
    updatedAt: seedUpdatedAt,
  },
  {
    id: "dish-cucumber",
    name: "凉拌黄瓜",
    category: "素菜",
    emoji: "🥒",
    accent: "#4a9169",
    minutes: 8,
    difficulty: "简单",
    tags: ["凉菜", "快手", "解腻"],
    ingredients: [
      { name: "黄瓜", amount: "2 根" },
      { name: "蒜", amount: "3 瓣" },
      { name: "生抽、香醋", amount: "各 1 勺" },
      { name: "糖、香油", amount: "少许" },
    ],
    steps: [
      "黄瓜拍裂切段，加一小撮盐腌 5 分钟。",
      "蒜切末，与生抽、香醋、糖和香油调成料汁。",
      "倒掉黄瓜析出的水，拌入料汁即可。",
    ],
    note: "吃辣时可以加半勺辣椒油。",
    updatedAt: seedUpdatedAt,
  },
  {
    id: "dish-fried-rice",
    name: "家常蛋炒饭",
    category: "主食",
    emoji: "🍚",
    accent: "#cc9d42",
    minutes: 15,
    difficulty: "简单",
    tags: ["快手", "剩饭变身", "一锅出"],
    ingredients: [
      { name: "隔夜米饭", amount: "2 碗" },
      { name: "鸡蛋", amount: "2 个" },
      { name: "胡萝卜、青豆", amount: "适量" },
      { name: "葱花、盐", amount: "适量" },
    ],
    steps: [
      "米饭提前拨散，鸡蛋打散，配菜切小粒。",
      "热锅炒熟鸡蛋并快速划散，盛出备用。",
      "原锅炒香配菜，倒入米饭大火翻炒至粒粒分开。",
      "倒回鸡蛋，加盐和葱花快速翻匀。",
    ],
    note: "米饭偏硬一点更容易炒散，全程用大火。",
    updatedAt: seedUpdatedAt,
  },
];

function makeId(prefix: string) {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function createId(prefix: string) {
  return makeId(prefix);
}

export function createInitialState(): AppState {
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const deviceId = makeId("device");
  return {
    schemaVersion: 1,
    householdId: makeId("home"),
    householdName: "咱家",
    deviceId,
    memberName: "我",
    dishes: seedDishes.map((dish) => ({ ...dish })),
    currentRound: {
      id: makeId("meal"),
      title: "今天晚餐",
      date: today,
      status: "choosing",
      collectorDeviceId: deviceId,
      localDishIds: [],
      localNote: "",
      submissions: [],
      menuEdited: false,
      finalDishIds: [],
      note: "",
      updatedAt: now,
    },
    history: [],
    revision: 1,
    updatedAt: now,
  };
}

export function activeDishes(state: AppState) {
  return state.dishes.filter((dish) => !dish.deletedAt);
}
