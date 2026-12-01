const { app, BrowserWindow, ipcMain, session, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const asr = require('./asr/engine');
const tts = require('./asr/tts');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 820,
    minHeight: 600,
    title: '声灵 · 离线语音工作台',
    icon: path.resolve(__dirname, '..', 'assets', 'icon-256.png'),
    backgroundColor: '#f6f7fb',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadFile(path.join(__dirname, '..', 'web', 'index.html'));
}

app.whenReady().then(() => {
  // 麦克风权限白名单（macOS 还需在 Info.plist 里写 NSMicrophoneUsageDescription）
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'media');
  });

  try {
    const rate = asr.init();
    console.log(`ASR 引擎就绪，采样率 ${rate}Hz`);
  } catch (error) {
    console.error('ASR 初始化失败：', error);
    dialog.showErrorBox('ASR 初始化失败', String(error));
  }
  try {
    tts.init();
    console.log('TTS 引擎就绪（ZipVoice 音色克隆），参考音色：', tts.getReferenceInfo());
  } catch (error) {
    console.error('TTS 初始化失败（不影响语音识别）：', error);
  }

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  tts.shutdown();
});

ipcMain.on('asr:start', () => {
  try {
    asr.startStream();
    mainWindow?.webContents.send('asr:status', 'listening');
  } catch (error) {
    mainWindow?.webContents.send('asr:status', `错误: ${error.message}`);
  }
});

ipcMain.on('asr:audio', (_event, buffer) => {
  const result = asr.feed(new Float32Array(buffer));
  if (!result) return;

  if (result.final?.trim()) {
    mainWindow?.webContents.send('asr:final', result.final.trim());
    mainWindow?.webContents.send('asr:partial', '');
    return;
  }

  // 只在文本变化时推送，避免每 32ms 刷屏
  const text = result.text.trim();
  if (text && text !== asr.getLastText()) {
    asr.setLastText(text);
    mainWindow?.webContents.send('asr:partial', text);
  }
});

ipcMain.on('asr:stop', () => {
  mainWindow?.webContents.send('asr:status', 'idle');
});

// 文字转语音：ZipVoice 音色克隆，返回 WAV buffer 给渲染进程播放
ipcMain.handle('tts:synthesize', async (_event, text, options) => {
  try {
    const wavBuffer = await tts.synthesizeToWav(text, options);
    return { ok: true, data: wavBuffer };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

// 查询当前参考音色
ipcMain.handle('tts:getReference', () => tts.getReferenceInfo());

// 内置音色列表
ipcMain.handle('tts:listVoices', () => tts.listVoices());

// 切换到某个内置音色
ipcMain.handle('tts:setVoiceById', (_event, id) => {
  try {
    const info = tts.setVoiceById(id);
    return { ok: true, info };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

// 恢复默认参考音色
ipcMain.handle('tts:resetReference', () => {
  try {
    tts.resetReference();
    return { ok: true, info: tts.getReferenceInfo() };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

// 上传新参考音频：渲染进程传 PCM 16bit 单声道数据 + 采样率 + 逐字对应文字
ipcMain.handle('tts:setReference', (_event, pcmBuffer, sampleRate, text) => {
  try {
    const samples = new Int16Array(pcmBuffer);
    // 转成 [-1,1] 的 Float32Array，setReference 内部会再复制成纯 JS buffer
    const floatSamples = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) floatSamples[i] = samples[i] / 32768;
    tts.setReference({ samples: floatSamples, sampleRate }, text);
    return { ok: true, info: tts.getReferenceInfo() };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

/* ============================================================
   统一 Web UI 桥接（SLBridge）主进程侧实现
   ============================================================ */

// 一次性 WAV 识别：base64(WAV) -> 文本（SenseVoice int8 离线）
ipcMain.handle('sl:recognize', async (_event, wavBase64) => {
  try {
    const buf = Buffer.from(wavBase64, 'base64');
    // 解析 16bit PCM WAV -> Float32Array
    let offset = 12, dataOffset = -1, dataLen = 0, rate = 16000, bits = 16;
    while (offset + 8 <= buf.length) {
      const id = buf.toString('ascii', offset, offset + 4);
      const size = buf.readUInt32LE(offset + 4);
      if (id === 'fmt ') { rate = buf.readUInt32LE(offset + 12); bits = buf.readUInt16LE(offset + 22); }
      else if (id === 'data') { dataOffset = offset + 8; dataLen = size; break; }
      offset += 8 + size + (size % 2);
    }
    if (dataOffset < 0) throw new Error('无效的 WAV 数据');
    const n = dataLen / (bits / 8);
    const samples = new Float32Array(n);
    for (let i = 0; i < n; i++) samples[i] = buf.readInt16LE(dataOffset + i * 2) / 32768;
    const text = asr.recognizeSamples(samples);
    return text;
  } catch (error) {
    throw new Error(error.message);
  }
});

// 音色列表（内置 + 用户定制）
ipcMain.handle('sl:listVoices', () => tts.listAllVoices().map((v) => ({
  id: v.id, name: v.name, char: v.char, tag: v.tag, text: v.text,
})));

// 合成 WAV base64
ipcMain.handle('sl:synthesize', async (_event, text, options) => {
  const wav = await tts.synthesizeToWav(text, options || {});
  return Buffer.from(wav).toString('base64');
});

// 新增定制音色
ipcMain.handle('sl:addVoice', (_event, name, text, wavBase64) => tts.addVoice(name, text, wavBase64));

// 删除音色（仅用户定制可删）
ipcMain.handle('sl:deleteVoice', (_event, id) => tts.deleteVoice(id));

// 保存 WAV 到文件
ipcMain.handle('sl:saveFile', async (_event, base64, filename) => {
  const { filePath } = await dialog.showSaveDialog(mainWindow, {
    defaultPath: filename || 'speech.wav',
    filters: [{ name: 'WAV 音频', extensions: ['wav'] }],
  });
  if (filePath) fs.writeFileSync(filePath, Buffer.from(base64, 'base64'));
  return !!filePath;
});
