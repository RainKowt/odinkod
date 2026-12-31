import { readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('.', import.meta.url);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function admitadRegions(env = process.env) {
  const raw = env.ADMITAD_REGIONS?.trim() || env.ADMITAD_REGION?.trim() || 'US,RU';
  const regions = [...new Set(raw.toUpperCase().split(',').map(value => value.trim()).filter(Boolean))];
  if (!regions.length || regions.some(region => !/^[A-Z]{2}$/.test(region))) {
    throw new Error('В ADMITAD_REGIONS укажите коды стран через запятую, например US,RU');
  }
  return regions;
}

// A date without a time includes that entire UTC day. A timestamp is an exact cutoff.
function time(value, end = false) {
  const instant = Date.parse(value);
  if (!DAY.test(value)) return instant;
  if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== value) return NaN;
  return instant + (end ? 86_400_000 : 0);
}

export function isCurrentPromo(item, now = new Date()) {
  const start = item.date_start || item.startsAt || item.validFrom;
  const end = item.date_end || item.expiresAt || item.validUntil;
  return (item.status === undefined || item.status === 'active') &&
    (!start || time(start) <= now) && (!end || time(end, true) > now);
}

export function promoDates(item) {
  const end = item.date_end || item.expiresAt || item.validUntil;
  if (!end) return { validUntil: null };
  if (DAY.test(end)) return { validUntil: end };
  const expiresAt = new Date(end).toISOString();
  return { validUntil: expiresAt.slice(0, 10), expiresAt };
}

function countryCodes(values) {
  const list = Array.isArray(values) ? values : [values];
  return [...new Set(list.flatMap(value => String(value?.code || value || '').toUpperCase()
    .split(/[\s,;/|]+/).filter(code => /^[A-Z]{2}$/.test(code))))];
}

// Restrictions can narrow the API's region filter. An exclusion alone never
// confirms availability elsewhere, particularly for manually approved offers.
function geography(item) {
  const declared = countryCodes(item.regions ?? item.region);
  let allowed = declared.length ? declared : null;
  const denied = new Set(countryCodes(item.excluded_regions ?? item.excludedRegions));
  function restrict(codes) {
    if (codes.length) allowed = allowed ? allowed.filter(region => codes.includes(region)) : codes;
  }
  const text = [item.title, item.name, item.short_name, item.terms, item.description].filter(Boolean).join('\n')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ' ')
    .replace(/\b(?:United States(?: of America)?|USA)\b|США/gi, 'US')
    .replace(/\b(?:Russia|Russian Federation)\b|Росси[яию]|РФ/gi, 'RU');
  const exclusion = /(?:\b(?:not available|unavailable|excluded (?:countries|regions)|except)\b|не\s?доступ\p{L}*|исключая|кроме)([^.\n;]*)/giu;
  const positive = text.replace(exclusion, (_, list) => {
    for (const code of countryCodes(list.match(/\b[a-z]{2}\b/gi) || [])) denied.add(code);
    return '';
  });
  for (const match of positive.matchAll(/(?:\b(?:regions?|countries|geo)|регион[ы]?|стран[аы])\s*:\s*([a-z]{2}\b(?:\s*[,/|]\s*[a-z]{2}\b)*)/gi)) {
    restrict(countryCodes(match[1]));
  }
  for (const match of positive.matchAll(/\b(US|RU)\s+(?:only\b|new (?:user|customer)s?\b)|(?:\bonly (?:in |for )?|только (?:в |для )?)(US|RU)\b/gi)) {
    restrict([(match[1] || match[2]).toUpperCase()]);
  }
  return { allowed, denied };
}

export function promoRegions(item) {
  const { allowed, denied } = geography(item);
  return (allowed || []).filter(region => !denied.has(region));
}

export function allowsRegion(item, region) {
  const { allowed, denied } = geography(item);
  return (!allowed || allowed.includes(region)) && !denied.has(region);
}

function absoluteUrl(value) {
  if (typeof value !== 'string' || !value) return null;
  if (value.startsWith('//')) return `https:${value}`;
  return /^https?:\/\//i.test(value) ? value.replace(/^http:/i, 'https:') : null;
}

function loadEnv(text) {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const split = line.indexOf('=');
    if (split > 0 && !(line.slice(0, split) in process.env)) process.env[line.slice(0, split)] = line.slice(split + 1).trim();
  }
}

function couponItems(payload) {
  const items = Array.isArray(payload) ? payload : payload?.results;
  if (!Array.isArray(items)) throw new Error('Admitad не вернул список купонов');
  return items;
}

