const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const express=require('express');
const root=path.resolve(__dirname, '..');
const {inProcessFetch}=require(path.join(root,'testSupport'));
const auth=require(path.join(root,'middleware/authSupabaseUser'));
const originalAuth=auth.requireAuth;
auth.requireAuth=(req,res,next)=>{
 if(req.headers.authorization!=='Bearer stt-test')return res.status(401).json({error:'Authentication required'});
 req.userId='stt-test-user';next();
};
const transcription=require(path.join(root,'routes/transcription'));
auth.requireAuth=originalAuth;

test('authenticated mobile M4A reaches Deepgram; rejected requests never call a provider',async t=>{
 const before={key:process.env.DEEPGRAM_API_KEY,provider:process.env.VOICE_STT_PROVIDER,region:process.env.DEEPGRAM_REGION},realFetch=global.fetch;
 t.after(()=>{global.fetch=realFetch;for(const[name,key]of [['DEEPGRAM_API_KEY','key'],['VOICE_STT_PROVIDER','provider'],['DEEPGRAM_REGION','region']]){if(before[key]===undefined)delete process.env[name];else process.env[name]=before[key];}});
 process.env.DEEPGRAM_API_KEY='synthetic-deepgram-key';process.env.VOICE_STT_PROVIDER='deepgram';process.env.DEEPGRAM_REGION='eu';
 const app=express();app.use('/api/transcription',express.json({limit:'1400kb'}),transcription);
 const send=inProcessFetch(app),audio={audioBase64:Buffer.alloc(200,1).toString('base64'),mimeType:'audio/mp4',duration:2,language:'nb-NO'};
 const request=(body=audio,token='stt-test')=>send('http://local/api/transcription',{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)});
 let calls=0;global.fetch=async(url,options)=>{calls++;assert.match(url,/^https:\/\/api\.eu\.deepgram\.com\/v1\/listen/);assert.equal(options.body.length,200);return {ok:true,json:async()=>({results:{channels:[{alternatives:[{transcript:'Hvor er bussen?',words:[]}]}]}})};};
 assert.equal((await request(audio,null)).status,401);assert.equal((await request({...audio,duration:80})).status,400);assert.equal(calls,0);
 const result=await request();assert.equal(result.status,200);assert.equal(result.headers.get('Cache-Control'),'no-store');
 assert.equal((await result.json()).text,'Hvor er bussen?');assert.equal(calls,1);
 delete process.env.DEEPGRAM_API_KEY;assert.equal((await request()).status,503);assert.equal(calls,1);
});
