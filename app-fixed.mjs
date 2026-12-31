import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { retailReady, retailCategory } from './product-quality.mjs';
import { isCurrentPromo, promoRegions, allowsRegion } from './admitad-sync.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = resolve(ROOT, 'public');
const STATE_FILE = resolve(ROOT, process.env.ONECODE_STATE_FILE || 'data/state.json');
const LIVE_PROMOS = resolve(ROOT, process.env.ONECODE_CATALOG_DIR || 'data','promos.live.json');
const LIVE_PRODUCTS = resolve(ROOT, process.env.ONECODE_CATALOG_DIR || 'data','products.live.json');
const APPROVED_PROMOS = resolve(ROOT, 'data/promos.approved.json');
const DEMO_PROMOS = resolve(ROOT, 'data/promos.demo.json');
const SESSION_SECONDS = 180;
let writeQueue = Promise.resolve();

function loadEnv(text) {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const split = line.indexOf('=');
    if (split > 0 && !(line.slice(0, split) in process.env)) process.env[line.slice(0, split)] = line.slice(split + 1).trim();
  }
}

export async function settings() {
  try { loadEnv(await readFile(resolve(ROOT, '.env'), 'utf8')); } catch {}
  return {
    port: Number(process.env.PORT || 8010),
    host: process.env.HOST || '127.0.0.1',
    baseUrl: process.env.BASE_URL || 'http://localhost:8010',
    sessionSecret: process.env.SESSION_SECRET || randomBytes(32).toString('hex'),
    priceRub: Number(process.env.SUBSCRIPTION_PRICE_RUB || 10),
    priceUsd: Number(process.env.SUBSCRIPTION_PRICE_USD || 5),
    paymentMode: process.env.PAYMENT_MODE || 'demo',
    shopId: process.env.YOOKASSA_SHOP_ID,
    secretKey: process.env.YOOKASSA_SECRET_KEY,
    cloudPublicId: process.env.CLOUDPAYMENTS_PUBLIC_ID,
    cloudApiSecret: process.env.CLOUDPAYMENTS_API_SECRET,
    lavaApiKey: process.env.LAVA_API_KEY,
    lavaWebhookSecret: process.env.LAVA_WEBHOOK_SECRET,
    lavaOfferId: process.env.LAVA_OFFER_ID,
    lavaProductId: process.env.LAVA_PRODUCT_ID,
    adminToken: process.env.ADMIN_TOKEN,
    autoJobs: process.env.AUTO_JOBS !== 'false',
    promoSyncMinutes: Math.max(15, Number(process.env.PROMO_SYNC_MINUTES || 60)),
    billingMinutes: Math.max(5, Number(process.env.BILLING_INTERVAL_MINUTES || 15))
  };
}

export async function loadState() {
  try { return JSON.parse(await readFile(STATE_FILE, 'utf8')); } catch (error) {
    if (error.code === 'ENOENT') return { visitors: {}, payments: {} };
    throw error;
  }
}

export async function mutateState(mutator) {
  let result;
  writeQueue = writeQueue.catch(() => {}).then(async () => {
    const state = await loadState();
    result = await mutator(state);
    await mkdir(dirname(STATE_FILE), { recursive: true });
    const temp = STATE_FILE + '.tmp';
    await writeFile(temp, JSON.stringify(state, null, 2), 'utf8');
    await rename(temp, STATE_FILE);
  });
  await writeQueue;
  return result;
}

async function loadPromos() {
  let source = LIVE_PROMOS;
  try { await stat(source); } catch {
    source = APPROVED_PROMOS;
    try { await stat(source); } catch { source = DEMO_PROMOS; }
  }
  const promos = JSON.parse(await readFile(source, 'utf8'));
  const now = new Date();
  return promos.filter(item => String(item.code || '').trim() && isCurrentPromo(item, now)
    && ['US','RU'].some(region => allowsRegion(item, region)));
}

function sign(id, secret) { return createHmac('sha256', secret).update(id).digest('base64url'); }
function parseCookies(header = '') { return Object.fromEntries(header.split(';').map(v => v.trim().split('=').map(decodeURIComponent)).filter(v => v.length === 2)); }
function visitorId(request, secret) {
  const value = parseCookies(request.headers.cookie).ok_session;
  if (!value) return null;
  const [id, signature] = value.split('.');
  if (!id || !signature) return null;
  const expected = Buffer.from(sign(id, secret));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual) ? id : null;
}
function sessionCookie(id, secret) { return `ok_session=${encodeURIComponent(id + '.' + sign(id, secret))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`; }

function json(response, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload), 'cache-control': 'no-store', ...headers });
  response.end(payload);
}

async function body(request, limit = 20_000) {
  const text = await rawBody(request, limit);
  return JSON.parse(text || '{}');
}

