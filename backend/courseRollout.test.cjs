const {test}=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {languageMiddleware,catalog}=require('./languageContext');
const {prepareCourseSession}=require('./courseRuntime.cjs');
const {inProcessFetch}=require('./testSupport');

test('Norwegian 2026.2 keeps bundled translations and never switches course versions',async()=>{
 process.env.NORDLINGO_COURSE_DATABASE='true';
 delete process.env.SUPABASE_SERVICE_ROLE_KEY;
 const app=express();
 app.get('/check',languageMiddleware,async(req,res)=>{
  req.userId='learner';
  try{res.json(await prepareCourseSession(req,{level:req.query.level},'scenario'));}
  catch(error){res.status(error.status||500).json({error:error.message});}
 });
 const call=inProcessFetch(app);
 for(const pair of catalog.releasedPairs.filter(pair=>pair.startsWith('nb:'))){
  const support=pair.split(':')[1];
  const headers={'X-NordLingo-Learning-Language':'nb','X-NordLingo-Support-Language':support};
  for(const level of ['A1','A2','B1','B2','C1','C2']){
   const reply=await call('/check?level='+level,{headers});
   if(support==='ro'){assert.equal(reply.status,503);continue;}
   assert.equal(reply.status,200);
   const {course}=await reply.json();
   assert.equal(course.version,'2026.2');assert.equal(course.level,level);
   assert.equal(course.languages.supportLanguage,support);assert.equal(course.retrievalEnabled,false);
  }
 }
});
