#!/usr/bin/env bash
# 下载 Android 端所需的 sherpa-onnx 模型（当 Git LFS 未拉取时可手动补齐）
# 用法：在 android/ 目录下执行  bash download-models.sh
set -e

BASE_ASR="https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models"
BASE_TTS="https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models"

ASR_DIR="app/src/main/assets/asr"
TTS_DIR="app/src/main/assets/tts"
mkdir -p "$ASR_DIR" "$TTS_DIR"

fetch() {
  local url="$1" dest="$2"
  if [ -s "$dest" ]; then echo "已存在，跳过: $dest"; return; fi
  echo "下载 $dest ..."
  curl -L --fail --retry 3 -o "$dest" "$url"
}

# ---------- ASR: SenseVoice int8 ----------
SV_ID="sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09"
SV_TMP="sensevoice.tar.bz2"
if [ ! -s "$ASR_DIR/model.int8.onnx" ]; then
  echo "下载 SenseVoice int8 模型包 ..."
  curl -L --fail --retry 3 -o "$SV_TMP" "$BASE_ASR/${SV_ID}.tar.bz2"
  tar -xjf "$SV_TMP" -C /tmp
  cp "/tmp/${SV_ID}/model.int8.onnx" "$ASR_DIR/"
  cp "/tmp/${SV_ID}/tokens.txt" "$ASR_DIR/"
  rm -f "$SV_TMP"
fi

# ---------- TTS: ZipVoice distill int8 ----------
ZV_ID="sherpa-onnx-zipvoice-distill-int8-zh-en-emilia"
ZV_TMP="zipvoice-int8.tar.bz2"
if [ ! -s "$TTS_DIR/decoder.int8.onnx" ]; then
  echo "下载 ZipVoice int8 模型包 ..."
  curl -L --fail --retry 3 -o "$ZV_TMP" "$BASE_TTS/${ZV_ID}.tar.bz2"
  tar -xjf "$ZV_TMP" -C /tmp
  for f in tokens.txt lexicon.txt encoder.int8.onnx decoder.int8.onnx vocos_24khz.onnx; do
    cp "/tmp/${ZV_ID}/$f" "$TTS_DIR/" 2>/dev/null || echo "  跳过 $f（包内无此文件）"
  done
  rm -f "$ZV_TMP"
fi

echo "完成。模型目录："
ls -lh "$ASR_DIR" "$TTS_DIR"
