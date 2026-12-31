import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { retailReady, retailCategory } from './product-quality.mjs';
import { parseProducts } from './product-sync.mjs';

const dir = await mkdtemp(join(tmpdir(), 'onecode-storefront-'));
process.env.ONECODE_STATE_FILE = join(dir, 'state.json');
process.env.ONECODE_CATALOG_DIR = dir;
const { createApp, mutateState, loadState } = await import('./app-fixed.mjs');
const item = {
  id:'product-1', title:'Running shoes', price:20, inStock:true, merchant:'Store', currency:'USD',
  imageUrl:'https://test.invalid/shoes.jpg',affiliateUrl:'https://test.invalid/products/shoes'
};
const promo = {
  id:'promo-1', merchant:'Example', title:'Welcome · NEW+50', terms:'Use new+50 to claim your offer.',
  audience:'New customers', code:'NEW+50', affiliateUrl:'https://test.invalid/coupon', regions:['US']
};
await writeFile(join(dir,'promos.live.json'), JSON.stringify([promo, {...promo,id:'promo-2',code:'NEXT'}, {...promo,id:'old',validUntil:'2011-01-01'}]));
await writeFile(join(dir,'products.live.json'), JSON.stringify([item,{...item,id:'out',inStock:false}]));
const api = await createApp({port:0,config:{baseUrl:'http://localhost',sessionSecret:'local-test',paymentMode:'lava',priceUsd:5,lavaWebhookSecret:'local-webhook'}});
const base='http://127.0.0.1:'+api.address().port;
after(async()=>{
  await new Promise(resolve=>api.close(resolve));
  await rm(dir,{recursive:true,force:true});
});

async function visit(){
  const response=await fetch(base+'/api/catalog');
  const cookie=response.headers.get('set-cookie').split(';')[0];
  const id=cookie.split('=')[1].split('.')[0];
  const post=(route,data={})=>fetch(base+route,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify(data)});
  const reload=()=>fetch(base+'/api/catalog',{headers:{cookie}}).then(r=>r.json());
  return {id,post,reload,catalog:await response.json()};
}
test('public offer hides code and redirect, same pick reopens after expiry without recording a second selection',async()=>{
  const {post,id,catalog,reload}=await visit();
  assert.equal(catalog.promos.length,2);
  assert.doesNotMatch(JSON.stringify(catalog.promos[0]),/new\+50|test\.invalid/i);
  assert.deepEqual(catalog.promos[0].regions,['US']);
  const pick=()=>post('/api/reveal',{promoId:promo.id}).then(r=>r.json());
  assert.equal((await pick()).promo.code,promo.code);
  await mutateState(s=>{s.visitors[id].startedAt='2020-01-01T00:00:00Z'});
  assert.equal((await reload()).session.freePromoId,promo.id);
  assert.equal((await pick()).promo.url,promo.affiliateUrl);
  assert.equal((await post('/api/reveal',{promoId:'promo-2'})).status,402);
  assert.equal((await post('/api/product/select',{productId:item.id})).status,402);
  assert.equal((await loadState()).events.filter(e=>e.visitorId===id&&e.type==='promo_reveal').length,1);
});
test('retail filter requires affirmative stock and an explicit single unit on wholesale listings',()=>{
  assert.equal(retailReady(item),true);
  assert.equal(retailReady({...item,inStock:null}),false);
  assert.equal(retailReady({...item,minOrder:1000}),false);
  assert.equal(retailReady({...item,merchant:'Alibaba'}),false);
  const input='<offer id="12" available="true"><name>Phone</name><min_order_quantity>1</min_order_quantity><price>100</price><url>https://www.alibaba.com/product-detail/phone_7.html</url><picture>https://test.invalid/phone.jpg</picture></offer>';
  assert.equal(retailReady(parseProducts(input,'Alibaba')[0]),true);
  assert.equal(parseProducts(input.replace('>1<','>1000<'),'Alibaba').length,0);
  assert.equal(retailCategory('','Sapphire engagement ring'),'Jewelry & Watches');
  assert.equal(retailCategory('','Steel Anvil'),'Tools & DIY');
  assert.equal(retailCategory('','Ford Rear Tailgate Cable'),'Automotive');
});
test('same snapshot returns 304, sold-out items are not selectable and product links stay private', async()=>{
  const r=await fetch(base+'/api/products');
  const {products}=await r.json();assert.equal(products.length,1);assert.ok(!('affiliateUrl' in products[0]));
  const cached=await fetch(base+'/api/products',{headers:{'if-none-match':r.headers.get('etag')}});
  assert.equal(cached.status,304);
  const {post,reload}=await visit();
  assert.equal((await post('/api/product/select',{productId:'out'})).status,404);
  assert.equal((await reload()).session.freeClaimed,false);
  const pick=()=>post('/api/product/select',{productId:item.id}).then(r=>r.json());
  assert.equal((await pick()).url,item.affiliateUrl);
  assert.equal((await reload()).session.freeProductId,item.id);
  assert.equal((await pick()).url,item.affiliateUrl);
  assert.equal((await post('/api/reveal',{promoId:promo.id})).status,402);
});
test('concurrent product and coupon confirmation spend only one pick',async()=>{
  const {post}=await visit();
  const results=await Promise.all([post('/api/reveal',{promoId:promo.id}),post('/api/product/select',{productId:item.id})]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,402]);
});
test('expired free session survives reload and declines a new selection',async()=>{
  const {post,reload,id}=await visit();
  await mutateState(s=>{s.visitors[id].startedAt='2020-01-01T00:00:00Z'});
  assert.equal((await reload()).session.expiresAt,'2020-01-01T00:03:00.000Z');
  assert.equal((await post('/api/reveal',{promoId:promo.id})).status,402);
  assert.equal((await post('/api/product/select',{productId:item.id})).status,402);
});
test('Lava pending, failed and confirmed callbacks stay local and do not duplicate access',async()=>{
  const {post,reload,id}=await visit();
  const contractId='test-payment',email='shopper@example.invalid';
  await mutateState(s=>{
    s.visitors[id].pendingPaymentId=contractId;
    s.payments[contractId]={provider:'lava',visitorId:id,status:'pending',email};
  });
  const verify=()=>post('/api/payment/verify').then(r=>r.json());
  const notify=(eventType,key='local-webhook')=>fetch(base+'/api/webhooks/lava',{method:'POST',headers:{'x-api-key':key},body:JSON.stringify({eventType,contractId,buyer:{email},amount:5,currency:'USD'})});
  assert.equal((await verify()).pending,true);
  assert.equal((await notify('payment.success','invalid')).status,401);
  assert.equal((await verify()).activated,false);
  await notify('payment.failed');assert.equal((await verify()).failed,true);
  await notify('payment.success');assert.equal((await verify()).activated,true);
  const active=(await reload()).session;
  assert.equal(active.subscribed,true);
  assert.deepEqual(Object.keys(active.subscription).sort(),['autoRenew','expiresAt']);
  await notify('payment.success');await notify('payment.failed');
  assert.equal((await reload()).session.subscription.expiresAt,active.subscription.expiresAt);
  assert.equal((await loadState()).payments[contractId].status,'succeeded');
  assert.equal((await post('/api/reveal',{promoId:promo.id})).status,200);
  assert.equal((await post('/api/product/select',{productId:item.id})).status,200);
});
test('storefront resources are served and data files remain private',async()=>{
  for(const name of ['shop.css','catalog.js','locale.js'])assert.equal((await fetch(base+'/'+name)).status,200);
  assert.equal((await fetch(base+'/data/state.json')).status,404);
});
