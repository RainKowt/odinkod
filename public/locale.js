// Language changes the interface only. Product identifiers, merchants, prices,
// offer terms and promo codes always come from the original catalog.
const storageKey = 'onecode-language';
const supported = value => value === 'en' || value === 'ru';

export function chooseLanguage(link, saved, preferences = []) {
  if (supported(link)) return link;
  if (supported(saved)) return saved;
  for (const tag of preferences) {
    const language = String(tag).toLowerCase().split('-')[0];
    if (supported(language)) return language;
  }
  return 'en';
}

export let lang = 'en';
export let locale = 'en-US';
export const t = (english, russian) => lang === 'ru' ? russian : english;

export function initLocale(onChange, browser = window) {
  const { location, document, navigator, history } = browser;
  const url = new URL(location.href);
  let saved;
  try { saved = browser.localStorage.getItem(storageKey); } catch {}
  const preferences = navigator.languages?.length ? navigator.languages : [navigator.language];
  const buttons = document.querySelectorAll('[data-language]');
  // Capture the English labels once. Only leaf elements have data-ru so
  // switching never replaces the controls, their values or event handlers.
  const renderLabels = [];
  for (const [key, attribute] of [['ru', null], ['ruLabel', 'aria-label'], ['ruPlaceholder', 'placeholder'], ['ruContent', 'content']]) {
    const selector = 'data-' + key.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
    for (const node of document.querySelectorAll('[' + selector + ']')) {
      const english = attribute ? node.getAttribute(attribute) : node.textContent;
      renderLabels.push(() => {
        const value = t(english, node.dataset[key]);
        if (attribute) node.setAttribute(attribute, value);
        else node.textContent = value;
      });
    }
  }
  function apply(language) {
    lang = language;
    locale = t('en-US', 'ru-RU');
    document.documentElement.lang = locale;
    for (const render of renderLabels) render();
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.language === lang));
  }
  apply(chooseLanguage(url.searchParams.get('lang'), saved, preferences));
  for (const button of buttons) button.addEventListener('click', () => {
    const next = button.dataset.language;
    if (!supported(next)) return;
    try { browser.localStorage.setItem(storageKey, next); } catch {}
    // Keep an explicit campaign language in sync without losing the active tab.
    const current = new URL(location.href);
    if (current.searchParams.has('lang')) {
      current.searchParams.set('lang', next);
      history.replaceState(history.state, '', current);
    }
    if (lang === next) return;
    apply(next);
    onChange();
  });
}

const nouns = {
  products: ['product', 'products', 'товар', 'товара', 'товаров'],
  stores: ['store', 'stores', 'магазин', 'магазина', 'магазинов'],
  codes: ['promo code', 'promo codes', 'промокод', 'промокода', 'промокодов'],
  categories: ['category', 'categories', 'категория', 'категории', 'категорий'],
  results: ['result', 'results', 'результат', 'результата', 'результатов']
};
const russianPlurals = new Intl.PluralRules('ru-RU');

export function countLabel(n, kind) {
  const form = lang === 'en' ? (n === 1 ? 0 : 1)
    : ({ one: 2, few: 3, many: 4 }[russianPlurals.select(n)] ?? 4);
  return n.toLocaleString(locale) + ' ' + nouns[kind][form];
}

// Match only known display labels. Unknown feed values stay intact.
const labels = [
  ['All', 'Все'],
  ['Other', 'Другое'],
  ['All customers', 'Все пользователи'],
  ['New customers', 'Новые пользователи'],
  ['See offer terms', 'См. условия акции'],
  ['See the merchant website for terms', 'Проверьте условия на сайте сервиса'],
  ['Savings depend on the offer terms', 'Выгода по условиям акции'],
  ['Online Services', 'Онлайн-сервисы'],
  ['Services', 'Услуги'],
  ['Online Education', 'Онлайн-обучение'],
  ['Marketplaces (including Chinese Stores)', 'Маркетплейсы, включая китайские магазины'],
  ['Homeware', 'Товары для дома'],
  ['Accessories & Bags', 'Аксессуары и сумки'],
  ['Toys, Kids & Babies', 'Игрушки и товары для детей'],
  ['Toys', 'Игрушки'],
  ['Kids & Babies', 'Товары для детей'],
  ['Computers & Electronics', 'Компьютеры и электроника'],
  ['DIY, Garden', 'Ремонт и сад'],
  ['DIY', 'Ремонт'],
  ['Garden', 'Сад'],
  ['Auto & Moto Goods', 'Товары для авто и мотоциклов'],
  ['Personal Care', 'Личная гигиена'],
  ['Tools & DIY', 'Инструменты и ремонт'],
  ['Garden & Patio', 'Сад и дача'],
  ['Pet Supplies', 'Зоотовары'],
  ['Jewelry & Watches', 'Украшения и часы'],
  ['Bags & Accessories', 'Сумки и аксессуары'],
  ['Clothing & Fashion', 'Одежда и мода'],
  ['Electronics', 'Электроника'],
  ['Home & Living', 'Дом и интерьер'],
  ['Sports & Outdoors', 'Спорт и отдых'],
  ['Toys & Games', 'Игрушки и игры'],
  ['Beauty', 'Красота'],
  ['Automotive', 'Автотовары'],
  ['Other Products', 'Другие товары'],
  ['Food', 'Еда'],
  ['Taxi', 'Такси'],
  ['Groceries', 'Продукты'],
  ['Marketplaces', 'Маркетплейсы'],
  ['Appliances', 'Техника'],
  ['Clothing', 'Одежда'],
  ['Sports', 'Спорт'],
  ['Kids', 'Детям'],
  ['Books', 'Книги'],
  ['Travel', 'Путешествия'],
  ['Education', 'Образование'],
  ['Entertainment', 'Развлечения'],
  ['Health', 'Здоровье'],
  ['Pets', 'Животные'],
  ['Try again', 'Повторить попытку'],
  ['Refresh the page and try again.', 'Обновите страницу и попробуйте ещё раз.'],
  ['This promo code is no longer available.', 'Этот промокод больше недоступен.'],
  ['This product is no longer available.', 'Этот товар больше недоступен.'],
  ['Enter a valid email address for your receipt.', 'Укажите верный адрес электронной почты для чека.'],
  ['Confirm the recurring billing terms to continue.', 'Подтвердите условия ежемесячных списаний.'],
  ['Auto-renewal is off. Access remains available through the paid period.', 'Автопродление отключено. Доступ сохранится до конца оплаченного периода.'],
  ['Internal server error.', 'Ошибка сервера. Попробуйте ещё раз позже.']
];
const russian = new Map(labels);
const english = new Map(labels.map(([en, ru]) => [ru, en]));

export function localLabel(value) {
  return t(english, russian).get(value) ?? value;
}
