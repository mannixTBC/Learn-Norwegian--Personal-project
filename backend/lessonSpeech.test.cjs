const {test}=require('node:test');
const assert=require('node:assert/strict');
test('lesson audio selects roles, caches audio, validates input and preserves provider errors',async()=>{
  process.env.CARTESIA_API_KEY='test-key';process.env.CARTESIA_VOICE_ID='anna-test';
  const original=global.fetch;const calls=[];
  global.fetch=async(url,options)=>{calls.push(JSON.parse(options.body));return new Response(Buffer.from('audio'));};
  try{
    const {handler}=require('../netlify/functions/speech');
    const request=(body)=>handler({httpMethod:'POST',body:JSON.stringify(body)});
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
test('silence is removed from the start of a sentence in whole frames, and anything else is left alone',()=>{
  const {withoutLead}=require('./lessonSpeech');
  // 44.1 kHz, 128 kbps frames of 417 bytes, about 26 ms each.
  const frame=(fill)=>{const b=Buffer.alloc(417,fill);b[0]=0xff;b[1]=0xfb;b[2]=0x90;b[3]=0x64;return b;};
  const info=frame(0);info.write('Info',36,'latin1');
  const tag=Buffer.concat([Buffer.from('ID3'),Buffer.from([4,0,0,0,0,0,10]),Buffer.alloc(10)]);
  const audio=Buffer.concat([tag,info,...[1,2,3,4,5,6,7,8].map(frame)]);
  const cut=withoutLead(audio,110);
  assert.equal(audio.length-cut.length,4*417);
  assert.ok(cut.subarray(0,tag.length+417).equals(audio.subarray(0,tag.length+417)));
  assert.equal(cut[tag.length+417+4],5);
  assert.equal(withoutLead(audio,0),audio);
  assert.equal(withoutLead(audio,10),audio);
  assert.equal(withoutLead(audio,10000),audio);
  const other=Buffer.alloc(900,7);
  assert.equal(withoutLead(other,110),other);
});
