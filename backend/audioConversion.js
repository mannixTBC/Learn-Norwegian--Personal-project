const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const CONVERSION_TIMEOUT_MS = 15000;

const runFfmpeg = (inputPath, timeoutMs) => new Promise((resolve) => {
  let settled = false;
  let timer;
  const finish = (value) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve(value);
  };

  let ffmpeg;
  try {
    ffmpeg = spawn('ffmpeg', [
      '-hide_banner', '-loglevel', 'error',
      '-i', inputPath,
      '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le',
      '-f', 'wav', 'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  } catch (error) {
    console.warn('[pronunciation] ffmpeg nu poate porni:', error.message);
    finish(null);
    return;
  }

  timer = setTimeout(() => {
    ffmpeg.kill('SIGKILL');
    console.warn('[pronunciation] Conversia audio a depășit timpul limită.');
    finish(null);
  }, timeoutMs);

  const chunks = [];
  let stderr = '';
  ffmpeg.stdout.on('data', (chunk) => chunks.push(chunk));
  ffmpeg.stderr.on('data', (chunk) => { if (stderr.length < 500) stderr += chunk.toString(); });
  ffmpeg.on('error', (error) => {
    console.warn('[pronunciation] ffmpeg indisponibil:', error.message);
    finish(null);
  });
  ffmpeg.on('close', (code) => {
    const wav = Buffer.concat(chunks);
    // A valid WAV has a 44-byte header plus samples.
    if (code === 0 && wav.length > 44 && wav.subarray(0, 4).toString('ascii') === 'RIFF') {
      finish(wav);
    } else {
      console.warn(`[pronunciation] Conversia audio a eșuat (cod ${code}): ${stderr.trim().slice(0, 300)}`);
      finish(null);
    }
  });
});

// Azure pronunciation assessment accepts only WAV (PCM 16 kHz mono) or OGG/Opus.
// The mobile app records M4A/AAC, so other formats are converted with ffmpeg.
// Input goes through a temp file because phone M4A files keep their index at the
// end, which ffmpeg cannot seek to on a pipe. Resolves to null when ffmpeg is
// missing or fails, so callers can fall back to another provider.
const toAzureWav = async (audio, { timeoutMs = CONVERSION_TIMEOUT_MS } = {}) => {
  const inputPath = path.join(os.tmpdir(), `nordlingo-pron-${crypto.randomUUID()}`);
  try {
    await fs.writeFile(inputPath, audio);
    return await runFfmpeg(inputPath, timeoutMs);
  } catch (error) {
    console.warn('[pronunciation] Conversia audio nu a putut porni:', error.message);
    return null;
  } finally {
    await fs.rm(inputPath, { force: true }).catch(() => {});
  }
};

module.exports = { toAzureWav };
