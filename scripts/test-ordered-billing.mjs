// Run from the project root. NORDLINGO_SQL_TOOLS points to a node_modules
// directory with @electric-sql/pglite. All identities, events and providers are local.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const require=createRequire(path.resolve('backend/package.json'));
const netlify=createRequire(path.resolve('netlify/functions/stripe-webhook.js'));
const {PGlite}=await import(pathToFileURL(path.resolve(process.env.NORDLINGO_SQL_TOOLS||'node_modules','@electric-sql/pglite/dist/index.js')));
const db=new PGlite();
const owner='10000000-0000-4000-8000-000000000001', other='10000000-0000-4000-8000-000000000002';
const now=Date.now(),day=86400000;
const date=days=>new Date(now+days*day).toISOString();
const query=async(sql,...args)=>(await db.query(sql,args)).rows;
try{
 await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
 create table public.profiles(id uuid primary key,plan text default 'free',premium_until timestamptz);
 create table public.customers(user_id uuid primary key,stripe_customer_id text not null unique);
 create table public.subscriptions(user_id uuid not null,stripe_subscription_id text unique,stripe_price_id text,
 status text not null,current_period_end timestamptz,cancel_at_period_end boolean not null);
 grant all on all tables in schema public to service_role;`);
 await query("insert into profiles(id) values ($1),($2)",owner,other);
 await db.exec(fs.readFileSync('supabase/migrations/20261215184659_ordered_billing_events.sql','utf8'));
 for(const role of ['anon','authenticated']){
  await db.exec('set role '+role);
  await assert.rejects(query('select * from public.nl_billing_events'),/permission denied/);
  await assert.rejects(query("select public.nl_apply_billing_event($1,'stripe','s','e',1,true,null,'{}')",owner),/permission denied/);
  await db.exec('reset role');
 }
 await db.exec('set role service_role');
 const profile=async(plan,until=null,id=owner)=>{
  const [row]=await query('select plan,premium_until from profiles where id=$1',id);
  assert.deepEqual([row.plan,row.premium_until?.toISOString()??null],[plan,until]);
 };
 const run=async p=>(await query('select public.nl_apply_billing_event($1,$2,$3,$4,$5,$6,$7,$8) ok',
  p.p_owner,p.p_provider,p.p_subscription,p.p_event_id,p.p_event_ms,p.p_active,p.p_until,JSON.stringify(p.p_details)))[0].ok;
 let last,calls=0,sub,dbError,providerError;
 const client={rpc:async(name,params)=>{
  assert.equal(name,'nl_apply_billing_event');calls++;
  if(dbError)return {error:dbError};
  last=params;return {data:await run(params)};
 }};
 const inject=(req,name,exports)=>{const id=req.resolve(name);req.cache[id]={id,loaded:true,exports};};
 for(const req of [require,netlify])inject(req,'@supabase/supabase-js',{createClient:()=>client});
 inject(netlify,'stripe',()=>({webhooks:{constructEvent:body=>JSON.parse(body)},subscriptions:{retrieve:async()=>{if(providerError)throw providerError;return sub;}}}));
 Object.assign(process.env,{REVENUECAT_WEBHOOK_AUTH:'offline-test',VITE_SUPABASE_URL:'https://example.invalid',
  SUPABASE_SERVICE_ROLE_KEY:'local-test',STRIPE_SECRET_KEY:'test',STRIPE_WEBHOOK_SECRET:'test'});
 const express=require('express'),app=express();
 app.use(express.json(),require('./routes/revenuecat'));
 const fetchLocal=require('./testSupport').inProcessFetch(app);
 const rc=async(changes,expected=200)=>{
  const event={app_user_id:owner,original_transaction_id:'mobile',id:'start',store:'PLAY_STORE',
   transaction_id:'new',event_timestamp_ms:now,purchased_at_ms:now-1000,type:'RENEWAL',expiration_at_ms:now+30*day,...changes};
  const reply=await fetchLocal('/',{method:'POST',headers:{authorization:'offline-test','Content-Type':'application/json'},body:JSON.stringify({event})});
  assert.equal(reply.status,expected);
 };
 const handler=netlify('./stripe-webhook.js').handler;
 const stripe=async(id,status,seconds=0,user=owner,key='web',expected=200)=>{
  sub={status,metadata:{userId:user},customer:'cus_'+user,id:key,items:{data:[{price:{id:'recurring'},current_period_end:Math.floor(now/1000)+86400}]}};
  const event={id,created:Math.floor(now/1000)+seconds,type:status==='canceled'?'customer.subscription.deleted':'customer.subscription.updated',data:{object:sub}};
  const reply=await handler({httpMethod:'POST',headers:{},body:JSON.stringify(event)});
  assert.equal(reply.statusCode,expected);
 };
 await rc({id:null},400);assert.equal(calls,0);
 await rc({});await profile('premium',date(30));
 const first=last;
 assert.deepEqual(await Promise.all([run(first),run(first)]),[false,false]);
 await rc({id:'expired',type:'EXPIRATION',event_timestamp_ms:now-1,expiration_at_ms:now-day});
 await rc({id:'short',event_timestamp_ms:now-2,expiration_at_ms:now+5*day});
 await rc({id:'old-cycle',type:'EXPIRATION',event_timestamp_ms:now+1000,purchased_at_ms:now-day,transaction_id:'old',expiration_at_ms:now-day});
 await profile('premium',date(30));
 await stripe('s1','active');await profile('premium');
 await stripe('s0','canceled',-1);await profile('premium');
 await stripe('s2','canceled',1);await profile('premium',date(30));
 await stripe('s2-delayed','active',1);await profile('premium',date(30));
 const previousCalls=calls;
 for(const code of [429,500,'timeout']){
  providerError=Error('simulated Stripe '+code);
  await stripe('network-'+code,'active',2,owner,'web',500);
  assert.equal(calls,previousCalls);
  await profile('premium',date(30));
 }
 providerError=null;
 await stripe('s3','trialing',2);await stripe('s4','active',3,owner,'web2');
 await rc({id:'refund',event_timestamp_ms:now+3000,type:'EXPIRATION',expiration_reason:'CUSTOMER_SUPPORT',expiration_at_ms:now});
 await profile('premium');
 await stripe('s5','canceled',4);await profile('premium');
 await stripe('s6','canceled',5,owner,'web2');await profile('free');
 await rc({});await profile('free');
 await rc({id:'grace',original_transaction_id:'alternative',event_timestamp_ms:now+4000,type:'BILLING_ISSUE',
  expiration_at_ms:now-day,grace_period_expiration_at_ms:now+day});
 await profile('premium',date(1));
 await rc({id:'end-grace',original_transaction_id:'alternative',event_timestamp_ms:now+5000,type:'EXPIRATION',expiration_at_ms:now});
 await profile('free');
 const checkout=await handler({httpMethod:'POST',headers:{},body:JSON.stringify({type:'checkout.session.completed',
  id:'no-subscription',created:Math.floor(now/1000),data:{object:{mode:'payment',client_reference_id:owner,customer:'customer'}}})});
 assert.equal(checkout.statusCode,200);await profile('free');
 await rc({id:'grant',original_transaction_id:'lifetime',type:'NON_RENEWING_PURCHASE',expiration_at_ms:null});
 await profile('premium');
 await rc({id:'cancel',original_transaction_id:'lifetime',event_timestamp_ms:now+5000,type:'CANCELLATION',cancel_reason:'CUSTOMER_SUPPORT',expiration_at_ms:null});
 await profile('free');
 await query("update profiles set plan='premium',premium_until=$1 where id=$2",date(45),other);
 await stripe('legacy1','active',0,other,'legacy');await profile('premium',null,other);
 await stripe('legacy2','canceled',1,other,'legacy');await profile('premium',date(45),other);
 await rc({app_user_id:other,id:'preexisting',type:'EXPIRATION',expiration_at_ms:now-day});
 await profile('premium',date(45),other);
 await assert.rejects(run({...first,p_owner:other,p_provider:'stripe',p_subscription:'web',p_event_id:'mismatch',p_details:{customer:'wrong',status:'active'}}),/owner mismatch/);
 await profile('free');await profile('premium',date(45),other);
 assert.equal((await query('select stripe_customer_id id from customers where user_id=$1',other))[0].id,'cus_'+other);
 dbError=Error('simulated database outage');
 await stripe('error','active',6,owner,'web',500);await rc({id:'error'},500);
 await profile('free');
 await query('delete from profiles where id=$1',owner);
 assert.equal((await query('select * from nl_billing_events where owner_id=$1',owner)).length,0);
 console.log('PASS: real webhook handlers and PostgreSQL migration. Ordering, duplicate delivery, revocation, multiple providers, rollback, legacy, role isolation and deletion.',calls,'RPC attempts.');
}finally{await db.close();}
