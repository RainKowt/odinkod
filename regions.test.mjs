import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  admitadRegions, allowsRegion, fetchAdmitadCoupons, isCurrentPromo, normalizeCoupons, promoRegions
} from './admitad-sync.mjs';
import { mergePromos, normalizePartnerFeed, syncAllPromos } from './promo-sync.mjs';

const now = new Date('2026-09-10T12:00:00Z');
const coupon = (id, promocode, extra = {}) => ({
  id, promocode, status: 'active', campaign: { name: 'Test Store' }, ...extra
});
const page = (results, count) => Response.json({ results, _meta: { count } });
const regionOf = url => new URL(url).searchParams.get('region');

test('default countries, legacy single-country setting and explicit override', () => {
  assert.deepEqual(admitadRegions({}), ['US', 'RU']);
  assert.deepEqual(admitadRegions({ ADMITAD_REGION: 'us' }), ['US']);
  assert.deepEqual(admitadRegions({ ADMITAD_REGION: 'US', ADMITAD_REGIONS: ' ru, RU ' }), ['RU']);
  assert.throws(() => admitadRegions({ ADMITAD_REGIONS: 'USA, RU' }));
});

test('one OAuth exchange and separate website queries merge only equal IDs and codes', async () => {
  const calls = [];
  const rows = await fetchAdmitadCoupons({
    clientId: 'test-client', clientSecret: 'test-secret', website: '123', now,
    fetchImpl: async (url, options) => {
      calls.push(String(url));
      if (String(url).endsWith('/token/')) return Response.json({ access_token: 'test-access' });
      assert.equal(options.headers.authorization, 'Bearer test-access');
      assert.equal(url.pathname, '/coupons/website/123/');
      const country = regionOf(url);
      return page([
        coupon(1, 'SHARED'), coupon(2, 'SHARED'), coupon(3, country === 'US' ? 'SPRING' : 'AUTUMN'),
        coupon(4, 'LOCAL', { regions: ['RU'] }), coupon(5, 'FRANCE', { regions: ['FR'] })
      ]);
    }
  });
  assert.deepEqual(calls.map(regionOf), [null, 'US', 'RU']);
  assert.deepEqual(rows.filter(p => p.code === 'SHARED').map(p => p.regions), [['US', 'RU'], ['US', 'RU']]);
  assert.deepEqual(rows.find(p => p.code === 'SPRING').regions, ['US']);
  assert.deepEqual(rows.find(p => p.code === 'AUTUMN').regions, ['RU']);
  assert.deepEqual(rows.find(p => p.code === 'LOCAL').regions, ['RU']);
  assert.equal(rows.length, 5);
  assert.equal(new Set(rows.map(p => p.id)).size, rows.length);
  assert.ok(rows.every(p => !p.id.includes(p.code)));
  assert.equal(mergePromos([rows, rows]).length, rows.length);
});

test('regional restrictions can narrow but never expand an API response', () => {
  const raw = [
    coupon(1, 'A', { description: '*Not available: CA, US' }),
    coupon(2, 'B', { description: 'Не доступно в России' }),
    coupon(3, 'C', { description: 'Region: NO,NZ,SK,PT,CZ,HU,GR,RO,IE,BG,HR,RS,AL,LT,JP,KR' }),
    coupon(4, 'D', { name: 'US New User Code: save on orders over $80' }),
    coupon(5, 'E', { description: 'Region: RU, US<br>Not available: RU' }),
    coupon(6, 'F', { regions: ['US', 'RU'], excluded_regions: ['US'] }),
    coupon(7, 'G', { regions: ['US'], description: 'Только для РФ' })
  ];
  assert.deepEqual(normalizeCoupons(raw, now, 'US').map(p => p.code), ['B', 'D', 'E']);
  assert.deepEqual(normalizeCoupons(raw, now, 'RU').map(p => p.code), ['A', 'F']);
  assert.equal(allowsRegion({ terms: 'Not available: United States, CA' }, 'US'), false);
  assert.equal(allowsRegion({ terms: 'Excluded countries: RU' }, 'US'), true);
  assert.deepEqual(promoRegions({ terms: 'Region: US, RU. Except RU.' }), ['US']);
  assert.deepEqual(promoRegions({ terms: 'Not available: RU' }), []);
});

