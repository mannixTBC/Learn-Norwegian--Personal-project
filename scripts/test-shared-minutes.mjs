// The monthly minutes shared by Live and dialogue, on a real local Postgres.
// Run with NORDLINGO_SQL_TOOLS set to a node_modules directory with @electric-sql/pglite.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const {PGlite}=await import(pathToFileURL(path.resolve(process.env.NORDLINGO_SQL_TOOLS||'node_modules','@electric-sql/pglite/dist/index.js')));
const db=new PGlite(),id=n=>`11111111-1111-4111-8111-${String(n).padStart(12,'0')}`;
const migration=name=>db.exec(fs.readFileSync(path.join(root,'supabase/migrations',name),'utf8'));
try{
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;
  create table auth.users(id uuid primary key);create table public.chat_daily_usage(user_id uuid,usage_date date,request_count int,updated_at timestamptz);
  grant usage on schema public to anon,authenticated,service_role;`);
 await migration('20261212195029_nora_voice_usage.sql');
 await db.query('insert into auth.users values($1),($2)',[id(1),id(2)]);
 const meter=async(owner,action,session=null,trial=false)=>(await db.query('select public.nl_meter_voice($1,$2,$3,$4) v',[owner,action,session,trial])).rows[0].v;
 const record=async(owner,session,command,seconds)=>(await db.query('select public.nl_record_dialogue_usage($1,$2,$3,$4) v',[owner,session,command,seconds])).rows[0].v;
 // Live minutes already used before the change stay used.
 await meter(id(1),'reserve',id(10));await meter(id(1),'connect',id(10));
 const before=(await meter(id(1),'finish',id(10))).usedSeconds;assert.ok(before>=1);
 await migration('20261224120000_shared_voice_minutes.sql');
 await db.exec('set role service_role');
 assert.equal((await meter(id(1),'status')).usedSeconds,before);

 assert.equal(await record(id(1),id(20),'c1',90),true);
 assert.equal(await record(id(1),id(20),'c1',90),false);
 assert.equal(await record(id(1),id(21),'c1',10),true);
 assert.equal((await meter(id(1),'status')).usedSeconds,before+100);
 assert.equal((await meter(id(2),'status')).usedSeconds,0,'another account is untouched');

 // Dialogue shortens the next call, and a full month refuses both.
 for(let left=24000-before-100-300,n=0;left>0;left-=900)await record(id(1),id(22),'n'+n++,Math.min(900,left));
 const call=await meter(id(1),'reserve',id(11));
 assert.equal(call.maxSeconds,300);assert.equal(call.remainingSeconds,0,'an open call holds its minutes against dialogue too');
 const cancelled=await meter(id(1),'cancel',id(11));assert.equal(cancelled.remainingSeconds,300);
 await record(id(1),id(23),'last',400);
 const full=await meter(id(1),'reserve',id(12));
 assert.equal(full.maxSeconds,0);assert.equal(full.remainingSeconds,0);
 assert.equal((await meter(id(1),'reserve',id(13),true)).maxSeconds,180,'the free trial is separate');

 // A new month starts from zero.
 await db.exec("reset role;update public.nl_live_usage set period_start=period_start-interval '1 month';update public.nl_dialogue_usage set period_start=period_start-interval '1 month';set role service_role");
 assert.equal((await meter(id(1),'status')).remainingSeconds,24000);
 await assert.rejects(record(id(1),id(24),'bad',0));
 for(const role of ['anon','authenticated']){
  await db.exec('reset role;set role '+role);
  await assert.rejects(record(id(2),id(25),'x',1),/permission denied/);
  await assert.rejects(db.query('select * from public.nl_dialogue_usage'),/permission denied/);
  await assert.rejects(meter(id(2),'status'),/permission denied/);
 }
 await db.exec('reset role');await db.query('delete from auth.users where id=$1',[id(1)]);
 assert.equal((await db.query('select count(*)::int n from public.nl_dialogue_usage')).rows[0].n,0);
 console.log('Shared minutes: one balance, no double count, sized calls, refusal, monthly reset, private and deleted with the account.');
}finally{await db.close();}
