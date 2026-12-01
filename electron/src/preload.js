// 安全桥接：渲染进程拿不到 Node，只能通过白名单 API 通信
const { contextBridge, ipcRenderer } = require('electron');

// 旧 API（保留兼容，供 history 版本 renderer 使用）
contextBridge.exposeInMainWorld('asrAPI', {
  onStatus: (cb) => ipcRenderer.on('asr:status', (_, value) => cb(value)),
  onPartial: (cb) => ipcRenderer.on('asr:partial', (_, value) => cb(value)),
  onFinal: (cb) => ipcRenderer.on('asr:final', (_, value) => cb(value)),
  start: () => ipcRenderer.send('asr:start'),
  stop: () => ipcRenderer.send('asr:stop'),
  pushAudio: (samples) => {
    const buffer = samples.buffer.slice(
      samples.byteOffset,
      samples.byteOffset + samples.byteLength
    );
    ipcRenderer.send('asr:audio', buffer, [buffer]);
  },
  synthesize: (text, options) => ipcRenderer.invoke('tts:synthesize', text, options),
  getReference: () => ipcRenderer.invoke('tts:getReference'),
  listVoices: () => ipcRenderer.invoke('tts:listVoices'),
  setVoiceById: (id) => ipcRenderer.invoke('tts:setVoiceById', id),
  resetReference: () => ipcRenderer.invoke('tts:resetReference'),
  setReference: (pcmBuffer, sampleRate, text) => {
    const buf = pcmBuffer instanceof ArrayBuffer
      ? pcmBuffer
      : pcmBuffer.buffer.slice(pcmBuffer.byteOffset, pcmBuffer.byteOffset + pcmBuffer.byteLength);
    return ipcRenderer.invoke('tts:setReference', buf, sampleRate, text);
  },
});

// 统一 Web UI 桥接（SLBridge 契约，Electron 实现）
contextBridge.exposeInMainWorld('SLBridge', {
  ready: true,
  platform: 'electron',
  recognize: (wavBase64) => ipcRenderer.invoke('sl:recognize', wavBase64),
  listVoices: () => ipcRenderer.invoke('sl:listVoices'),
  synthesize: (text, options) => ipcRenderer.invoke('sl:synthesize', text, options),
  addVoice: (name, text, wavBase64) => ipcRenderer.invoke('sl:addVoice', name, text, wavBase64),
  deleteVoice: (id) => ipcRenderer.invoke('sl:deleteVoice', id),
  setDefaultVoice: (id) => ipcRenderer.invoke('tts:setVoiceById', id),
  saveFile: (base64, filename) => ipcRenderer.invoke('sl:saveFile', base64, filename),
  // 翻译桥接暂不实现，前端会回退到本地词典演示
});