test('only active, nonempty codes in the current window survive normalization and reload', () => {
  const rows = normalizeCoupons([
    coupon(1, 'SOON', { date_start: '2026-09-10T12:00:01Z' }),
    coupon(2, 'EXPIRED', { date_end: now.toISOString() }),
    coupon(3, ' BAD ', { date_end: '2026-02-31' }),
    coupon(4, '   '), coupon(5, 'OLD', { status: 'expired' }),
    coupon(6, ' DAY ', { date_end: '2026-09-10' }),
    coupon(7, 'TIME', { date_start: now.toISOString(), date_end: '2026-09-10T15:15:00+03:00' })
  ], now, 'RU');
  assert.deepEqual(rows.map(p => p.code), ['DAY', 'TIME']);
  assert.equal(isCurrentPromo(rows[0], new Date('2026-09-11T00:00:00Z')), false);
  assert.equal(isCurrentPromo(rows[1], new Date('2026-09-10T12:15:00Z')), false);
  assert.equal(isCurrentPromo(rows[1], new Date('2026-09-10T12:14:59Z')), true);
});

test('unknown partner geography stays unknown, even when the code matches an Admitad coupon', () => {
  assert.deepEqual(normalizeCoupons([coupon(2, 'SAME')], now)[0].regions, []);
  const approved = normalizePartnerFeed([{ id: 'a', merchant: 'Test Store', code: 'SAME' }], 'Approved', now);
  const us = normalizeCoupons([coupon(2, 'SAME')], now, 'US');
  assert.deepEqual(mergePromos([approved, us]).map(p => p.regions), [[], ['US']]);
});

test('a fresh exclusion takes precedence over a stale region on the same ID and code', async () => {
  const previous = normalizeCoupons([coupon(5, 'LOCAL'), coupon(6, 'RESTRICTED'), coupon(7, 'EXPIRED')], now, 'US');
  const rows = await fetchAdmitadCoupons({
    token: 'test', website: '123', now, previous,
    fetchImpl: async url => regionOf(url) === 'US' ? new Response('', { status: 503 }) :
      page([coupon(5, 'LOCAL', { description: 'Not available: US' }),
        coupon(6, 'RESTRICTED', { regions: ['RU'] }), coupon(7, 'EXPIRED', { status: 'expired' })])
  });
  assert.deepEqual(rows.map(row => row.regions), [['RU'], ['RU']]);
});

test('a later page is requested using raw result count, including filtered rows', async () => {
  const calls = [];
  const rows = await fetchAdmitadCoupons({
    token: 'test', website: '123', now, region: 'RU',
    fetchImpl: async url => {
      calls.push([regionOf(url), url.searchParams.get('offset')]);
      return calls.length === 1 ? page([coupon(1, 'SKIP', { status: 'expired' })], 2) : page([coupon(2, 'LIVE')], 2);
    }
  });
  assert.deepEqual(calls, [['RU', null], ['RU', '1']]);
  assert.deepEqual(rows.map(row => row.code), ['LIVE']);
});

test('failed region retains its valid share, a successful empty response removes it', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'onecode-promos-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const snapshot = async () => JSON.parse(await readFile(join(dataDir, 'promos.live.json'), 'utf8'));
  const env = { ADMITAD_ACCESS_TOKEN: 'test', ADMITAD_WEBSITE_ID: '123' };
  const logger = { log() {}, warn() {} };
  const run = (now, fetchImpl) => syncAllPromos({ dataDir, env, now, fetchImpl, logger });
  await run(now, async url => page([
    coupon(1, 'BOTH'), coupon(2, regionOf(url) === 'US' ? 'US10' : 'RU10'),
    coupon(3, 'AGING', { date_end: '2026-09-10T12:15:00Z' })
  ]));
  const later = new Date('2026-09-11T12:00:00Z');
  const updated = await run(later, async url => regionOf(url) === 'US' ?
    page([coupon(2, 'US20')]) : new Response('', { status: 503 }));
  assert.equal(updated.errors.length, 1);
  assert.match(updated.errors[0], /RU.*503/);
  const rows = await snapshot();
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.find(p => p.code === 'BOTH').regions, ['RU']);
  assert.deepEqual(rows.find(p => p.code === 'US20').regions, ['US']);
  assert.equal(rows.find(p => p.code === 'RU10').verifiedAt, '2026-09-10');
  assert.equal(new Set(rows.map(p => p.id)).size, rows.length);
  await run(later, async url => regionOf(url) === 'US' ? page([]) : Response.json({ error: 'bad response' }));
  assert.deepEqual((await snapshot()).map(p => p.code).sort(), ['BOTH', 'RU10']);
  await run(later, async () => page([]));
  assert.deepEqual(await snapshot(), []);
  const approvedFile = join(dataDir, 'promos.approved.json');
  const approved = JSON.stringify([{ merchant: 'Verified store', code: 'MANUAL' }]);
  await writeFile(approvedFile, approved);
  await run(later, async () => { throw new Error('offline'); });
  assert.deepEqual((await snapshot()).map(p => p.regions), [[]]);
  assert.equal(await readFile(approvedFile, 'utf8'), approved);
});
