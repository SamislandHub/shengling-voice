// 下载 ZipVoice fp32 音色克隆 TTS 模型（约 674MB）
// 包含：text_encoder / fm_decoder / vocos 声码器 / tokens / lexicon
// 注意：fp32 官方包不含 lexicon.txt，需从 int8 包提取（约 104MB，下载后只保留 lexicon）。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modelsDir = path.join(root, 'models');
const modelId = 'sherpa-onnx-zipvoice-distill-zh-en-emilia';
const modelDir = path.join(modelsDir, modelId);
const base = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models';

fs.mkdirSync(modelsDir, { recursive: true });

function download(url, dest) {
  if (fs.existsSync(dest)) {
    console.log(`已存在，跳过: ${path.basename(dest)}`);
    return;
  }
  console.log(`下载 ${path.basename(dest)} ...`);
  const r = spawnSync('wget', ['-q', '--show-progress', '-O', dest, url], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`下载失败: ${url}`);
}

function untar(archive, destDir) {
  const r = spawnSync('tar', ['-xjf', archive, '-C', destDir], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`解压失败: ${archive}`);
}

// 1) fp32 主包（含 text_encoder.onnx / fm_decoder.onnx / vocos_24khz.onnx / tokens.txt）
if (!fs.existsSync(path.join(modelDir, 'fm_decoder.onnx'))) {
  const archive = path.join(modelsDir, 'zipvoice-fp32.tar.bz2');
  download(`${base}/sherpa-onnx-zipvoice-distill-zh-en-emilia.tar.bz2`, archive);
  untar(archive, modelsDir);
  fs.rmSync(archive, { force: true });
}

// 2) lexicon.txt：fp32 包不含，从 int8 包提取
if (!fs.existsSync(path.join(modelDir, 'lexicon.txt'))) {
  const int8Id = 'sherpa-onnx-zipvoice-distill-int8-zh-en-emilia';
  const archive = path.join(modelsDir, 'zipvoice-int8.tar.bz2');
  download(`${base}/${int8Id}.tar.bz2`, archive);
  // 解压到临时目录，只取 lexicon.txt
  const tmp = path.join(modelsDir, '_tmp_int8');
  fs.mkdirSync(tmp, { recursive: true });
  untar(archive, tmp);
  const lexicon = path.join(tmp, int8Id, 'lexicon.txt');
  if (fs.existsSync(lexicon)) fs.copyFileSync(lexicon, path.join(modelDir, 'lexicon.txt'));
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(archive, { force: true });
}

// 3) 默认参考音频：如果缺失，用模型自带测试音频（需用户自行替换或配文字）
const assetsDir = path.join(root, 'assets');
fs.mkdirSync(assetsDir, { recursive: true });
const refWav = path.join(assetsDir, 'reference.wav');
if (!fs.existsSync(refWav)) {
  const candidate = path.join(modelDir, 'prompt.wav');
  if (fs.existsSync(candidate)) {
    fs.copyFileSync(candidate, refWav);
    console.log('已用模型自带 prompt.wav 作为默认参考音频，建议替换为清晰的 3-10 秒人声。');
  } else {
    console.log('警告：缺少默认参考音频 assets/reference.wav，请自行放置一段清晰的 3-10 秒人声 WAV。');
  }
}

console.log(`完成，模型目录: ${modelDir}`);
console.log('注意：ZipVoice 是音色克隆模型，参考音频的文字需与音频逐字对应。');
