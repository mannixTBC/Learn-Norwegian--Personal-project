const {test}=require('node:test');
const assert=require('node:assert/strict');
// A signed-in session for the speech function; the refusal path is tested below.
const auth=require('./middleware/authSupabaseUser');
let sessionUser={id:'speech-test-user'};
auth.getSupabase=()=>({auth:{getUser:async token=>token==='good-token'&&sessionUser?{data:{user:sessionUser},error:null}:{data:{user:null},error:new Error('bad')}}});
test('lesson audio selects roles, caches audio, validates input and preserves provider errors',async()=>{
  process.env.CARTESIA_API_KEY='test-key';process.env.CARTESIA_VOICE_ID='anna-test';
  const original=global.fetch;const calls=[];
  global.fetch=async(url,options)=>{calls.push(JSON.parse(options.body));return new Response(Buffer.from('audio'));};
  try{
    const {handler}=require('../netlify/functions/speech');
    const request=(body)=>handler({httpMethod:'POST',headers:{authorization:'Bearer good-token'},body:JSON.stringify(body)});
    const a=await request({provider:'cartesia',text:'Hei!',voice:'female'});
    assert.equal(a.statusCode,200);assert.equal(a.headers['X-Audio-Provider'],'cartesia');
    assert.equal(calls[0].voice,'anna-test');assert.equal(calls[0].locale,'no-NO');
    assert.equal(calls[0].generation_config.speed,0.85);
    assert.equal(Buffer.from(a.body,'base64').toString(),'audio');
    const cached=await request({provider:'cartesia',text:'Hei!',voice:'female'});
    assert.equal(cached.headers['X-Audio-Provider'],'cartesia-cache');assert.equal(calls.length,1);
    await request({provider:'cartesia',text:'Hei!',voice:'male'});
    assert.notEqual(calls[1].voice,calls[0].voice);
    assert.equal(calls[1].generation_config.speed,0.94);
    assert.equal((await request({provider:'cartesia',text:' '})).statusCode,400);
    assert.equal((await request({provider:'cartesia',text:'x'.repeat(3001)})).statusCode,413);
    assert.equal((await request({provider:'cartesia',text:'Hei',learningLanguage:'xx',supportLanguage:'ro'})).statusCode,400);
    global.fetch=async()=>new Response('private upstream details',{status:401});
    const failed=await request({provider:'cartesia',text:'Different text'});
    assert.equal(failed.statusCode,502);assert.ok(!failed.body.includes('private upstream'));
  }finally{global.fetch=original;delete process.env.CARTESIA_API_KEY;delete process.env.CARTESIA_VOICE_ID;}
});

test('speech refuses callers without a session before any paid request',async()=>{
  process.env.CARTESIA_API_KEY='test-key';
  const original=global.fetch;let calls=0;global.fetch=async()=>{calls++;return new Response(Buffer.from('audio'));};
  try{
    const {handler}=require('../netlify/functions/speech');
    const none=await handler({httpMethod:'GET',headers:{},queryStringParameters:{text:'Hei',provider:'cartesia'}});
    assert.equal(none.statusCode,401);
    const bad=await handler({httpMethod:'GET',headers:{},queryStringParameters:{text:'Hei',provider:'cartesia',token:'stolen'}});
    assert.equal(bad.statusCode,401);
    const viaQuery=await handler({httpMethod:'GET',headers:{},queryStringParameters:{text:'Hei query',provider:'cartesia',token:'good-token'}});
    assert.equal(viaQuery.statusCode,200,'<audio src> playback may carry the token in the URL');
    assert.equal(calls,1);
  }finally{global.fetch=original;delete process.env.CARTESIA_API_KEY;}
});
