import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {authenticatedLevelLoader} from '../src/data/sessionLevelLoader.js';
import {createCourseRepository} from '../src/data/courseRepository.js';
function fixture(){
 const listeners=new Set();
 const auth={onAuthStateChange(fn){
  listeners.add(fn);
  return {data:{subscription:{unsubscribe:()=>listeners.delete(fn)}}};
 }};
 return {auth,listeners,send:(token,extra={})=>{
  const session=token?{user:{id:'learner'},access_token:token,...extra}:null;
  for(const fn of listeners)fn(token?'SIGNED_IN':'SIGNED_OUT',session);
 }};
}
test('bundled level pins immediately. Guest, expired session and same-tick logout never fetch',async()=>{
 const {auth,send,listeners}=fixture();
 let calls=0;
 const saved=new Map();
 const manifest={courseId:'nb-general',learningLanguage:'nb',version:'2026.2',levels:{A1:{lessons:[]}}};
 const repository=createCourseRepository({manifest,storage:{getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)},
  fetchLevel:authenticatedLevelLoader(auth,async(level,supportLanguage)=>{
   calls++;
   if(calls===1)throw Object.assign(Error('expired'),{status:401});
   return {formatVersion:1,courseId:manifest.courseId,version:manifest.version,level,supportLanguage,
    items:[{kind:'level',payload:{code:level,curriculumVersion:manifest.version,sections:[]},strings:{}}]};
  })});
 const pinned={},get=()=>repository.level('A1',{learningLanguage:'nb',supportLanguage:'ro'},pinned);
 assert.equal(get(),pinned);assert.equal(get(),pinned);assert.equal(listeners.size,1);
 send(null);send('anonymous',{user:{id:'a',is_anonymous:true}});await wait(10);
 send('expired',{expires_at:1});await wait(10);
 send('a');send(null);await wait(10);assert.equal(calls,0);
 send('b');await wait(10);send('b');get();await wait(10);assert.equal(calls,1);
 send('c');await repository.refresh('A1','ro');
 assert.equal(saved.size,1);assert.equal(calls,2);assert.equal(get(),pinned);assert.equal(listeners.size,0);
});
test('a token refreshed during the first request is retried once and listeners are released',async()=>{
 const {auth,send,listeners}=fixture();let calls=0;
 const load=authenticatedLevelLoader(auth,async()=>{
  send('replacement'+(++calls));throw Object.assign(Error('expired'),{code:'PGRST301'});
 });
 const pending=load();send('initial');
 await assert.rejects(pending,/expired/);assert.equal(calls,2);assert.equal(listeners.size,0);
});
test('six simultaneous levels resume once with the same refreshed session',async()=>{
 const {auth,send,listeners}=fixture();
 const seen=new Map();
 const load=authenticatedLevelLoader(auth,async level=>{
  const attempt=(seen.get(level)||0)+1;seen.set(level,attempt);
  if(attempt===1)throw Object.assign(Error('expired'),{status:401});
  return level;
 });
 const levels=['A1','A2','B1','B2','C1','C2'];
 const batch=Promise.all(levels.map(level=>load(level)));
 send('expired');await wait(15);send(null);await wait(15);
 assert.deepEqual([...seen.values()],[1,1,1,1,1,1]);
 send('replacement');send('replacement');
 assert.deepEqual(await batch,levels);assert.equal(listeners.size,0);
 assert.deepEqual([...seen.values()],[2,2,2,2,2,2]);
});
test('an ordinary server failure does not cause a login loop',async()=>{
 const {auth,send,listeners}=fixture();let calls=0;
 const pending=authenticatedLevelLoader(auth,async()=>{calls++;throw Error('offline');})();
 send('a');await assert.rejects(pending,/offline/);send('b');assert.equal(calls,1);assert.equal(listeners.size,0);
});