export function normalizeCoupons(payload, now = new Date(), region) {
  const requested = region ? [region] : ['US', 'RU'];
  return couponItems(payload).filter(item => {
    return item?.status === 'active' && item.id != null && String(item.promocode || '').trim() &&
      isCurrentPromo(item, now) && requested.some(country => allowsRegion(item, country));
  }).map(item => ({
    id: `admitad-${item.id}`,
    merchant: item.campaign?.name || 'Store',
    title: item.name || item.short_name || 'Promo code',
    code: String(item.promocode).trim(),
    regions: region ? [region] : promoRegions(item),
    category: item.categories?.[0]?.name || 'Other',
    audience: item.customer_type === 'new_customers' ? 'New customers' : 'All customers',
    discount: item.discount || 'See offer terms',
    terms: item.description || 'See the merchant website for terms',
    ...promoDates(item),
    verifiedAt: now.toISOString().slice(0, 10),
    sourceName: 'Admitad',
    imageUrl: absoluteUrl(item.image || item.picture || item.logo || item.campaign?.image),
    sourceUrl: absoluteUrl(item.goto_link || item.gotolink || item.promolink || item.frameset_link),
    affiliateUrl: absoluteUrl(item.goto_link || item.gotolink || item.promolink || item.frameset_link),
    demo: false
  }));
}

const cachedTokens = new Map();

export async function fetchAdmitadToken({ clientId, clientSecret, scope = 'coupons_for_website', fetchImpl = fetch } = {}) {
  if (!clientId || !clientSecret) throw new Error('Укажите ADMITAD_CLIENT_ID и ADMITAD_CLIENT_SECRET');
  const cacheKey = JSON.stringify([clientId, scope]);
  const cachedToken = cachedTokens.get(cacheKey);
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;

  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    scope
  });
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const response = await fetchImpl('https://api.admitad.com/token/', {
    method: 'POST',
    headers: {
      authorization: `Basic ${basic}`,
      'content-type': 'application/x-www-form-urlencoded;charset=UTF-8'
    },
    body,
    signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) throw new Error(`Admitad OAuth: HTTP ${response.status}`);
  const payload = await response.json();
  if (!payload.access_token) throw new Error('Admitad OAuth не вернул access_token');
  cachedTokens.set(cacheKey, {
    value: payload.access_token,
    expiresAt: Date.now() + Math.max(60, Number(payload.expires_in || 3600)) * 1000
  });
  return payload.access_token;
}

async function fetchRegion({ accessToken, website, region, fetchImpl }) {
  const url = new URL(`https://api.admitad.com/coupons/website/${encodeURIComponent(website)}/`);
  url.searchParams.set('region', region);
  url.searchParams.set('limit', '500');
  const rows = [];
  const signal = AbortSignal.timeout(20_000);
  let offset = 0;
  while (true) {
    if (offset) url.searchParams.set('offset', String(offset));
    const response = await fetchImpl(new URL(url), {
      headers: { authorization: `Bearer ${accessToken}` }, signal
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const page = await response.json();
    const items = couponItems(page);
    rows.push(...items);
    offset += items.length;
    if (!(offset < page._meta?.count)) return rows;
    if (!items.length) throw new Error('Admitad вернул неполный список купонов');
  }
}

export function mergeCoupons(rows) {
  const unique = new Map(), ids = new Set();
  for (const row of rows) {
    const id = row.originalId || row.id;
    const key = JSON.stringify([id, row.code]);
    const current = unique.get(key);
    if (current) {
      const extra = (row.regions || []).filter(region => !current.regions.includes(region));
      if (!extra.length) continue;
      current.regions.push(...extra);
      // Keep the earlier deadline if a failed region uses an older snapshot.
      const end = row.expiresAt || row.validUntil;
      const previousEnd = current.expiresAt || current.validUntil;
      if (end && (!previousEnd || time(end, true) < time(previousEnd, true))) {
        current.validUntil = row.validUntil;
        current.expiresAt = row.expiresAt;
      }
      if (row.verifiedAt < current.verifiedAt) current.verifiedAt = row.verifiedAt;
      continue;
    }
    const promo = { ...row, regions: [...(row.regions || [])] };
    // The reveal endpoint looks up a single ID. Never put a code into that public ID.
    for (let n = 2; ids.has(promo.id); n++) {
      promo.originalId = id;
      promo.id = `${id}-variant-${n}`;
    }
    ids.add(promo.id);
    unique.set(key, promo);
  }
  return [...unique.values()];
}

export async function fetchAdmitadCoupons({
  token, clientId, clientSecret, website, region, regions, now = new Date(),
  fetchImpl = fetch, previous = [], onError = () => {}
} = {}) {
  if (!website) throw new Error('Укажите ADMITAD_WEBSITE_ID в .env');
  const countries = admitadRegions({ ADMITAD_REGIONS: String(regions || ''), ADMITAD_REGION: region });
  const accessToken = token || fetchAdmitadToken({ clientId, clientSecret, fetchImpl });
  const settled = await Promise.allSettled(countries.map(async country => fetchRegion({
    accessToken: await accessToken, website, region: country, fetchImpl
  })));
  // Keep the original country restrictions until we have checked cached offers.
  const fresh = new Map();
  const rows = settled.flatMap((result, index) => {
    if (result.status === 'rejected') return [];
    for (const item of result.value) {
      if (item?.promocode) fresh.set(JSON.stringify([`admitad-${item.id}`, String(item.promocode).trim()]), item);
    }
    return normalizeCoupons(result.value, now, countries[index]);
  });
  const errors = [];
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') return;
    const country = countries[index];
    errors.push(`Admitad ${country}: ${result.reason.message}`);
    for (const item of previous) {
      const latest = fresh.get(JSON.stringify([item.originalId || item.id, item.code]));
      if (latest && (!isCurrentPromo(latest, now) || !allowsRegion(latest, country))) continue;
      if (item.sourceName === 'Admitad' && item.id?.startsWith('admitad-') &&
          String(item.code || '').trim() && isCurrentPromo(item, now) && promoRegions(item).includes(country)) {
        rows.push({ ...item, regions: [country] });
      }
    }
  });
  if (!rows.length && errors.length === countries.length) throw new Error(errors.join('; '));
  errors.forEach(onError);
  return mergeCoupons(rows);
}

