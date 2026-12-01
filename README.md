# 声灵 · 离线语音工作台

> 一套 Web UI，PC（Electron）与 Android（WebView）共用同一份 HTML/CSS/JS，界面与交互完全一致。原生层只负责提供 ASR / TTS 能力，通过统一的 `window.SLBridge` 桥接与前端通信。

**完全离线**：语音识别、语音合成、音色克隆都在本地运行，不上传任何音频到云端。

## 功能

| 功能 | 说明 | 状态 |
|---|---|---|
| 🎤 转文字 | 录音识别，中英混说，基于 SenseVoice int8 | ✅ 可用 |
| 🔊 转语音 | 选择音色合成语音，基于 ZipVoice，支持多种角色音色 | ✅ 可用 |
| 🌐 翻译 | 中英互译 | 🚧 预留接口，当前为本地词典演示 |
| 🎨 定制音色 | 录一段声音 + 对应文字，克隆专属音色 | ✅ 可用 |

## 架构

```
shengling-voice/
├── web/                    # ★ 唯一前端源（Electron / Android / 浏览器预览 共用）
│   ├── index.html          #   设计稿 UI（浅色、顶部单行分段选择器、移动优先）
│   ├── app.js              #   四功能页交互 + 录音/播放 + 桥接调用
│   └── native-bridge.js    #   桥接适配层
├── electron/               # PC 端（Electron）
│   ├── src/                #   主进程 / preload / ASR / TTS 引擎
│   ├── web/                #   web/ 的副本
│   ├── assets/             #   图标 + 内置音色
│   ├── scripts/            #   模型下载脚本
│   └── models/             #   模型（不入库，见下方"模型资源"）
└── android/                # Android 端（Java + WebView 混合架构）
    └── app/src/main/
        ├── assets/web/     #   web/ 的副本
        ├── assets/{asr,tts,voices}/  # 模型与音色（Git LFS）
        ├── java/com/voiceserver/     # Java 源码
        │   ├── MainActivity.java     # WebView 容器 + 权限 + 引擎预热
        │   ├── JsBridge.java         # SLBridge 的 Java 实现
        │   ├── Engines.java          # sherpa-onnx TTS/ASR 封装
        │   ├── Recorder.java         # 原生 AudioRecord 录音
        │   ├── PermissionHelper.java # 运行时权限
        │   ├── Wav.java              # WAV 编解码
        │   └── App.java              # 全局 Context
        └── libs/sherpa-onnx.aar      # sherpa-onnx Android SDK（Git LFS）
```

### 三端适配机制

`native-bridge.js` 在页面脚本最前面执行，按环境自动切换：

- **Electron**：preload 已注入 `window.SLBridge` → 直接复用
- **Android**：注入了 `NativeBridge.__invoke` → 包装成 Promise 化的 `SLBridge`
- **浏览器**：都没有 → 不定义，前端自动进入 mock 演示模式

### 桥接契约 `window.SLBridge`

| 方法 | 说明 |
|---|---|
| `recognize(wavB64)` | 16k WAV(base64) → 文本 |
| `listVoices()` | 音色列表 |
| `synthesize(text, {speed, steps, voiceId})` | 合成语音，返回 WAV(base64) |
| `addVoice(name, text, wavB64)` / `deleteVoice(id)` / `setDefaultVoice(id)` | 音色管理 |
| `recStart()` / `recStop()` / `recPeak()` | 原生录音（Android） |
| `translate(text, src, dst)` | 翻译（预留） |

## 快速开始

### PC（Electron）

```bash
cd electron
npm install
npm run download-model    # 下载 ASR 模型
npm run download-tts      # 下载 TTS 模型
npm start
```

### Android

用 Android Studio 打开 `android/` 目录，连接 arm64-v8a 设备（真机），直接运行。

> 需要 Android SDK 34 + NDK（仅 arm64-v8a）。模型已随仓库通过 Git LFS 提供，首次启动会自动解压到应用私有目录。

### 浏览器预览（无需原生环境）

```bash
cd web
python3 -m http.server 8080
# 打开 http://localhost:8080 ，自动进入 mock 演示模式
```

## 模型资源

模型体积较大，采用 Git LFS 管理（Android 端必需模型约 405MB）。clone 后请确保已安装 Git LFS：

```bash
git lfs install
git lfs pull
```

Electron 端的模型未入库，请用 `electron/scripts/` 下的脚本自行下载。

## 技术栈

- **sherpa-onnx** 2.0.3（ASR / TTS 引擎）
- **SenseVoice** int8（中文/英文/日文/韩文/粤语语音识别）
- **ZipVoice** （音色克隆 TTS）
- **Electron** 33 + Node.js
- **Android**：纯 Java + WebView + AudioRecord + NanoHTTPD

## 许可

见 [LICENSE](LICENSE)。

内置的角色音色仅用于本地学习测试，请勿用于商业或侵权用途。

## 鸣谢

- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)
- [SenseVoice](https://github.com/FunAudioLLM/SenseVoice)
