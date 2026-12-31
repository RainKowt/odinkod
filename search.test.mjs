import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesOffer, selectProducts, selectPromos } from './public/catalog.js';

const ids = items => items.map(item => item.id);
const products = [
  { id: 'cream', title: 'Face Cream • Skin Care', merchant: 'Alibaba', category: 'Beauty', price: 20, oldPrice: 25 },
  { id: 'mask', title: 'Hair mask', merchant: 'Alibaba', category: 'Beauty', price: 8 },
  { id: 'tee', title: 'Women’s Black Cotton T-Shirt', merchant: 'Style', category: 'Clothing & Fashion', price: 30 },
  { id: 'sneakers', title: "Men's black sneakers", merchant: 'Style', category: 'Clothing & Fashion', price: 70 },
  { id: 'ears', title: 'Wireless Bluetooth Earbuds', merchant: 'Café Plus', category: 'Electronics', price: 60 },
];

test('English titles match Russian, English and mixed queries across fields', () => {
  for (const [query, expected] of [
    ['Крем для лица', 'cream'], ['уход за кожей', 'cream'], ['косметика Али-Баба cream', 'cream'],
    ['МАСКА / для волос!', 'mask'], ['чёрная хлопковая футболка', 'tee'], ['t–shirt, WOMENS', 'tee'],
    ['men black', 'sneakers'], ['мужская обувь', 'sneakers'], ['bluetooth наушники café', 'ears'],
    ['беспроводные наушники', 'ears'], ['headphones CAFE', 'ears'], ['электроника', 'ears'],
    ['наушн', 'ears'], ['для воло', 'mask'], ['shirt', 'tee'],
  ]) assert.deepEqual(ids(selectProducts(products, { query })), [expected], query);
  assert.deepEqual(selectProducts(products, { query: 'маска для ногтей' }), []);
  assert.deepEqual(selectProducts(products, { query: ' , — ! ' }), selectProducts(products));
});

test('literal phrases and words rank above synonyms and terms, retaining reordered and partial matches', () => {
  const items = [
    { id: 'details', title: 'Beauty kit', terms: 'Includes face cream' },
    { id: 'translated', title: 'Крем для лица' },
    { id: 'reordered', title: 'Cream for Face' },
    { id: 'literal', title: 'Face Cream' },
  ];
  assert.deepEqual(ids(selectProducts(items, { query: 'face cream' })), ['literal', 'reordered', 'translated', 'details']);
  assert.equal(ids(selectProducts(items, { query: 'крем для лица' }))[0], 'translated');
  assert.deepEqual(ids(selectProducts(products, { query: 'wirel' })), ['ears']);
  assert.equal(matchesOffer({ title: 'Smart watch' }, 'умные часы'), true);
  assert.equal(matchesOffer({ title: 'Classic watch' }, 'smartwatch'), false);
  assert.equal(matchesOffer({ title: 'Serum 50ml' }, 'сыворотка 50 мл'), true);
  assert.equal(matchesOffer({ title: 'Serum 150ml' }, 'сыворотка 50 мл'), false);
});

test('search preserves product filters, explicit sorts and original order in the input', () => {
  const query = 'косметика';
  assert.deepEqual(ids(selectProducts(products, { query, sort: 'price-low' })), ['mask', 'cream']);
  assert.deepEqual(ids(selectProducts(products, { query, sale: true, min: 20, max: 20, merchant: 'Alibaba', currency: 'USD' })), ['cream']);
  assert.deepEqual(ids(selectProducts(products, { query, saved: true, favorites: ['mask', 'tee'] })), ['mask']);
  assert.deepEqual(selectProducts(products, { query, category: 'Electronics' }), []);
  assert.deepEqual(ids(products), ['cream', 'mask', 'tee', 'sneakers', 'ears']);
});

test('stores match names and categories without a title, including after a feed update', () => {
  const store = { merchant: 'Hide Expert VPN', category: 'Online Services' };
  assert.equal(matchesOffer(store, 'впн — онлайн услуги'), true);
  assert.equal(matchesOffer(store, 'HIDEEXPERTVPN'), true);
  assert.equal(matchesOffer(store, 'хайд эксперт'), true);
  assert.equal(matchesOffer(store, 'красота'), false);
  store.category = 'Beauty';
  assert.equal(matchesOffer(store, 'красота'), true);
  assert.equal(matchesOffer(store, 'услуги'), false);
});

const offers = [
  { id: 'missing', merchant: 'Other', title: 'Free shipping', verifiedAt: '2026-03-10', category: 'Shopping' },
  { id: 'late', merchant: 'Hide Expert VPN', title: '10% off any plan', discount: '10%', audience: 'New customers',
    category: 'Online Services', validUntil: '2027-08-12', verifiedAt: '2026-09-04' },
  { id: 'invalid', title: 'Подарок', terms: 'Бесплатная доставка', category: 'Shopping', validUntil: 'unknown' },
  { id: 'early', merchant: 'Яндекс Еда', title: 'Скидка на первый заказ', code: 'DEMO-YAFOOD',
    category: 'Еда', validUntil: '2026-12-31', verifiedAt: '2026-01-30' },
];

test('promos match visible metadata, audience, terms, English or Russian queries and codes if provided', () => {
  for (const query of ['скидка на ВПН 10%', 'подписка для новых клиентов', 'промокод впн']) {
    assert.deepEqual(ids(selectPromos(offers, { query })), ['late'], query);
  }
  assert.deepEqual(ids(selectPromos(offers, { query: 'first order yandex' })), ['early']);
  assert.deepEqual(ids(selectPromos(offers, { query: 'demoyafood' })), ['early']);
  assert.deepEqual(ids(selectPromos(offers, { query: 'free shipping' })), ['missing', 'invalid']);
  assert.deepEqual(ids(selectPromos(offers, { query: 'скидка', category: 'Online Services' })), ['late']);
  assert.deepEqual(selectPromos(offers, { query: '100%' }), []);
});

test('promos sort by soonest expiry or latest verification, with invalid or missing dates last', () => {
  assert.deepEqual(ids(selectPromos(offers, { sort: 'expiry' })), ['early', 'late', 'missing', 'invalid']);
  assert.deepEqual(ids(selectPromos(offers, { sort: 'newest' })), ['late', 'missing', 'early', 'invalid']);
  assert.deepEqual(ids(selectPromos(offers, { query: 'скидка', sort: 'expiry' })), ['early', 'late']);
  assert.deepEqual(ids(selectPromos(offers)), ['missing', 'late', 'invalid', 'early']);
});

test('search covers the entire 3,000-item catalog, including refreshed items', () => {
  const catalog = Array.from({ length: 3000 }, (_, id) => ({ ...products[id % products.length], id }));
  const query = 'наушники';
  assert.equal(selectProducts(catalog, { query }).length, 600);
  catalog.at(-1).title = 'Red phone case';
  assert.equal(selectProducts(catalog, { query }).length, 599);
  assert.deepEqual(ids(selectProducts(catalog, { query: 'красный чехол для телефона' })), [2999]);
});