let productCache;
async function productCatalog() {
  try {
    const info = await stat(LIVE_PRODUCTS);
    const etag = 'W/"retail-2-' + info.size + '-' + info.mtimeMs + '"';
    if (productCache?.etag === etag) return productCache;
    const products=JSON.parse(await readFile(LIVE_PRODUCTS, 'utf8'));
    const rows = products.filter(retailReady).map(item=>{
      const link=String(item.affiliateUrl||'').toLowerCase();
      const merchant=link.includes('alibaba.com')?'Alibaba':link.includes('aliexpress.com')?'AliExpress':item.merchant;
      const price=Number(item.price),oldPrice=Number(item.oldPrice)>price?Number(item.oldPrice):null;
      return {...item,merchant,price,oldPrice,discount:oldPrice?`${Math.round((1-price/oldPrice)*100)}% off`:null,category:retailCategory('',item.title),inStock:item.inStock??null};
    });
    const payload = JSON.stringify({ products: rows.map(({affiliateUrl,...item})=>item) });
    productCache = { rows, etag, payload };
    return productCache;
  } catch (error) {
    if (error.code === 'ENOENT') return {rows:[], payload:'{"products":[]}', etag:'W/"empty"'};
    throw error;
  }
}
async function loadProducts(){return (await productCatalog()).rows}

async function rawBody(request, limit = 20_000) {
  let text = '';
  for await (const chunk of request) { text += chunk; if (Buffer.byteLength(text) > limit) throw new Error('TOO_LARGE'); }
  return text;
}

function parseForm(text) { return Object.fromEntries(new URLSearchParams(text)); }

