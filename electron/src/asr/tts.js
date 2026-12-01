// 主进程中的离线 TTS 引擎：sherpa-onnx ZipVoice（fp32 完整版，音色克隆）
// 模型约 674MB，零样本音色克隆：给一段参考音频 + 对应文字，即用该音色朗读任意文本。
//
// Electron 兼容要点（踩过的坑）：
// 1. 原生模块的 readWave() 会用 external buffer 创建 Float32Array，Electron 禁止 →
//    参考音频改用纯 JS 解析 WAV（readWavPure）。
// 2. generate() 输出必须传 enableExternalBuffer: false（官方为 Electron 提供的选项）。
const path = require('node:path');
const fs = require('node:fs');
const { app } = require('electron');
const sherpa = require('sherpa-onnx-node');

const MODEL_ID = 'sherpa-onnx-zipvoice-distill-zh-en-emilia';
// 默认参考音频（从公开演讲截取的 10 秒独白），可用 setReference 覆盖
const DEFAULT_REF = path.resolve(__dirname, '..', '..', 'assets', 'reference.wav');
const DEFAULT_REF_TEXT =
  '格力电器在坚持自主创新的这样的一个进程过程当中，我们可以自豪地说。';
// 内置音色清单：assets/voices/voices.json（角色名 + 参考音频 + 逐字对应文字）
const VOICES_JSON = path.resolve(__dirname, '..', '..', 'assets', 'voices', 'voices.json');

let tts = null;
let reference = null; // { samples: Float32Array, sampleRate, text }
let currentVoiceId = 'default'; // 'default' 或 voices.json 里的 id 或 'custom'

// 文本结果缓存：相同文本+参数直接复用，命中时延迟≈0（纯收益，不影响音质）
// 相同文本重复播报（固定模板、重试）时能省掉整次合成
const CACHE_MAX = 50;
const wavCache = new Map(); // key -> ArrayBuffer
function cacheKey(text, speed, numSteps) {
  return `${numSteps}|${speed}|${text}`;
}

function modelDir() {
  const base = app.isPackaged
    ? path.join(process.resourcesPath, 'models')
    : path.resolve(__dirname, '..', '..', 'models');
  return path.join(base, MODEL_ID);
}

// 纯 JS 解析 16bit PCM WAV → Float32Array，避开 Electron 的 external buffer 限制
function readWavPure(wavPath) {
  const buf = fs.readFileSync(wavPath);
  let offset = 12, dataOffset = -1, dataLen = 0, sampleRate = 16000, channels = 1, bits = 16;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      channels = buf.readUInt16LE(offset + 10);
      sampleRate = buf.readUInt32LE(offset + 12);
      bits = buf.readUInt16LE(offset + 22);
    } else if (id === 'data') {
      dataOffset = offset + 8;
      dataLen = size;
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (dataOffset < 0) throw new Error('参考音频不是有效的 PCM WAV');
  const n = dataLen / (bits / 8);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(dataOffset + i * 2) / 32768;
  return { samples: out, sampleRate, channels };
}

function init() {
  const dir = modelDir();
  const config = {
    model: {
      zipvoice: {
        tokens: path.join(dir, 'tokens.txt'),
        encoder: path.join(dir, 'text_encoder.onnx'),
        decoder: path.join(dir, 'fm_decoder.onnx'),
        vocoder: path.join(dir, 'vocos_24khz.onnx'),
        lexicon: path.join(dir, 'lexicon.txt'),
      },
      numThreads: 4, // 实测 4 线程比 2 线程快，按 CPU 核心数可调（2~4）
      provider: 'cpu',
      debug: 0,
    },
    maxNumSentences: 1,
  };
  tts = new sherpa.OfflineTts(config);
  // 加载默认参考音色
  setReference(readWavPure(DEFAULT_REF), DEFAULT_REF_TEXT, 'default');
  return tts;
}

// 读取内置音色清单（assets/voices/voices.json）
function listVoices() {
  try {
    const list = JSON.parse(fs.readFileSync(VOICES_JSON, 'utf8'));
    const dir = path.dirname(VOICES_JSON);
    return list.voices
      .map((v) => ({
        id: v.id,
        name: v.name,
        tag: v.tag || '',
        char: v.char || '音',
        desc: v.desc || '',
        file: path.join(dir, path.basename(v.file)),
        text: v.text,
        dur: v.dur || null,
      }))
      .filter((v) => fs.existsSync(v.file));
  } catch {
    return [];
  }
}

// 按内置音色 id 切换参考音色（id='default' 表示恢复默认演讲音色）
function setVoiceById(id) {
  if (id === 'default') {
    resetReference();
    currentVoiceId = 'default';
    return getReferenceInfo();
  }
  const v = listAllVoices().find((x) => x.id === id);
  if (!v) throw new Error(`未找到音色: ${id}`);
  setReference(readWavPure(v.file), v.text, id);
  return getReferenceInfo();
}