export async function refreshAdmitad({ env, now, fetchImpl, target, onError }) {
  let previous = [];
  try { previous = JSON.parse(await readFile(target, 'utf8')); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return fetchAdmitadCoupons({
    token: env.ADMITAD_ACCESS_TOKEN, clientId: env.ADMITAD_CLIENT_ID,
    clientSecret: env.ADMITAD_CLIENT_SECRET, website: env.ADMITAD_WEBSITE_ID,
    regions: admitadRegions(env), now, fetchImpl, previous, onError
  });
}

export async function sync() {
  try { loadEnv(await readFile(new URL('.env', ROOT), 'utf8')); } catch {}
  const target = new URL('data/promos.live.json', ROOT);
  const temp = new URL('data/promos.live.tmp.json', ROOT);
  const promos = await refreshAdmitad({ env: process.env, target, onError: message => console.warn(message) });
  await writeFile(temp, JSON.stringify(promos, null, 2), 'utf8');
  await rename(temp, target);
  console.log(`Загружено активных промокодов: ${promos.length}`);
  return promos;
}

async function selfTest() {
  const rows = normalizeCoupons({ results: [
    { id: 1, status: 'active', promocode: 'LIVE10', date_end: '2099-01-01T00:00:00Z', name: 'Скидка', campaign: { name: 'Магазин' }, categories: [{ name: 'Дом' }], goto_link: 'http://example.com', image: '//cdn.example.com/product.jpg' },
    { id: 2, status: 'expired', promocode: 'OLD', date_end: '2020-01-01T00:00:00Z' },
    { id: 3, status: 'active', date_end: '2099-01-01T00:00:00Z' },
    { id: 4, status: 'active', promocode: 'NOUS', date_end: '2099-01-01T00:00:00Z', description: '*Not available: RU, US, CA' }
  ]}, new Date('2026-09-03T00:00:00Z'));
  if (rows.length !== 1 || rows[0].code !== 'LIVE10' || rows[0].demo || rows[0].affiliateUrl !== 'https://example.com' || rows[0].imageUrl !== 'https://cdn.example.com/product.jpg') throw new Error('Нормализация купонов не прошла тест');
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/token/')) return { ok: true, json: async () => ({ access_token: 'test-token', expires_in: 3600 }) };
    return { ok: true, json: async () => ({ results: [{ id: 4, status: 'active', promocode: 'RU10', date_end: '2099-01-01T00:00:00Z' }] }) };
  };
  const fetched = await fetchAdmitadCoupons({ clientId: 'client', clientSecret: 'secret', website: '2991802', fetchImpl, now: new Date('2026-09-03T00:00:00Z') });
  if (fetched.length !== 1 || calls.length !== 3 || !calls[1].url.includes('/coupons/website/2991802/') || !calls[1].url.includes('region=US') || !calls[2].url.includes('region=RU') || fetched[0].regions.join() !== 'US,RU') throw new Error('OAuth/API маршрут Admitad не прошёл тест');
  console.log('ADMITAD_SELF_TEST_OK: остаются только активные, неистёкшие купоны с кодом.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--self-test')) {
    selfTest().catch(error => { console.error(error.message); process.exitCode = 1; });
  } else sync().catch(error => { console.error(error.message); process.exitCode = 1; });
}
