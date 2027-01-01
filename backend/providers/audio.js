'use strict';
// ffmpeg, already part of the server's image: any provider's audio becomes the MP3 the
// app plays, and the phone's recording becomes raw samples while it is still arriving.
const {spawn} = require('node:child_process');
const SAFE = ['-nostdin', '-v', 'error', '-max_alloc', '33554432', '-protocol_whitelist', 'pipe'];
const failure = () => Object.assign(new Error('Sunetul primit nu a putut fi citit.'), {status: 502, code: 'AUDIO_DECODE'});

function toMp3(audio, {format, sampleRate}, signal) {
  const input = format === 'pcm' ? ['-f', 's16le', '-ar', String(sampleRate), '-ac', '1'] : ['-format_whitelist', 'wav,mp3,ogg,flac,aac'];
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', [...SAFE, ...input, '-i', 'pipe:0', '-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '1', '-ar', '44100', '-b:a', '128k', '-f', 'mp3', 'pipe:1'],
      {windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']});
    const parts = [];
    let size = 0;
    const stop = () => child.kill('SIGKILL');
    const timer = setTimeout(stop, 12_000);
    signal?.addEventListener('abort', stop, {once: true});
    child.on('error', () => {});
    child.stdin.on('error', () => {});
    child.stdout.on('data', chunk => { if ((size += chunk.length) > 12_000_000) stop(); else parts.push(chunk); });
    child.once('close', code => {
      clearTimeout(timer); signal?.removeEventListener('abort', stop);
      if (code === 0 && size) resolve(Buffer.concat(parts, size)); else reject(failure());
    });
    child.stdin.end(audio);
  });
}

// 16-bit mono samples at 16 kHz, part by part. done(ok) is called once, after the last part.
function liveSamples(onSamples, done) {
  const child = spawn('ffmpeg', [...SAFE, '-probesize', '2048', '-analyzeduration', '0', '-format_whitelist', 'aac,mp3,wav,ogg',
    '-i', 'pipe:0', '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', '-flush_packets', '1', 'pipe:1'], {windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']});
  let odd = Buffer.alloc(0), over = false;
  const end = ok => { if (!over) { over = true; done(ok); } };
  child.on('error', () => end(false));
  child.stdin.on('error', () => {});
  child.stdout.on('data', chunk => {
    if (over) return;
    const whole = odd.length ? Buffer.concat([odd, chunk]) : chunk, even = whole.length - whole.length % 2;
    odd = whole.subarray(even);
    if (even) onSamples(whole.subarray(0, even));
  });
  child.once('close', code => end(code === 0));
  return {
    write(data) { if (!over) child.stdin.write(data); },
    finish() { child.stdin.end(); },
    stop() { over = true; child.kill('SIGKILL'); },
  };
}

module.exports = {toMp3, liveSamples};
