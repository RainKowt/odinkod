export const normalize = value => String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Expand only whole words. Keep the original spelling so literal matches can
// outrank translations, and "men" does not match the end of "women".
const vocabulary = [
  // Categories and shops
  'clothing clothes apparel fashion одежда одежду одежды мода',
  'beauty cosmetics cosmetic красота косметика косметику косметики',
  'personal личная личной', 'care уход ухода гигиена',
  'accessories accessory аксессуары аксессуар', 'electronics electronic техника технику техники электроника',
  'home living дом дома домашний', 'garden сад сада садовый', 'patio патио дача дачи',
  'tools tool инструмент инструменты', 'diy ремонт ремонта',
  'sport sports спорт спорта спортивный спортивные', 'outdoor outdoors туризм отдыха',
  'toys toy игрушки игрушка', 'games game игры игра', 'pet pets животные животных питомцы зоотовары',
  'automotive auto car cars авто автомобиль автомобиля машины',
  'jewelry jewellery украшения бижутерия ювелирные', 'other прочее другие', 'products goods товары товаров',
  'online онлайн', 'service services сервис сервисы услуги', 'vpn впн впээн впиэн',
  'travel trips путешествия поездки', 'food еда еды', 'groceries продукты продуктов',
  'taxi такси', 'marketplace marketplaces маркетплейс маркетплейсы',
  'books book книги книга', 'health здоровье', 'education образование', 'entertainment развлечения',
  'alibaba алибаба', 'aliexpress алиэкспресс алиэкспрес', 'amazon амазон', 'ozon озон',
  'wildberries вайлдберриз вб wb', 'yandex яндекс', 'lamoda ламода', 'hide хайд', 'expert эксперт',
  'apple эппл эпл', 'samsung самсунг', 'xiaomi сяоми ксиаоми', 'nike найк', 'adidas адидас',

  // Clothing and accessories
  'women womens woman female ladies женский женская женское женские женских женщин',
  'men mens man male мужской мужская мужское мужские мужских мужчин',
  'child children kids kid детский детская детское детские детям детей', 'baby babies малыш малышей',
  'dress dresses платье платья', 'skirt skirts юбка юбки', 'blouse blouses блуза блузка блузки',
  'shirt shirts рубашка рубашки', 'tshirt tshirts tee футболка футболки футболку',
  'jacket jackets куртка куртки', 'blazer blazers пиджак пиджаки жакет', 'coat coats пальто',
  'jeans denim джинсы джинсовый джинсовая', 'trousers pants брюки штаны', 'shorts шорты',
  'cardigan cardigans кардиган', 'sweater sweaters pullover свитер джемпер',
  'hoodie hoodies sweatshirt sweatshirts худи толстовка свитшот', 'leggings леггинсы лосины',
  'swimwear swimsuit bikini купальник купальники бикини', 'socks носки', 'hat hats шапка шляпа',
  'shoe shoes footwear обувь обуви туфли', 'sneaker sneakers trainers кроссовки кеды',
  'boot boots сапоги ботинки', 'sandal sandals сандалии босоножки',
  'bag bags handbag handbags purse сумка сумки', 'backpack backpacks рюкзак рюкзаки',
  'wallet wallets кошелек', 'sunglasses glasses очки', 'belt belts ремень',
  'ring rings кольцо кольца', 'earrings earring серьги', 'necklace necklaces ожерелье цепочка',
  'bracelet bracelets браслет браслеты', 'watch watches часы часов',

  // Beauty and personal care
  'hair волосы волос волосами', 'wig wigs парик парики', 'braids braid косы косички',
  'extensions extension наращивание наращивания', 'shampoo shampoos шампунь шампуни',
  'conditioner кондиционер бальзам', 'comb combs расческа', 'brush brushes щетка кисть кисти щетки',
  'skin кожа кожи кожей', 'face facial лицо лица лице', 'body тело тела', 'hand hands руки рук',
  'cream creams крем кремы крема', 'mask masks маска маски маску', 'serum serums сыворотка сыворотки',
  'moisturizing moisturizer hydrating увлажнение увлажняющий увлажняющая', 'oil oils масло масла',
  'acne акне прыщи прыщей', 'makeup макияж макияжа', 'lipstick lipsticks помада помады',
  'lip lips губ губы', 'eye eyes глаз глаза', 'eyeshadow тени', 'mascara тушь', 'powder пудра',
  'eyebrow eyebrows brow brows брови бровей', 'eyelash eyelashes lash lashes ресницы ресниц',
  'nail nails ногти ногтей', 'polish лак лаки', 'manicure маникюр маникюра', 'gel gels гель гели',
  'perfume perfumes fragrance духи парфюм', 'mirror mirrors зеркало зеркала', 'razor razors бритва',
  'sanitizer антисептик санитайзер', 'toothpaste паста', 'teeth tooth dental зубы зубов зубная',

  // Electronics, home and leisure
  'phone phones smartphone smartphones mobile телефон телефоны телефона смартфон смартфоны смартфона',
  'iphone айфон айфона айфоны', 'laptop laptops notebook ноутбук ноутбуки ноутбука лэптоп',
  'tablet tablets планшет планшеты', 'headphones headphone earphones earbuds headset наушники гарнитура',
  'wireless беспроводной беспроводная беспроводные', 'bluetooth блютуз блютус', 'usb юсб',
  'charger chargers charging зарядка зарядное зарядные зарядки зарядный', 'cable cables кабель кабели провод',
  'case cases cover чехол чехлы', 'camera cameras камера фотоаппарат', 'speaker speakers колонка колонки',
  'keyboard keyboards клавиатура', 'mouse мышка мышь', 'computer pc компьютер пк', 'tv телевизор телевизоры',
  'smart смарт умный умные', 'electric электрический электрическая',
  'portable портативный портативная', 'led светодиодная светодиодный',
  'kitchen кухня кухни кухонный кухонная', 'furniture мебель', 'decor декор', 'storage хранение хранения',
  'chair chairs стул стулья кресло', 'sofa couch диван', 'table tables desk стол столы',
  'lamp lamps лампа лампы светильник', 'desk настольная настольный', 'office офис офиса офисный офисное',
  'pillow pillows подушка подушки', 'blanket blankets одеяло плед', 'bedding белье постельное',
  'drill drills дрель шуруповерт', 'dog dogs собака собак', 'cat cats кошка кошек кот котов',
  'bike bicycle cycling велосипед велосипеды', 'fitness фитнес', 'yoga йога йоги', 'camping кемпинг',
  'doll dolls кукла куклы', 'puzzle puzzles пазл пазлы',

  // Attributes and promotion terms
  'black черный черная черное черные', 'white белый белая белое белые',
  'blue синий синяя синее синие голубой голубая голубое голубые', 'red красный красная красное красные',
  'green зеленый зеленая зеленое зеленые', 'pink розовый розовая розовое розовые',
  'yellow желтый желтая желтое желтые', 'grey gray серый серая серое серые',
  'gold золотой золотая золото', 'silver серебро серебряный серебряная',
  'cotton хлопок хлопка хлопковая хлопковый', 'linen лен льна льняная льняной',
  'leather кожаный кожаная кожаные', 'silk шелк шелковая', 'natural натуральный натуральная натуральные',
  'waterproof водостойкий водостойкая', 'long длинный длинные длинное', 'short короткий короткие короткое',
  'kit set набор комплект', 'summer лето летний летняя летнее летние', 'winter зима зимняя зимние зимний',
  'ml мл', 'g г гр', 'kg кг', 'cm см', 'mm мм',
  'discount discounts off sale sales save скидка скидки скидку распродажа', 'promo coupon coupons купон купоны промокод промокоды',
  'shipping delivery доставка доставку доставки', 'free бесплатно бесплатная бесплатной',
  'first первый первую первого', 'order orders purchase заказ заказа покупка покупку',
  'customer customers user users клиент клиенты клиентов пользователи пользователей',
  'new новый новая новые новых', 'plan plans subscription subscriptions тариф тарифы план подписка подписку',
  'hotel hotels отель отеля отели', 'booking бронирование', 'month месяц', 'course courses курс курсы',
];

