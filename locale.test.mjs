import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseLanguage, countLabel, initLocale, lang, locale, localLabel, t } from './public/locale.js';

test('explicit language, saved choice, browser preference and fallback are applied in order', () => {
  assert.equal(chooseLanguage('ru', 'en', ['en-US']), 'ru');
  assert.equal(chooseLanguage('', 'en', ['ru-RU']), 'en');
  assert.equal(chooseLanguage('bad', 'bad', ['de-DE', 'RU-ru', 'en']), 'ru');
  assert.equal(chooseLanguage(null, null, ['en-US', 'ru-RU']), 'en');
  assert.equal(chooseLanguage(null, null, ['de-DE']), 'en');
});

function controls(href, storage) {
  const label = { textContent: 'Stores', dataset: { ru: 'Магазины' } };
  const buttons = ['en', 'ru', 'en', 'ru'].map(language => ({
    dataset: { language },
    addEventListener(name, callback) { this[name] = callback; },
    setAttribute(name, value) { this[name] = value; }
  }));
  const location = { href };
  const browser = {
    location,
    history: { replaceState(_state, _title, url) { location.href = url.href; } },
    navigator: { languages: ['ru-RU'] },
    get localStorage() {
      if (!storage) throw new Error('Storage disabled');
      return storage;
    },
    document: {
      documentElement: {},
      querySelectorAll(selector) {
        return ({ '[data-language]': buttons, '[data-ru]': [label] })[selector] || [];
      }
    }
  };
  let changes = 0;
  initLocale(() => changes++, browser);
  return { buttons, label, location, document: browser.document, changes: () => changes };
}

test('both switches stay in sync and preserve campaign, tab and manual preference', () => {
  const saved = new Map();
  const storage = {
    getItem: key => saved.get(key),
    setItem: (key, value) => saved.set(key, value)
  };
  const ui = controls('https://example.test/?utm_source=feed&lang=ru#deals', storage);
  assert.equal(ui.label.textContent, 'Магазины');
  assert.equal(ui.document.documentElement.lang, 'ru-RU');
  assert.deepEqual(ui.buttons.map(b => b['aria-pressed']), ['false', 'true', 'false', 'true']);
  ui.buttons[2].click();
  assert.deepEqual(ui.buttons.map(b => b['aria-pressed']), ['true', 'false', 'true', 'false']);
  assert.equal(ui.document.documentElement.lang, 'en-US');
  assert.equal(ui.label.textContent, 'Stores');
  assert.equal(ui.changes(), 1);
  assert.equal(ui.location.href, 'https://example.test/?utm_source=feed&lang=en#deals');
  controls('https://example.test/', storage);
  assert.equal(lang, 'en');
  assert.equal(locale, 'en-US');
});

test('storage restrictions do not block language changes or affect catalog values', () => {
  const ui = controls('https://example.test/#stores');
  assert.equal(t('Search', 'Поиск'), 'Поиск');
  assert.equal(localLabel('Clothing & Fashion'), 'Одежда и мода');
  assert.equal(localLabel('All customers'), 'Все пользователи');
  assert.equal(localLabel('Brand 24'), 'Brand 24');
  assert.equal(localLabel('ABC-10'), 'ABC-10');
  assert.deepEqual([0, 1, 2, 5, 11, 21, 22, 111].map(n => countLabel(n, 'products')),
    ['0 товаров', '1 товар', '2 товара', '5 товаров', '11 товаров', '21 товар', '22 товара', '111 товаров']);
  assert.equal(countLabel(23, 'codes'), '23 промокода');
  assert.equal(countLabel(101, 'categories'), '101 категория');
  ui.buttons[0].click();
  assert.equal(countLabel(1, 'stores'), '1 store');
  assert.equal(countLabel(1234, 'results'), '1,234 results');
  assert.equal(localLabel('Новые пользователи'), 'New customers');
  assert.equal(ui.location.href, 'https://example.test/#stores');
});