function validCloudSignature(text, request, secret) {
  if (!secret) return false;
  const supplied = request.headers['content-hmac'] || request.headers['x-content-hmac'];
  if (!supplied) return false;
  const expected = createHmac('sha256', secret).update(text, 'utf8').digest('base64');
  const a = Buffer.from(String(supplied)); const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function cloudRequest(config, path, payload) {
  if (!config.cloudPublicId || !config.cloudApiSecret) throw new Error('CloudPayments is not configured');
  const response = await fetch('https://api.cloudpayments.ru' + path, {
    method: 'POST',
    headers: { authorization: 'Basic ' + Buffer.from(`${config.cloudPublicId}:${config.cloudApiSecret}`).toString('base64'), 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok || !data.Success) throw new Error(data.Message || `CloudPayments ${response.status}`);
  return data.Model;
}

async function lavaRequest(config, path, payload) {
  if (!config.lavaApiKey) throw new Error('lava.top is not configured');
  const response = await fetch('https://gate.lava.top' + path, {
    method: 'POST', headers: { 'x-api-key': config.lavaApiKey, 'content-type': 'application/json' }, body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || data.message || `lava.top ${response.status}`);
  return data;
}

export function activeSubscription(visitor, now = new Date()) { return visitor.subscription?.status === 'active' && new Date(visitor.subscription.expiresAt) > now; }
function storeUrl(promo) {
  for (const candidate of [promo.affiliateUrl, promo.sourceUrl]) {
    try {
      const url = new URL(candidate);
      if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
    } catch {}
  }
  return null;
}

export function publicPromo(promo) {
  const {id,merchant,category,audience,validUntil,verifiedAt,sourceName,demo} = promo;
  const code = String(promo.code || '').trim();
  const mask = value => {
    const text = String(value || '');
    if (!code) return text;
    const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return text.replace(new RegExp('(?<![\\p{L}\\p{N}])'+escaped+'(?![\\p{L}\\p{N}])','giu'), '••••');
  };
  return {id,merchant,category,audience,validUntil,verifiedAt,sourceName,demo,regions:promoRegions(promo),
    title:mask(promo.title),terms:mask(promo.terms),discount:mask(promo.discount)};
}

function publicSession(visitor) {
  const sub = visitor.subscription;
  return {
    serverNow: new Date().toISOString(), startedAt: visitor.startedAt,
    expiresAt: new Date(Date.parse(visitor.startedAt) + SESSION_SECONDS * 1000).toISOString(),
    freeClaimed: visitor.freeClaimed, freePromoId: visitor.freePromoId, freeProductId: visitor.freeProductId,
    subscribed: activeSubscription(visitor),
    subscription: sub ? { expiresAt: sub.expiresAt, autoRenew: sub.autoRenew } : null,
  };
}

async function ensureVisitor(request, response, config) {
  let id = visitorId(request, config.sessionSecret);
  let created = false;
  if (!id) { id = randomUUID(); created = true; }
  const visitor = await mutateState(state => {
    const now = new Date().toISOString();
    if (!state.visitors[id]) state.visitors[id] = { id, startedAt: now, freeClaimed: false, views: 0 };
    const visitor = state.visitors[id];
    visitor.lastSeenAt = now; visitor.views = Number(visitor.views || 0) + 1;
    const country = String(request.headers['cf-ipcountry'] || request.headers['x-vercel-ip-country'] || request.headers['x-country-code'] || '').toUpperCase();
    if (/^[A-Z]{2}$/.test(country) && country !== 'XX') visitor.country = country;
    const pageUrl = new URL(request.url, config.baseUrl); const referrer = String(request.headers.referer || '');
    if (!visitor.source) {
      visitor.source = pageUrl.searchParams.get('utm_source') || (() => { try { const host=new URL(referrer).hostname.replace(/^www\./, ''),own=String(request.headers.host||'').split(':')[0].replace(/^www\./, ''); return host&&host!==own?host:'Direct'; } catch { return 'Direct'; } })();
      visitor.medium = pageUrl.searchParams.get('utm_medium') || (referrer ? 'referral' : 'direct'); visitor.campaign = pageUrl.searchParams.get('utm_campaign') || '';
    }
    if (visitor.source === String(request.headers.host || '').split(':')[0].replace(/^www\./, '')) { visitor.source='Direct'; visitor.medium='direct'; }
    state.events ||= []; state.events.push({ type: 'page_view', visitorId: id, at: now });
    if (state.events.length > 50000) state.events.splice(0, state.events.length - 50000);
    return visitor;
  });
  return { id, visitor, cookie: created ? sessionCookie(id, config.sessionSecret) : null };
}

export async function yooRequest(config, method, path, payload, idempotenceKey = randomUUID()) {
  if (!config.shopId || !config.secretKey) throw new Error('ЮKassa не настроена');
  const headers = { authorization: 'Basic ' + Buffer.from(`${config.shopId}:${config.secretKey}`).toString('base64') };
  if (payload) headers['content-type'] = 'application/json';
  if (method !== 'GET') headers['idempotence-key'] = idempotenceKey;
  const response = await fetch('https://api.yookassa.ru/v3' + path, {
    method,
    headers,
    body: payload ? JSON.stringify(payload) : undefined
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.description || `ЮKassa ${response.status}`);
  return data;
}

async function createCheckout(config, visitorId, email) {
  const payment = await yooRequest(config, 'POST', '/payments', {
    amount: { value: config.priceRub.toFixed(2), currency: 'RUB' }, capture: true, save_payment_method: true,
    confirmation: { type: 'redirect', return_url: config.baseUrl + '/?payment=return' },
    description: `Подписка «ОдинКод»: ${config.priceRub} ₽ за 30 дней`,
    metadata: { visitor_id: visitorId, product: 'subscription_30d' },
    receipt: { customer: { email }, items: [{ description: 'Доступ к каталогу промокодов на 30 дней', quantity: '1.00', amount: { value: config.priceRub.toFixed(2), currency: 'RUB' }, vat_code: 1, payment_mode: 'full_payment', payment_subject: 'service' }] }
  });
  await mutateState(state => {
    state.payments[payment.id] = { visitorId, email, status: payment.status, createdAt: new Date().toISOString() };
    state.visitors[visitorId].pendingPaymentId = payment.id;
  });
  return payment.confirmation?.confirmation_url;
}

function adminAuthorized(request, config) {
  const expected = String(config.adminToken || ''); const supplied = String(request.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!expected || !supplied) return false;
  const a = Buffer.from(supplied); const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function analyticsSnapshot(state, days = 30) {
  days = Math.min(365, Math.max(1, Number(days) || 30)); const now = Date.now(), since = now - days * 864e5;
  const visitors = Object.values(state.visitors || {}), payments = Object.values(state.payments || {}), events = (state.events || []).filter(e => new Date(e.at).getTime() >= since);
  const inRange = visitors.filter(v => new Date(v.startedAt).getTime() >= since), active = visitors.filter(v => activeSubscription(v));
  const succeeded = payments.filter(p => p.status === 'succeeded' && new Date(p.verifiedAt || p.createdAt).getTime() >= since), pending = payments.filter(p => p.status === 'pending' && new Date(p.createdAt).getTime() >= since);
  const countBy = (items, key) => Object.entries(items.reduce((out, item) => { const value = key(item) || 'Unknown'; out[value] = (out[value] || 0) + 1; return out; }, {})).sort((a,b) => b[1]-a[1]).map(([name,value]) => ({ name, value }));
  const daily = new Map(); for (let offset=days-1; offset>=0; offset--) { const key=new Date(now-offset*864e5).toISOString().slice(0,10); daily.set(key,{date:key,visitors:0,views:0,interests:0,checkouts:0,purchases:0}); }
  for (const visitor of inRange) { const row=daily.get(String(visitor.startedAt).slice(0,10)); if(row)row.visitors++; }
  for (const event of events) { const row=daily.get(String(event.at).slice(0,10)); if(!row)continue; if(event.type==='page_view')row.views++; if(['promo_reveal','product_click'].includes(event.type))row.interests++; if(event.type==='checkout_started')row.checkouts++; }
  for (const payment of succeeded) { const row=daily.get(String(payment.verifiedAt||payment.createdAt).slice(0,10)); if(row)row.purchases++; }
  const interests=events.filter(e=>['promo_reveal','product_click'].includes(e.type)), checkoutStarts=events.filter(e=>e.type==='checkout_started').length;
  return { generatedAt:new Date().toISOString(), rangeDays:days, totals:{ visitors:inRange.length, views:events.filter(e=>e.type==='page_view').length, interestedVisitors:new Set(interests.map(e=>e.visitorId)).size, interactions:interests.length, checkoutStarts, purchases:succeeded.length, activeSubscriptions:active.length, pendingPayments:pending.length, revenue:succeeded.reduce((sum,p)=>sum+Number(p.amount||0),0), currency:succeeded[0]?.currency||'USD', visitorToPurchase:inRange.length?succeeded.length/inRange.length:0, checkoutToPurchase:checkoutStarts?succeeded.length/checkoutStarts:0 }, daily:[...daily.values()], countries:countBy(inRange,v=>v.country||'Unknown').slice(0,30), sources:countBy(inRange,v=>v.source||'Direct').slice(0,20), interests:countBy(interests,e=>e.label||e.merchant||e.kind||'Other').slice(0,20), paymentProviders:countBy(succeeded,p=>p.provider||'Other'), recentPayments:succeeded.sort((a,b)=>new Date(b.verifiedAt||b.createdAt)-new Date(a.verifiedAt||a.createdAt)).slice(0,25).map(p=>({provider:p.provider||'Other',amount:Number(p.amount||0),currency:p.currency||'USD',status:p.status,at:p.verifiedAt||p.createdAt})) };
}

async function createCloudCheckout(config, visitorId, email) {
  if (!config.cloudPublicId) throw new Error('CloudPayments is not configured');
  const invoiceId = randomUUID();
  await mutateState(state => {
    state.payments[invoiceId] = { provider: 'cloudpayments', visitorId, email, amount: config.priceUsd, currency: 'USD', status: 'pending', createdAt: new Date().toISOString() };
    state.visitors[visitorId].pendingPaymentId = invoiceId;
  });
  return {
    provider: 'cloudpayments',
    publicId: config.cloudPublicId,
    description: `OneCode unlimited promo access — $${config.priceUsd.toFixed(2)} monthly`,
    amount: config.priceUsd,
    currency: 'USD', accountId: visitorId, invoiceId, email,
    recurrent: { interval: 'Month', period: 1 }
  };
}

async function createLavaCheckout(config, visitorId, email) {
  if (!config.lavaOfferId) throw new Error('lava.top offer is not configured');
  const invoice = await lavaRequest(config, '/api/v2/invoice', {
    email, offerId: config.lavaOfferId, currency: 'USD', periodicity: 'MONTHLY', buyerLanguage: 'EN',
    clientUtm: { utm_source: 'onecode', utm_medium: 'website', utm_campaign: 'membership' }
  });
  if (!invoice.id || !invoice.paymentUrl) throw new Error('lava.top did not return a checkout URL');
  await mutateState(state => {
    state.payments[invoice.id] = { provider: 'lava', visitorId, email: email.toLowerCase(), amount: config.priceUsd, currency: 'USD', status: 'pending', createdAt: new Date().toISOString() };
    state.visitors[visitorId].pendingPaymentId = invoice.id;
  });
  return invoice.paymentUrl;
}

async function recordLavaEvent(config, event) {
  const contractId = String(event.contractId || ''); const parentId = String(event.parentContractId || '');
  const email = String(event.buyer?.email || '').trim().toLowerCase();
  return mutateState(state => {
    let payment = state.payments[contractId];
    let visitor = payment && state.visitors[payment.visitorId];
    if (!visitor && parentId) visitor = Object.values(state.visitors).find(v => v.subscription?.provider === 'lava' && v.subscription.contractId === parentId);
    if (!visitor && event.eventType === 'subscription.cancelled') visitor = Object.values(state.visitors).find(v => v.subscription?.provider === 'lava' && v.subscription.contractId === contractId);
    if (!visitor || (payment?.email && payment.email !== email)) return false;
    if (config.lavaProductId && event.product?.id !== config.lavaProductId) return false;
    if (event.eventType === 'payment.success' || event.eventType === 'subscription.recurring.payment.success') {
      if (Number(event.amount) !== config.priceUsd || String(event.currency).toUpperCase() !== 'USD') return false;
      if (state.payments[contractId]?.status === 'succeeded') return true;
      const prior = visitor.subscription || {}; const base = Math.max(Date.now(), new Date(prior.expiresAt || 0).getTime());
      visitor.subscription = { ...prior, provider: 'lava', status: 'active', autoRenew: true, email,
        contractId: parentId || contractId, startedAt: prior.startedAt || new Date().toISOString(),
        expiresAt: new Date(base + 30 * 864e5).toISOString(), lastPaymentId: contractId, lastPaidAt: new Date().toISOString() };
      state.payments[contractId] = { ...(payment || {}), provider: 'lava', visitorId: visitor.id, email, amount: Number(event.amount), currency: 'USD', status: 'succeeded', verifiedAt: new Date().toISOString() };
      delete visitor.pendingPaymentId; return true;
    }
    if (event.eventType === 'payment.failed' || event.eventType === 'subscription.recurring.payment.failed') {
      if (payment && payment.status !== 'succeeded') { payment.status = 'failed'; payment.reason = event.errorMessage; }
      return true;
    }
    if (event.eventType === 'subscription.cancelled') {
      if (visitor.subscription) { visitor.subscription.autoRenew = false; visitor.subscription.canceledAt = event.cancelledAt || new Date().toISOString(); if (event.willExpireAt) visitor.subscription.expiresAt = event.willExpireAt; }
      return true;
    }
    return false;
  });
}

async function recordCloudPayment(config, data) {
  const invoiceId = String(data.InvoiceId || ''); const accountId = String(data.AccountId || '');
  const amount = Number(data.Amount); const currency = String(data.Currency || '').toUpperCase();
  return mutateState(state => {
    const payment = state.payments[invoiceId]; const visitor = state.visitors[accountId];
    const subscriptionId = String(data.SubscriptionId || '');
    const recurring = visitor?.subscription?.provider === 'cloudpayments' && subscriptionId && visitor.subscription.subscriptionId === subscriptionId;
    if (!visitor || amount !== config.priceUsd || currency !== 'USD') return false;
    if (!recurring && (!payment || payment.visitorId !== accountId || amount !== Number(payment.amount) || currency !== payment.currency)) return false;
    const paymentKey = invoiceId || `cloud-${data.TransactionId}`;
    const saved = state.payments[paymentKey];
    if (saved?.status === 'succeeded') return true;
    const prior = visitor.subscription || {}; const base = Math.max(Date.now(), new Date(prior.expiresAt || 0).getTime());
    visitor.subscription = { ...prior, provider: 'cloudpayments', status: 'active', autoRenew: true, email: payment?.email || prior.email,
      startedAt: prior.startedAt || new Date().toISOString(), expiresAt: new Date(base + 30 * 864e5).toISOString(),
      subscriptionId: data.SubscriptionId || prior.subscriptionId, lastPaymentId: String(data.TransactionId || invoiceId), lastPaidAt: new Date().toISOString() };
    state.payments[paymentKey] = { ...(payment || {}), provider: 'cloudpayments', visitorId: accountId, email: payment?.email || prior.email,
      amount, currency, recurring, status: 'succeeded', transactionId: data.TransactionId, verifiedAt: new Date().toISOString() };
    delete visitor.pendingPaymentId; return true;
  });
}

async function verifyAndActivate(config, paymentId) {
  const payment = await yooRequest(config, 'GET', '/payments/' + encodeURIComponent(paymentId));
  if (payment.status !== 'succeeded' || !['subscription_30d', 'subscription_renewal'].includes(payment.metadata?.product)) return false;
  const id = payment.metadata.visitor_id;
  await mutateState(state => {
    if (state.payments[payment.id]?.status === 'succeeded') return;
    const visitor = state.visitors[id];
    if (!visitor) return;
    const prior = visitor.subscription || {};
    const base = Math.max(Date.now(), new Date(prior.expiresAt || 0).getTime());
    visitor.subscription = {
      ...prior,
      status: 'active', autoRenew: prior.autoRenew !== false,
      startedAt: prior.startedAt || new Date().toISOString(),
      expiresAt: new Date(base + 30 * 864e5).toISOString(),
      email: prior.email || state.payments[payment.id]?.email,
      paymentMethodId: payment.payment_method?.saved ? payment.payment_method.id : prior.paymentMethodId,
      lastPaymentId: payment.id, lastPaidAt: new Date().toISOString()
    };
    delete visitor.pendingPaymentId;
    state.payments[payment.id] = { ...state.payments[payment.id], visitorId: id, status: 'succeeded', verifiedAt: new Date().toISOString() };
  });
  return true;
}

async function recordCanceledPayment(config, paymentId) {
  const payment = await yooRequest(config, 'GET', '/payments/' + encodeURIComponent(paymentId));
  if (payment.status !== 'canceled') return false;
  await mutateState(state => {
    const saved = state.payments[payment.id] || {};
    const visitor = state.visitors[payment.metadata?.visitor_id || saved.visitorId];
    state.payments[payment.id] = { ...saved, status: 'canceled', cancellationDetails: payment.cancellation_details, verifiedAt: new Date().toISOString() };
    if (visitor?.pendingPaymentId === payment.id) delete visitor.pendingPaymentId;
    if (saved.renewal && visitor?.subscription) {
      visitor.subscription.renewalError = payment.cancellation_details?.reason || 'Платёж отклонён';
      if (payment.cancellation_details?.reason === 'permission_revoked') visitor.subscription.autoRenew = false;
    }
  });
  return true;
}

async function serveStatic(request, response) {
  const url = new URL(request.url, 'http://localhost');
  const name = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
  const allowed=['index.html','admin.html','catalog.js','locale.js','shop.css','legal.html','robots.txt','sitemap.xml','favicon.svg','social-card.png'];
  if (!allowed.includes(name)) return response.writeHead(404).end('Not found');
  const path = resolve(PUBLIC, name);
  if (!path.startsWith(PUBLIC + sep)) return response.writeHead(404).end('Not found');
  const info = await stat(path);
  const types={'.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.html':'text/html; charset=utf-8','.txt':'text/plain; charset=utf-8','.xml':'application/xml; charset=utf-8','.svg':'image/svg+xml','.png':'image/png'};
  response.writeHead(200, { 'content-type': types[extname(path)]||'application/octet-stream', 'content-length': info.size, 'x-content-type-options': 'nosniff' });
  createReadStream(path).pipe(response);
}

export async function createApp({ port, host = '127.0.0.1', config: provided } = {}) {
  const config = provided || await settings();
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (request.method === 'GET' && url.pathname === '/health') return json(response, 200, { ok: true, product: 'OneCode', market: 'US', languages: ['en','ru'], paymentMode: config.paymentMode });
      if (request.method === 'GET' && url.pathname === '/api/admin/analytics') {
        if (!adminAuthorized(request, config)) return json(response, 401, { error: 'Owner access required.' });
        return json(response, 200, analyticsSnapshot(await loadState(), url.searchParams.get('days')));
      }
      if (request.method === 'POST' && url.pathname === '/api/event') {
        const id = visitorId(request, config.sessionSecret); if (!id) return json(response, 204, {});
        const input = await body(request); const allowed = new Set(['view_codes','view_deals','view_stores','search','paywall_view']);
        if (!allowed.has(input.type)) return json(response, 400, { error: 'Unknown event.' });
        await mutateState(state => { state.events ||= []; state.events.push({type:input.type,visitorId:id,at:new Date().toISOString(),kind:String(input.kind||'').slice(0,40),merchant:String(input.merchant||'').slice(0,100),label:String(input.label||'').slice(0,160)}); if(state.events.length>50000)state.events.splice(0,state.events.length-50000); });
        return json(response, 204, {});
      }
      if (request.method === 'GET' && url.pathname === '/api/catalog') {
        const { visitor, cookie } = await ensureVisitor(request, response, config);
        const promos = await loadPromos();
        return json(response, 200, { promos: promos.map(publicPromo), session: publicSession(visitor), priceUsd: config.priceUsd, currency: 'USD', paymentMode: config.paymentMode, demoData: promos.some(p => p.demo) }, cookie ? { 'set-cookie': cookie } : {});
      }
      if (request.method === 'POST' && url.pathname === '/api/reveal') {
        const id = visitorId(request, config.sessionSecret);
        if (!id) return json(response, 401, { error: 'Refresh the page and try again.' });
        const input = await body(request); const promos = await loadPromos(); const promo = promos.find(p => p.id === input.promoId);
        if (!promo) return json(response, 404, { error: 'This promo code is no longer available.' });
        const result = await mutateState(state => {
          const visitor = state.visitors[id]; if (!visitor) return { status: 401, body: { error: 'Refresh the page and try again.' } };
          const subscribed = activeSubscription(visitor); const expired = Date.now() > new Date(visitor.startedAt).getTime() + SESSION_SECONDS * 1000;
          const revealed = { ...publicPromo(promo), code: promo.code, terms: promo.terms, url: storeUrl(promo) };
          if (!subscribed && visitor.freeClaimed && visitor.freePromoId === promo.id) return { status: 200, body: { promo: revealed, subscribed } };
          if (!subscribed && (visitor.freeClaimed || expired)) return { status: 402, body: { error: expired ? 'The free session has ended.' : 'Your free promo code has already been selected.', subscribe: true } };
          if (!subscribed) { visitor.freeClaimed = true; visitor.freePromoId = promo.id; visitor.freeClaimedAt = new Date().toISOString(); }
          state.events ||= []; state.events.push({ type:'promo_reveal', visitorId:id, at:new Date().toISOString(), merchant:promo.merchant, label:promo.title });
          return { status: 200, body: { promo: revealed, subscribed } };
        });
        return json(response, result.status, result.body);
      }
      if (request.method === 'POST' && url.pathname === '/api/product/select') {
        const id = visitorId(request, config.sessionSecret);
        if (!id) return json(response, 401, { error: 'Refresh the page and try again.' });
        const input = await body(request); const products = await loadProducts(); const product = products.find(item => item.id === input.productId);
        if (!product) return json(response, 404, { error: 'This product is no longer available.' });
        const result = await mutateState(state => {
          const visitor = state.visitors[id]; if (!visitor) return { status: 401, body: { error: 'Refresh the page and try again.' } };
          const subscribed = activeSubscription(visitor); const expired = Date.now() > new Date(visitor.startedAt).getTime() + SESSION_SECONDS * 1000;
          if (!subscribed && visitor.freeProductId === product.id) return { status: 200, body: { url: product.affiliateUrl, subscribed } };
          if (!subscribed && (visitor.freeClaimed || expired)) return { status: 402, body: { error: expired ? 'The free selection window has ended.' : 'Your free selection has already been used.', subscribe: true } };
          if (!subscribed) { visitor.freeClaimed = true; visitor.freeProductId = product.id; visitor.freeClaimedAt = new Date().toISOString(); }
          state.events ||= []; state.events.push({ type:'product_click', visitorId:id, at:new Date().toISOString(), merchant:product.merchant, label:product.title });
          return { status: 200, body: { url: product.affiliateUrl, subscribed } };
        });
        return json(response, result.status, result.body);
      }
      if (request.method === 'POST' && url.pathname === '/api/checkout') {
        const id = visitorId(request, config.sessionSecret); if (!id) return json(response, 401, { error: 'Refresh the page and try again.' });
        const input = await body(request); const email = String(input.email || '').trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(response, 400, { error: 'Enter a valid email address for your receipt.' });
        if (!input.consent) return json(response, 400, { error: 'Confirm the recurring billing terms to continue.' });
        await mutateState(state => { state.events ||= []; state.events.push({type:'checkout_started',visitorId:id,at:new Date().toISOString(),kind:config.paymentMode}); });
        if (config.paymentMode === 'demo') {
          await mutateState(state => { state.visitors[id].subscription = { status: 'active', autoRenew: true, demo: true, email, startedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 30 * 864e5).toISOString() }; });
          return json(response, 200, { demo: true, activated: true });
        }
        if (config.paymentMode === 'cloudpayments') return json(response, 200, await createCloudCheckout(config, id, email));
        if (config.paymentMode === 'lava') return json(response, 200, { confirmationUrl: await createLavaCheckout(config, id, email) });
        const confirmationUrl = await createCheckout(config, id, email);
        return json(response, 200, { confirmationUrl });
      }
      if (request.method === 'POST' && url.pathname === '/api/payment/verify') {
        const id = visitorId(request, config.sessionSecret); if (!id) return json(response, 401, { error: 'Refresh the page and try again.' });
        const state = await loadState(); const paymentId = state.visitors[id]?.pendingPaymentId;
        if (['cloudpayments','lava'].includes(config.paymentMode)) {
          const activated = activeSubscription(state.visitors[id] || {});
          const status = paymentId && state.payments[paymentId]?.status;
          return json(response, 200, { activated, pending: !activated && status === 'pending', failed: status === 'failed' });
        }
        if (!paymentId) return json(response, 200, { activated: activeSubscription(state.visitors[id] || {}) });
        const activated = await verifyAndActivate(config, paymentId);
        return json(response, 200, { activated, pending: !activated });
      }
      if (request.method === 'POST' && url.pathname === '/api/subscription/cancel') {
        const id = visitorId(request, config.sessionSecret); if (!id) return json(response, 401, { error: 'Refresh the page and try again.' });
        const current = await loadState(); const sub = current.visitors[id]?.subscription;
        if (config.paymentMode === 'lava' && sub?.provider === 'lava') return json(response, 200, { canceled: false, manageUrl: 'https://app.lava.top/my-purchases', message: 'Manage and cancel the subscription securely in your lava.top account.' });
        if (config.paymentMode === 'cloudpayments' && sub?.subscriptionId) await cloudRequest(config, '/subscriptions/cancel', { Id: sub.subscriptionId });
        await mutateState(state => { const saved = state.visitors[id]?.subscription; if (saved) { saved.autoRenew = false; saved.canceledAt = new Date().toISOString(); } });
        return json(response, 200, { canceled: true, message: 'Auto-renewal is off. Access remains available through the paid period.' });
      }
      if (request.method === 'GET' && url.pathname === '/api/products') {
        const {etag,payload}=await productCatalog();
        const headers = {etag, 'cache-control':'private, no-cache', 'content-type':'application/json; charset=utf-8'};
        if(request.headers['if-none-match']===etag)return response.writeHead(304,headers).end();
        return response.writeHead(200,headers).end(payload);
      }
      if (request.method === 'POST' && url.pathname.startsWith('/api/webhooks/cloudpayments/')) {
        const text = await rawBody(request);
        if (!validCloudSignature(text, request, config.cloudApiSecret)) return json(response, 401, { code: 13 });
        const data = request.headers['content-type']?.includes('json') ? JSON.parse(text || '{}') : parseForm(text);
        const type = url.pathname.split('/').pop();
        if (type === 'check') {
          const state = await loadState(); const payment = state.payments[String(data.InvoiceId || '')];
          const valid = payment && payment.visitorId === String(data.AccountId || '') && Number(data.Amount) === Number(payment.amount) && String(data.Currency || '').toUpperCase() === payment.currency;
          return json(response, 200, { code: valid ? 0 : 13 });
        }
        if (type === 'pay') await recordCloudPayment(config, data);
        if (type === 'fail') await mutateState(state => { const p = state.payments[String(data.InvoiceId || '')]; if (p) { p.status = 'failed'; p.reason = data.Reason || data.CardHolderMessage; } });
        if (type === 'recurrent') await mutateState(state => { const v = state.visitors[String(data.AccountId || '')]; if (v?.subscription) { v.subscription.subscriptionId = data.Id || v.subscription.subscriptionId; v.subscription.autoRenew = String(data.Status || '').toLowerCase() === 'active'; } });
        return json(response, 200, { code: 0 });
      }
      if (request.method === 'POST' && url.pathname === '/api/webhooks/lava') {
        const text = await rawBody(request); const supplied = String(request.headers['x-api-key'] || '');
        const expected = String(config.lavaWebhookSecret || '');
        const a = Buffer.from(supplied); const b = Buffer.from(expected);
        if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) return json(response, 401, { error: 'Invalid webhook key' });
        const event = JSON.parse(text || '{}'); await recordLavaEvent(config, event);
        return json(response, 200, { ok: true });
      }
      if (request.method === 'POST' && url.pathname === '/api/webhooks/yookassa') {
        const event = await body(request); const paymentId = event.object?.id;
        if (event.event === 'payment.succeeded' && paymentId) await verifyAndActivate(config, paymentId);
        if (event.event === 'payment.canceled' && paymentId) await recordCanceledPayment(config, paymentId);
        return json(response, 200, { ok: true });
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') return json(response, 405, { error: 'Method not allowed.' });
      return serveStatic(request, response);
    } catch (error) {
      if (error instanceof SyntaxError) return json(response, 400, { error: 'Invalid JSON.' });
      console.error(error); return json(response, 500, { error: 'Internal server error.' });
    }
  });
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(port ?? config.port, host, ok); });
  return server;
}

