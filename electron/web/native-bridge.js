/* ============================================================
   桥接适配层（必须在 app.js 之前加载）
   - Electron：preload 已注入 window.SLBridge -> 直接跳过
   - Android WebView：注入了 NativeBridge.__invoke -> 包装成 Promise 化的 SLBridge
   - 普通浏览器：都没有 -> 不定义，app.js 自动进入 mock 演示模式
   ============================================================ */
(function () {
  if (window.SLBridge && window.SLBridge.ready) return;      // Electron 或已注入
  if (!window.NativeBridge || typeof window.NativeBridge.__invoke !== 'function') return; // 非 Android

  var seq = 0, pending = {};
  window.__bridgeResolve = function (id, result) {
    var p = pending[id];
    if (!p) return;
    delete pending[id];
    if (result.ok) p.resolve(result.value);
    else p.reject(new Error(result.error || 'bridge error'));
  };
  function invoke(name, args) {
    return new Promise(function (resolve, reject) {
      var id = 'c' + (++seq);
      pending[id] = { resolve: resolve, reject: reject };
      try {
        window.NativeBridge.__invoke(name, JSON.stringify(args || []), id);
      } catch (e) {
        delete pending[id];
        reject(e);
      }
    });
  }
  window.SLBridge = {
    ready: true,
    platform: 'android',
    recognize: function (wavB64) { return invoke('recognize', [wavB64]); },
    listVoices: function () { return invoke('listVoices', []); },
    synthesize: function (text, options) { return invoke('synthesize', [text, options || {}]); },
    addVoice: function (name, text, wavB64) { return invoke('addVoice', [name, text, wavB64]); },
    deleteVoice: function (id) { return invoke('deleteVoice', [id]); },
    setDefaultVoice: function (id) { return invoke('setDefaultVoice', [id]); },
    translate: function (text, src, dst) { return invoke('translate', [text, src, dst]); },
    status: function () { return invoke('status', []); },
    requestMic: function () { return invoke('requestMic', []); },
    // 原生录音（绕开 WebView getUserMedia）
    recStart: function () { return invoke('recStart', []); },
    recStop: function () { return invoke('recStop', []); },
    recPeak: function () { return invoke('recPeak', []); },
  };
})();
