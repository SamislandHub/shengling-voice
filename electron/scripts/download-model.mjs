// 下载 sherpa-onnx 中英双语流式 Paraformer 模型（int8，约 200MB）
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modelsDir = path.join(root, 'models');
const archive = path.join(modelsDir, 'model.tar.bz2');
// 默认：中英双语 Zipformer（487MB）；可选 1GB 的 Paraformer：
//   ASR_MODEL=sherpa-onnx-streaming-paraformer-bilingual-zh-en npm run download-model
const MODEL_ID =
  process.env.ASR_MODEL ||
  'sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20';
const modelDir = path.join(modelsDir, MODEL_ID);

if (fs.existsSync(path.join(modelDir, 'tokens.txt'))) {
  console.log('模型已存在，跳过下载。');
  process.exit(0);
}

fs.mkdirSync(modelsDir, { recursive: true });

const url =
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/' +
  `${MODEL_ID}.tar.bz2`;

console.log(`正在下载 ${MODEL_ID}（体积视模型而定，国内网络可能需要代理）...`);
const response = await fetch(url);
if (!response.ok) throw new Error(`下载失败: HTTP ${response.status}`);
fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));

console.log('正在解压...');
const result = spawnSync('tar', ['-xjf', archive, '-C', modelsDir], {
  stdio: 'inherit',
});
if (result.status !== 0) {
  console.error(`解压失败，请手动执行: tar -xjf ${archive} -C ${modelsDir}`);
  process.exit(1);
}
fs.rmSync(archive, { force: true });
console.log(`完成，模型目录: ${modelDir}`);
