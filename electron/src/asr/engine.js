// 主进程中的离线 ASR 引擎：sherpa-onnx OnlineRecognizer
// 关键：模型加载和解码都在主进程做，避免阻塞渲染进程的 UI 线程。
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const sherpa = require('sherpa-onnx-node');

const SAMPLE_RATE = 16000; // 模型固定要求 16kHz
// 默认：中英双语 Zipformer（487MB）。可选 1GB 的 Paraformer：
//   ASR_MODEL=sherpa-onnx-streaming-paraformer-bilingual-zh-en npm start
const MODEL_ID =
  process.env.ASR_MODEL ||
  'sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20';

let recognizer = null;
let stream = null;
let lastText = '';
let needsTailPadding = false;

function modelDir() {
  const base = app.isPackaged
    ? path.join(process.resourcesPath, 'models')
    : path.resolve(__dirname, '..', '..', 'models');
  return path.join(base, MODEL_ID);
}

// 自动发现模型文件，兼容 Zipformer (transducer) 和 Paraformer 两种目录结构
function findOnnx(dir, prefix) {
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.startsWith(prefix) && name.endsWith('.onnx'))
    .sort((a, b) => Number(b.includes('int8')) - Number(a.includes('int8')));
  if (!files.length) throw new Error(`在 ${dir} 中找不到 ${prefix}*.onnx`);
  return path.join(dir, files[0]);
}

function init() {
  const dir = modelDir();
  const encoder = findOnnx(dir, 'encoder');
  const decoder = findOnnx(dir, 'decoder');
  const joinerFile = fs
    .readdirSync(dir)
    .find((name) => name.startsWith('joiner') && name.endsWith('.onnx'));

  const modelConfig = {
    tokens: path.join(dir, 'tokens.txt'),
    numThreads: 2, // 按 CPU 核心数调，一般 2~4
    provider: 'cpu',
    debug: 0,
  };

  if (joinerFile) {
    modelConfig.transducer = {
      encoder,
      decoder,
      joiner: path.join(dir, joinerFile),
    };
    needsTailPadding = false;
  } else {
    modelConfig.paraformer = { encoder, decoder };
    needsTailPadding = true; // Paraformer 在句尾需要补静音才吐出最后一个字
  }

  const config = {
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig,
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
    // 端点检测（等价于内置 VAD）：检测到句尾静音后自动断句
    enableEndpoint: true,
    rule1MinTrailingSilence: 2.4,
    rule2MinTrailingSilence: 1.2,
    rule3MinUtteranceLength: 20,
  };
  recognizer = new sherpa.OnlineRecognizer(config);
  return recognizer.config.featConfig.sampleRate;
}

function startStream() {
  if (!recognizer) throw new Error('ASR 引擎尚未初始化');
  stream = recognizer.createStream();
  lastText = '';
}

// 接收 16kHz Float32 PCM，返回 { text, isEndpoint, final }
function feed(samples) {
  if (!stream) return null;

  stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
  while (recognizer.isReady(stream)) recognizer.decode(stream);

  const isEndpoint = recognizer.isEndpoint(stream);
  const text = recognizer.getResult(stream).text;
  let final = null;

  if (isEndpoint) {
    if (needsTailPadding) {
      // Paraformer 在端点处需要补 0.4s 静音，才能把最后一个字吐出来
      const tail = new Float32Array(Math.round(SAMPLE_RATE * 0.4));
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: tail });
      while (recognizer.isReady(stream)) recognizer.decode(stream);
    }
    final = recognizer.getResult(stream).text;
    recognizer.reset(stream);
    lastText = '';
  }

  return { text, isEndpoint, final: final || null };
}

function getLastText() {
  return lastText;
}
function setLastText(value) {
  lastText = value;
}

// ------------------------------------------------------------
// 一次性 WAV 识别（供 WebView/Web 统一前端调用）
// 使用 SenseVoice int8 离线模型，输入 16k PCM Float32，返回文本
// ------------------------------------------------------------
let offlineRec = null;
const SENSEVOICE_ID = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09';

function initOffline() {
  if (offlineRec) return offlineRec;
  const base = app.isPackaged
    ? path.join(process.resourcesPath, 'models')
    : path.resolve(__dirname, '..', '..', 'models');
  const dir = path.join(base, SENSEVOICE_ID);
  offlineRec = new sherpa.OfflineRecognizer({
    modelConfig: {
      senseVoice: {
        model: path.join(dir, 'model.int8.onnx'),
        language: '',
        useInverseTextNormalization: true,
      },
      tokens: path.join(dir, 'tokens.txt'),
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
    },
  });
  return offlineRec;
}

// samples: Float32Array(16k)，返回识别文本
function recognizeSamples(samples) {
  const rec = initOffline();
  const stream = rec.createStream();
  stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
  rec.decode(stream);
  const text = rec.getResult(stream).text;
  stream.release();
  return text || '';
}

module.exports = {
  init, startStream, feed, getLastText, setLastText,
  initOffline, recognizeSamples,
};