async function startBackgroundJobs(config) {
  if (!config.autoJobs) return;
  const runPromoSync = async () => {
    try { const { syncAllPromos } = await import('./promo-sync.mjs'); await syncAllPromos(); }
    catch (error) { console.error('Автообновление промокодов:', error.message); }
  };
  let productSyncRunning=false;
  const runProductSync = () => {
    if(productSyncRunning)return;
    productSyncRunning=true;
    const child=spawn(process.execPath,[resolve(ROOT,'product-sync.mjs')],{cwd:ROOT,env:process.env,stdio:'inherit'});
    child.once('error',error=>{productSyncRunning=false;console.error('Автообновление товаров:',error.message)});
    child.once('exit',code=>{productSyncRunning=false;if(code)console.error(`Автообновление товаров завершилось с кодом ${code}`)});
  };
  const runRenewals = async () => {
    try { const { runBilling } = await import('./billing.mjs'); const result = await runBilling({ config }); if (result.length) console.log('Автопродления:', result); }
    catch (error) { console.error('Автопродления:', error.message); }
  };
  runPromoSync();
  runProductSync();
  setInterval(runPromoSync, config.promoSyncMinutes * 60_000).unref();
  setInterval(runProductSync, config.promoSyncMinutes * 60_000).unref();
  if (config.paymentMode === 'yookassa') {
    runRenewals();
    setInterval(runRenewals, config.billingMinutes * 60_000).unref();
  }
}

