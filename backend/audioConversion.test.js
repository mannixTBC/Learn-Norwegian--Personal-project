const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { toAzureWav } = require('./audioConversion');

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;

// One second of a 440 Hz tone encoded as M4A/AAC with the index at the end,
// like the mobile app records.
const sampleM4a = () => {
  const file = path.join(os.tmpdir(), `nordlingo-test-${process.pid}.m4a`);
  spawnSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1:sample_rate=44100',
    '-c:a', 'aac', file,
  ], { windowsHide: true });
  try { return fs.readFileSync(file); } finally { fs.rmSync(file, { force: true }); }
};

test('convertește M4A în WAV PCM 16 kHz mono pentru Azure', { skip: !hasFfmpeg && 'ffmpeg lipsește' }, async () => {
  const wav = await toAzureWav(sampleM4a());
  assert.ok(wav);
  assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(wav.readUInt16LE(20), 1); // PCM
  assert.equal(wav.readUInt16LE(22), 1); // mono
  assert.equal(wav.readUInt32LE(24), 16000); // sample rate
  assert.equal(wav.readUInt16LE(34), 16); // bits per sample
  assert.ok(wav.length > 30000); // ~1 s of 16-bit 16 kHz audio
});

test('întoarce null pentru audio corupt', { skip: !hasFfmpeg && 'ffmpeg lipsește' }, async () => {
  assert.equal(await toAzureWav(Buffer.from('nu este audio')), null);
});