const aliases = new Map();
function addAliases(word, alternatives) {
  if (!aliases.has(word)) aliases.set(word, new Set());
  for (const alias of alternatives) if (alias !== word) aliases.get(word).add(alias);
}
for (const group of vocabulary) {
  const words = normalize(group).split(' ');
  for (const word of words) addAliases(word, words);
}
// One-way expansion lets a generic query like "watch" include smartwatches.
for (const [generic, specific] of [
  ['watch', 'smartwatch smartwatches'], ['smart', 'smartwatch smartwatches'],
  ['skin', 'skincare'], ['care', 'skincare'], ['usb', 'usbc'],
  ['phone', 'iphone айфон'], ['shoe', 'sneaker sneakers trainers boots sandals loafers'],
]) {
  const alternatives = normalize(specific).split(' ');
  for (const word of [generic, ...aliases.get(generic)]) addAliases(word, alternatives);
}
for (const word of ['shirt', 'shirts']) addAliases(word, ['tshirt', 'tshirts']);
for (const word of ['smartwatch', 'smartwatches']) {
  addAliases(word, ['smartwatch', 'smartwatches', 'smart watch', 'smart watches', 'умные часы']);
}
addAliases('skincare', ['skin care', normalize('уход за кожей')]);

const clean = value => normalize(value)
  .replace(/['’‘]/g, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  .replace(/(\d)(?=(?:ml|g|kg|cm|mm|мл|г|гр|кг|см|мм)(?: |$))/g, '$1 ')
  .replace(/\b(t shirts?|make up|wi fi|usb c)\b/g, pair => pair.replace(' ', ''))
  .replace(/(^| )али баба(?= |$)/g, '$1алибаба');
const connectors = new Set('for of the and with on in to для и в на из от по с к за'.split(' '));
let lastQuery;

function queryToken(word) {
  let alternatives = aliases.get(word);
  // Look up partially typed Russian words once per query, outside the item loop.
  if (!alternatives && /^[а-я]{3,}$/.test(word)) {
    alternatives = new Set();
    for (const [candidate, related] of aliases) {
      if (!candidate.startsWith(word)) continue;
      alternatives.add(candidate);
      for (const alias of related) alternatives.add(alias);
    }
  }
  return {
    word, exact: ` ${word} `,
    related: Array.from(alternatives || [], alias => ` ${alias} `),
    partial: !aliases.has(word) && !/^\d+$/.test(word),
  };
}

function parseQuery(value) {
  if (lastQuery && lastQuery.value === value) return lastQuery;
  const phrase = clean(value);
  const words = [...new Set(phrase.split(' ').filter(Boolean))];
  const keywords = words.filter(word => !connectors.has(word));
  const tokens = (keywords.length ? keywords : words).map(queryToken);
  lastQuery = { value, phrase: ` ${phrase} `, tokens };
  return lastQuery;
}

// Index each live object once, invalidating the entry if searchable fields change.
// Padding allows whole-word checks without repeated tokenization inside a sort.
const index = new WeakMap();
const fields = ['title', 'merchant', 'category', 'terms', 'audience', 'discount', 'code'];
const padded = value => ` ${clean(value)} `;
function documentFor(item) {
  const cached = index.get(item);
  if (cached && fields.every(key => cached[key] === item[key])) return cached.document;
  const document = {
    title: padded(item.title), merchant: padded(item.merchant), code: padded(item.code),
    category: padded(item.category),
    details: padded([item.terms !== item.title ? item.terms : '', item.audience, item.discount,
      item.code || item.audience ? 'coupon' : ''].join(' ')),
  };
  document.compact = ` ${document.merchant.replaceAll(' ', '')} ${document.code.replaceAll(' ', '')} `;
  const entry = { document };
  for (const key of fields) entry[key] = item[key];
  index.set(item, entry);
  return document;
}

function strength(text, token) {
  if (text.includes(token.exact)) return 4;
  for (const alias of token.related) if (text.includes(alias)) return 3;
  if (token.partial && text.includes(token.word)) return 1;
  return 0;
}

function score(item, { tokens, phrase }) {
  if (!tokens.length) return 1;
  const doc = documentFor(item);
  let total = 0;
  for (const token of tokens) {
    const points = Math.max(
      strength(doc.title, token) * 5, strength(doc.merchant, token) * 4,
      strength(doc.category, token) * 2, strength(doc.details, token),
      doc.code.includes(token.exact) || doc.compact.includes(token.exact) ? 20 : 0,
    );
    if (!points) return 0;
    total += points;
  }
  if (doc.title === phrase || doc.code === phrase || doc.merchant === phrase) return total + 50;
  return total + (doc.title.includes(phrase) ? 8 : 0);
}

export function matchesOffer(item, query = '') {
  return score(item, parseQuery(query)) > 0;
}

export function balanced(items) {
  const buckets = new Map();
  for (const item of items) {
    const key = `${item.category}|${item.merchant}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  }
  const groups = [...buckets.values()], result = [];
  for (let i = 0; groups.some(group => i < group.length); i++) {
    for (const group of groups) if (group[i]) result.push(group[i]);
  }
  return result;
}

function search(items, query, sort, diversify = false) {
  const parsed = parseQuery(query);
  const scores = new Map();
  let matches = items;
  if (parsed.tokens.length) {
    matches = items.filter(item => {
      const points = score(item, parsed);
      if (points && sort === 'relevance') scores.set(item, points);
      return points > 0;
    });
  }
  if (sort === 'relevance') {
    if (diversify) matches = balanced(matches);
    if (scores.size) matches.sort((a, b) => scores.get(b) - scores.get(a));
  }
  return matches;
}

export function selectPromos(items, { query = '', category = 'All', sort = 'relevance' } = {}) {
  const results = search(items.filter(item => category === 'All' || item.category === category), query, sort);
  if (sort === 'expiry' || sort === 'newest') {
    const dates = new Map();
    for (const item of results) {
      const time = sort === 'expiry' ? Date.parse(item.validUntil) : -Date.parse(item.verifiedAt);
      dates.set(item, Number.isFinite(time) ? time : Infinity);
    }
    results.sort((a, b) => dates.get(a) - dates.get(b));
  }
  return results;
}

export function selectProducts(items, { query = '', category = 'All', merchant = 'All', min = '', max = '', sale = false, saved = false, favorites = [], sort = 'relevance', currency = 'All' } = {}) {
  const filtered = items.filter(p =>
    (category === 'All' || p.category === category) && (merchant === 'All' || p.merchant === merchant)
    && (min === '' || p.price >= Number(min)) && (max === '' || p.price <= Number(max))
    && (!sale || p.oldPrice > p.price) && (!saved || favorites.includes(p.id))
    && (currency === 'All' || (p.currency || 'USD') === currency));
  const results = search(filtered, query, sort, true);
  if (sort === 'price-low') return results.sort((a, b) => (a.currency || 'USD').localeCompare(b.currency || 'USD') || a.price - b.price);
  if (sort === 'price-high') return results.sort((a, b) => (a.currency || 'USD').localeCompare(b.currency || 'USD') || b.price - a.price);
  if (sort === 'discount') return results.sort((a, b) => saving(b) - saving(a));
  if (sort === 'newest') return results.sort((a, b) => (Date.parse(b.firstSeenAt) || 0) - (Date.parse(a.firstSeenAt) || 0));
  return results;
}

const saving = p => p.oldPrice > p.price ? 1 - p.price / p.oldPrice : 0;