async function selfTest() {
  const config = { port: 0, baseUrl: 'http://localhost', sessionSecret: 'test-secret-that-is-long-enough-123456', priceRub: 10, paymentMode: 'demo' };
  const server = await createApp({ port: 0, config }); const address = server.address(); const base = `http://127.0.0.1:${address.port}`;
  try {
    const catalogResponse = await fetch(base + '/api/catalog'); const cookie = catalogResponse.headers.get('set-cookie').split(';')[0]; const catalog = await catalogResponse.json();
    if (!catalog.promos.length || 'code' in catalog.promos[0]) throw new Error('catalog masking failed');
    const reveal = await fetch(base + '/api/reveal', { method:'POST', headers:{'content-type':'application/json',cookie}, body:JSON.stringify({promoId:catalog.promos[0].id}) });
    if (!reveal.ok || !(await reveal.json()).promo.code) throw new Error('free reveal failed');
    const second = await fetch(base + '/api/reveal', { method:'POST', headers:{'content-type':'application/json',cookie}, body:JSON.stringify({promoId:catalog.promos[0].id}) });
    if (!second.ok || !(await second.json()).promo.code) throw new Error('promo retry failed');
    if (catalog.promos.length > 1) {
      const blocked = await fetch(base + '/api/reveal', { method:'POST', headers:{'content-type':'application/json',cookie}, body:JSON.stringify({promoId:catalog.promos[1].id}) });
      if (blocked.status !== 402) throw new Error('free limit failed');
    }
    const subscribe = await fetch(base + '/api/checkout', { method:'POST', headers:{'content-type':'application/json',cookie}, body:JSON.stringify({email:'test@example.com',consent:true}) });
    if (!(await subscribe.json()).activated) throw new Error('demo subscription failed');
    const unlimited = await fetch(base + '/api/reveal', { method:'POST', headers:{'content-type':'application/json',cookie}, body:JSON.stringify({promoId:catalog.promos[0].id}) });
    if (!unlimited.ok) throw new Error('subscriber access failed');
    const products = await (await fetch(base + '/api/products')).json();
    if (products.products.some(product => 'affiliateUrl' in product)) throw new Error('product links are exposed before selection');
    if (products.products.length) {
      const secondCatalogResponse = await fetch(base + '/api/catalog'); const secondCookie = secondCatalogResponse.headers.get('set-cookie').split(';')[0];
      const pick = await fetch(base + '/api/product/select', { method:'POST', headers:{'content-type':'application/json',cookie:secondCookie}, body:JSON.stringify({productId:products.products[0].id}) });
      if (!pick.ok || !(await pick.json()).url) throw new Error('free product selection failed');
      const secondPick = await fetch(base + '/api/product/select', { method:'POST', headers:{'content-type':'application/json',cookie:secondCookie}, body:JSON.stringify({productId:products.products[0].id}) });
      if (!secondPick.ok) throw new Error('selected product retry failed');
      const crossPick = await fetch(base + '/api/reveal', { method:'POST', headers:{'content-type':'application/json',cookie:secondCookie}, body:JSON.stringify({promoId:catalog.promos[0].id}) });
      if (crossPick.status !== 402) throw new Error('shared free limit failed');
      if (products.products.length > 1) {
        const otherPick = await fetch(base + '/api/product/select', { method:'POST', headers:{'content-type':'application/json',cookie:secondCookie}, body:JSON.stringify({productId:products.products[1].id}) });
        if (otherPick.status !== 402) throw new Error('second product limit failed');
      }
    }
    const cancel = await fetch(base + '/api/subscription/cancel', { method:'POST', headers:{cookie} });
    if (!(await cancel.json()).canceled) throw new Error('cancel failed');
    const privateFile = await fetch(base + '/.env.example'); if (privateFile.status !== 404) throw new Error('private file exposed');
    console.log('SELF_TEST_OK: каталог, 1 бесплатный код, подписка, безлимит, отмена и защита файлов работают.');
  } finally { await new Promise(done => server.close(done)); }
}

const isEntry = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  if (process.argv.includes('--self-test')) selfTest().catch(error => { console.error(error); process.exitCode = 1; });
  else settings().then(async config => {
    const server = await createApp({ config, host: config.host }); const a = server.address();
    console.log(`ОдинКод запущен: http://${a.address}:${a.port}`);
    await startBackgroundJobs(config);
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