// 设置参考音色：samples 为 Float32Array（渲染进程传来的 ArrayBuffer），text 为逐字对应文字
function setReference(wav, text, voiceId = 'custom') {
  if (!wav || !wav.samples || !wav.samples.length) throw new Error('参考音频为空');
  if (!text || !text.trim()) throw new Error('参考文字为空');
  reference = {
    samples: Float32Array.from(wav.samples), // 复制成纯 JS buffer，避开 external buffer
    sampleRate: wav.sampleRate || 16000,
    text: text.trim(),
  };
  currentVoiceId = voiceId;
  wavCache.clear(); // 换音色后，旧缓存全部失效
}

// 把 PCM 封装成 WAV 格式的 ArrayBuffer（44 字节头 + 16bit PCM）
function pcmToWav(samples, sampleRate) {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);
  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return buffer;
}

function synthesizeToWav(text, { speed = 1.0, numSteps = 4 } = {}) {
  if (!tts) throw new Error('TTS 引擎尚未初始化');
  if (!reference) throw new Error('尚未设置参考音色');

  // 命中缓存：直接返回，延迟≈0
  const key = cacheKey(text, speed, numSteps);
  if (wavCache.has(key)) {
    const hit = wavCache.get(key);
    wavCache.delete(key); // LRU：移到队尾
    wavCache.set(key, hit);
    return hit.slice(0); // 返回副本，避免调用方修改污染缓存
  }

  const gc = new sherpa.GenerationConfig({
    speed,
    referenceAudio: reference.samples,
    referenceSampleRate: reference.sampleRate,
    referenceText: reference.text,
    numSteps,
    extra: { min_char_in_sentence: 10 },
  });
  const audio = tts.generate({
    text,
    generationConfig: gc,
    enableExternalBuffer: false, // Electron 必需
  });
  const wav = pcmToWav(audio.samples, audio.sampleRate);
  // 写入缓存
  wavCache.set(key, wav);
  if (wavCache.size > CACHE_MAX) {
    wavCache.delete(wavCache.keys().next().value); // 淘汰最久未用
  }
  return wav;
}

function synthesizeToFile(text, outPath, options) {
  const wav = synthesizeToWav(text, options);
  fs.writeFileSync(outPath, Buffer.from(wav));
  return outPath;
}

function resetReference() {
  setReference(readWavPure(DEFAULT_REF), DEFAULT_REF_TEXT, 'default');
}

function getReferenceInfo() {
  return reference
    ? {
        voiceId: currentVoiceId,
        text: reference.text,
        sampleRate: reference.sampleRate,
        duration: reference.samples.length / reference.sampleRate,
      }
    : null;
}

// ------------------------------------------------------------
// 用户定制音色：追加到 assets/voices/voices.json + 保存参考 WAV
// ------------------------------------------------------------
const USER_VOICES_JSON = path.join(path.dirname(VOICES_JSON), 'user-voices.json');

function readUserVoices() {
  try {
    return JSON.parse(fs.readFileSync(USER_VOICES_JSON, 'utf8'));
  } catch {
    return [];
  }
}
function writeUserVoices(list) {
  fs.mkdirSync(path.dirname(USER_VOICES_JSON), { recursive: true });
  fs.writeFileSync(USER_VOICES_JSON, JSON.stringify(list, null, 2));
}

// 新增定制音色：wavB64 为 16k 单声道 16bit PCM WAV 的 base64
function addVoice(name, text, wavB64) {
  const id = 'v' + Date.now().toString(36);
  const dir = path.dirname(VOICES_JSON);
  const file = `${id}.wav`;
  const buf = Buffer.from(wavB64, 'base64');
  fs.writeFileSync(path.join(dir, file), buf);
  const list = readUserVoices();
  list.push({ id, name, tag: '我的音色', char: name[0] || '音', file, text });
  writeUserVoices(list);
  return { id, name, tag: '我的音色', char: name[0] || '音', text };
}

function deleteVoice(id) {
  const list = readUserVoices();
  const v = list.find((x) => x.id === id);
  if (!v) return false;
  try { fs.unlinkSync(path.join(path.dirname(VOICES_JSON), v.file)); } catch (_) {}
  writeUserVoices(list.filter((x) => x.id !== id));
  return true;
}

// listVoices 合并内置 + 用户定制
function listAllVoices() {
  const builtin = listVoices();
  const users = readUserVoices().map((v) => ({
    ...v,
    file: path.join(path.dirname(VOICES_JSON), path.basename(v.file)),
    tag: v.tag || '我的音色',
  })).filter((v) => fs.existsSync(v.file));
  return builtin.concat(users);
}

function shutdown() {}

module.exports = {
  init,
  setReference,
  setVoiceById,
  listVoices,
  listAllVoices,
  addVoice,
  deleteVoice,
  resetReference,
  getReferenceInfo,
  synthesizeToWav,
  synthesizeToFile,
  shutdown,
};
