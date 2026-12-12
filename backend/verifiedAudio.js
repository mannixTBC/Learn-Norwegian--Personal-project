const {spawn}=require('node:child_process');
const {mkdtemp,writeFile,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const rate=16000, bytesPerSecond=rate*2;
const failure=(code,status=400)=>Object.assign(new Error(status===400
  ? 'Înregistrarea este invalidă sau prea mare.'
  : 'Serviciul de transcriere nu răspunde momentan.'),{code,status});

// Count actual decoded samples. Only these samples are sent to the paid provider.
// Phone M4A needs seekable input when its index follows the audio.
async function verifiedAudio(audio,maxSeconds,signal){
 if(!Buffer.isBuffer(audio)||audio.length<100||audio.length>5_000_000)throw failure('STT_AUDIO_INVALID');
 if(signal?.aborted)throw failure('STT_CANCELLED',499);
 const dir=await mkdtemp(join(tmpdir(),'nord-stt-'));
 try{
  const input=join(dir,'recording');
  await writeFile(input,audio,{flag:'wx',mode:0o600});
  const samples=await new Promise((resolve,reject)=>{
   if(signal?.aborted)return reject(failure('STT_CANCELLED',499));
   const child=spawn('ffmpeg',['-nostdin','-v','error','-xerror','-max_alloc','33554432',
     '-protocol_whitelist','file','-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,ogg,wav,mp3,aac',
     '-threads','1','-i',input,'-map','0:a:0','-vn','-sn','-dn','-ac','1','-ar',String(rate),'-f','s16le','pipe:1'],
    {windowsHide:true,stdio:['ignore','pipe','ignore']});
   let length=0,error;
   const chunks=[];
   function stop(reason){if(!error){error=reason;child.kill('SIGKILL');}}
   const cancel=()=>stop(failure('STT_CANCELLED',499));
   const timeout=setTimeout(()=>stop(failure('STT_DECODE_TIMEOUT',503)),12000);
   signal?.addEventListener('abort',cancel,{once:true});
   child.on('error',()=>{error??=failure('STT_DECODE_UNAVAILABLE',503);});
   child.stdout.on('error',()=>stop(failure('STT_AUDIO_INVALID')));
   child.stdout.on('data',chunk=>{
    if(error)return;
    length+=chunk.length;
    if(length>maxSeconds*bytesPerSecond)return stop(failure('STT_DURATION'));
    chunks.push(chunk);
   });
   child.once('close',code=>{
    clearTimeout(timeout);signal?.removeEventListener('abort',cancel);
    if(error)return reject(error);
    if(code!==0||length%2)return reject(failure('STT_AUDIO_INVALID'));
    if(length<0.4*bytesPerSecond)return reject(failure('STT_DURATION'));
    resolve(Buffer.concat(chunks,length));
   });
  });
  const header=Buffer.alloc(44);
  header.write('RIFF');header.writeUInt32LE(36+samples.length,4);header.write('WAVEfmt ',8);
  header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);
  header.writeUInt32LE(rate,24);header.writeUInt32LE(bytesPerSecond,28);
  header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);
  header.write('data',36);header.writeUInt32LE(samples.length,40);
  return {wav:Buffer.concat([header,samples]),seconds:samples.length/bytesPerSecond};
 }finally{
  await rm(dir,{recursive:true,force:true,maxRetries:2});
 }
}
module.exports={verifiedAudio};
