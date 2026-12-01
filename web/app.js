/* ============================================================
   声灵 · 统一前端逻辑（Electron / Android WebView / 浏览器预览 三端共用）
   ------------------------------------------------------------
   原生层只需注入 window.SLBridge（契约见下），本文件即自动切换为真实引擎；
   未注入时用内置 mock 演示，保证设计稿在任意浏览器可直接预览。
   ============================================================ */
(function () {
  'use strict';

  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const HAS_BRIDGE = !!(window.SLBridge && window.SLBridge.ready);

  /* ----------------------------------------------------------
     桥接契约（原生实现，均为 Promise；未实现的方法回退 mock）
       SLBridge.ready: boolean
       SLBridge.platform: 'electron' | 'android'
     ASR:
       asrStart(): Promise<void>            开始流式识别（预留）
       asrStop():  Promise<string>           结束并返回最终文本（一次性模式用 recognize）
       recognize(wavBase64): Promise<string> 识别一段 16k WAV（base64），返回文本  ★主用
     TTS:
       listVoices(): Promise<Array<{id,name,char,tag,text}>>   音色列表
       synthesize(text, {speed,steps,voiceId}): Promise<string> 合成 WAV base64  ★主用
       addVoice(name, text, wavBase64): Promise<{id,name,char,tag}>  新增克隆音色
       deleteVoice(id): Promise<void>
       setDefaultVoice(id): Promise<void>
     UI:
       toast?(msg): void                    原生吐司（可选）
       saveFile?(base64, filename): void    保存到文件（可选）
     ---------------------------------------------------------- */

  const bridge = window.SLBridge || {};
  const call = (name, args, fallback) => {
    if (typeof bridge[name] === 'function') {
      return Promise.resolve(bridge[name](...(args || [])));
    }
    return Promise.resolve(typeof fallback === 'function' ? fallback() : fallback);
  };

  /* ---------------- 内置 mock 数据 ---------------- */
  const VOICES = [
    { id: 'default', name: '默认演说家', char: '声', tag: '沉稳男声', cls: 'a5', text: '' },
    { id: 'xyy', name: '喜羊羊', char: '喜', tag: '阳光少年音', cls: 'a1', text: '' },
    { id: 'htl', name: '灰太狼', char: '灰', tag: '经典狼王音', cls: 'a2', text: '' },
    { id: 'lyl', name: '懒羊羊', char: '懒', tag: '慵懒可爱音', cls: 'a3', text: '' },
    { id: 'myy', name: '美羊羊', char: '美', tag: '甜美少女音', cls: 'a4', text: '' },
  ];
  const SAMPLE = ['我一定会回来的', '可恶的喜羊羊', '你给我记住', '今天天气真不错', '我们一起去羊村吧'];
  const DICT = {
    '我一定会回来的！': 'I will definitely be back!',
    '我一定会回来的': 'I will definitely be back!',
    '今天天气真不错': 'The weather is really nice today.',
    '你好，世界': 'Hello, world!',
    hello: '你好',
  };

  /* ---------------- Toast ---------------- */
  function toast(msg, type = 'ok') {
    if (typeof bridge.toast === 'function') { bridge.toast(msg); return; }
    const el = document.createElement('div');
    el.className = 'toast' + (type === 'error' ? ' error' : '');
    el.innerHTML = `<svg aria-hidden="true"><use href="#i-${type === 'error' ? 'trash' : 'check'}"/></svg><span>${msg}</span>`;
    $('#toasts').appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateY(8px)'; }, 2200);
    setTimeout(() => el.remove(), 2500);
  }

  /* ---------------- 导航 ---------------- */
  $$('.nav-btn').forEach((btn) => btn.addEventListener('click', () => {
    const target = btn.dataset.target;
    $$('.nav-btn').forEach((b) => {
      const on = b === btn;
      b.setAttribute('aria-selected', String(on));
      on ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
    });
    $$('.page').forEach((p) => {
      const on = p.id === 'page-' + target;
      p.classList.toggle('active', on);
      p.hidden = !on;
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }));
  function switchPage(name) {
    const b = $$('.nav-btn').find((x) => x.dataset.target === name);
    if (b) b.click();
  }

  /* ---------------- 波形 ---------------- */
  function buildWave(root, n = 24) {
    root.innerHTML = '';
    for (let i = 0; i < n; i++) {
      const s = document.createElement('span');
      s.style.animationDelay = (i % 6) * 90 + 'ms';
      root.appendChild(s);
    }
  }
  buildWave($('#wave'));
  buildWave($('#miniWave'));

  /* ==========================================================
     录音：统一用 Web Audio 采集 16k PCM，封装 WAV Base64 交给桥接
     ========================================================== */
  let recCtx = null, recStream = null, recProc = null;
  let recChunks = [], recLastChunk = null, recPeak = 0, recording = false;

  function mergeChunks(chunks) {
    let len = 0;
    chunks.forEach((c) => (len += c.length));
    const out = new Float32Array(len);
    let o = 0;
    chunks.forEach((c) => { out.set(c, o); o += c.length; });
    return out;
  }

  // 16bit PCM WAV -> base64
  function floatToWavBase64(samples, sampleRate = 16000) {
    const buf = new ArrayBuffer(44 + samples.length * 2);
    const v = new DataView(buf);
    const ws = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    ws(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); ws(8, 'WAVE');
    ws(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    ws(36, 'data'); v.setUint32(40, samples.length * 2, true);
    let off = 44;
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      off += 2;
    }
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  // 是否使用原生录音（Android 走 AudioRecord，绕开 WebView getUserMedia 兼容问题）
  const USE_NATIVE_REC = HAS_BRIDGE && typeof bridge.recStart === 'function';
  let nativePeakTimer = null;

  async function startRec(onChunk) {
    if (USE_NATIVE_REC) {
      const ok = await bridge.recStart();
      if (!ok) throw new Error('无法启动录音，请允许麦克风权限');
      recording = true;
      // 轮询原生音量峰值驱动波形
      if (onChunk) {
        nativePeakTimer = setInterval(async () => {
          try { onChunk(null, await bridge.recPeak()); } catch (_) {}
        }, 90);
      }
      return;
    }
    // 浏览器 / Electron：Web Audio 采集
    recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const AC = window.AudioContext || window.webkitAudioContext;
    try { recCtx = new AC({ sampleRate: 16000 }); }
    catch (_) { recCtx = new AC(); }
    if (recCtx.state === 'suspended') await recCtx.resume();
    const src = recCtx.createMediaStreamSource(recStream);
    recProc = recCtx.createScriptProcessor(4096, 1, 1);
    recChunks = [];
    recProc.onaudioprocess = (e) => {
      const chunk = new Float32Array(e.inputBuffer.getChannelData(0));
      recChunks.push(chunk);
      recLastChunk = chunk;
      let peak = 0;
      for (let i = 0; i < chunk.length; i += 16) peak = Math.max(peak, Math.abs(chunk[i]));
      recPeak = peak;
      if (onChunk) onChunk(chunk, peak);
    };
    const mute = recCtx.createGain();
    mute.gain.value = 0;
    src.connect(recProc);
    recProc.connect(mute);
    mute.connect(recCtx.destination);
    recording = true;
  }

  /** 停止录音，统一返回 WAV base64 字符串（空串表示无录音） */
  async function stopRec() {
    if (USE_NATIVE_REC) {
      if (nativePeakTimer) { clearInterval(nativePeakTimer); nativePeakTimer = null; }
      recording = false;
      return (await bridge.recStop()) || '';
    }
    try { recProc && recProc.disconnect(); } catch (_) {}
    recStream && recStream.getTracks().forEach((t) => t.stop());
    if (recCtx && recCtx.state !== 'closed') await recCtx.close();
    recProc = null; recCtx = null; recStream = null; recording = false;
    return recChunks.length ? floatToWavBase64(mergeChunks(recChunks)) : '';
  }

  function updateWave(peak, waveEl) {
    const bars = waveEl.children;
    const h = Math.min(30, 6 + peak * 120);
    for (let i = 0; i < bars.length - 1; i++) bars[i].style.height = bars[i + 1].style.height;
    bars[bars.length - 1].style.height = `${h}px`;
  }

  /* ==========================================================
     页面 1：转文字
     ========================================================== */
  const recBtn = $('#recBtn'), recLabel = $('#recLabel'), wave = $('#wave'), liveText = $('#liveText');
  let asrTimer = null, asrFull = '', asrRecording = false;

  recBtn.addEventListener('click', async () => {
    recBtn.disabled = true;
    try {
      if (asrRecording) {
        // —— 停止：识别 ——
        asrRecording = false;
        recBtn.classList.remove('recording');
        recBtn.setAttribute('aria-pressed', 'false');
        recBtn.setAttribute('aria-label', '开始录音');
        wave.classList.remove('live');
        recLabel.textContent = '识别中…';
        $('#asrBadge').className = 'badge ok';
        $('#asrBadge').innerHTML = '<span class="dot"></span>识别中';
        const wavB64 = await stopRec();
        let text = '';
        if (HAS_BRIDGE && wavB64) {
          text = (await call('recognize', [wavB64], '')) || '';
        } else {
          text = asrFull || SAMPLE[Math.floor(Math.random() * SAMPLE.length)];
          // mock 打字效果
          liveText.innerHTML = '<span class="caret"></span>';
          let i = 0;
          await new Promise((res) => {
            asrTimer = setInterval(() => {
              i++;
              liveText.innerHTML = text.slice(0, i) + '<span class="caret"></span>';
              $('#asrCount').textContent = i + ' 字';
              if (i >= text.length) { clearInterval(asrTimer); res(); }
            }, 40);
          });
        }
        text = String(text).trim();
        liveText.textContent = text || '（没有识别到内容）';
        $('#asrCount').textContent = text.length + ' 字';
        recLabel.textContent = '点一下开始说话';
        $('#asrBadge').className = 'badge ok';
        $('#asrBadge').innerHTML = '<span class="dot"></span>就绪';
        if (text) addHistory(text);
        toast('识别完成');
      } else {
        // —— 开始：录音 ——
        asrFull = SAMPLE[Math.floor(Math.random() * SAMPLE.length)];
        try {
          await startRec((_chunk, peak) => updateWave(peak, wave));
        } catch (e) {
          toast('无法访问麦克风，请在设置中允许录音权限', 'error');
          recLabel.textContent = '点一下开始说话';
          return;
        }
        asrRecording = true;
        recBtn.classList.add('recording');
        recBtn.setAttribute('aria-pressed', 'true');
        recBtn.setAttribute('aria-label', '停止录音');
        wave.classList.add('live');
        recLabel.textContent = '正在聆听…说完再点一下';
        $('#asrBadge').className = 'badge warn';
        $('#asrBadge').innerHTML = '<span class="dot"></span>识别中';
        liveText.innerHTML = '<span class="caret"></span>';
      }
    } catch (e) {
      toast('识别出错：' + e.message, 'error');
      recLabel.textContent = '点一下开始说话';
    } finally {
      recBtn.disabled = false;
    }
  });

  function addHistory(text) {
    const item = document.createElement('div');
    item.className = 'history-item';
    const t = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    item.innerHTML = `<span class="time">${t}</span><span class="txt"></span>
      <button class="icon-btn" aria-label="复制这条记录"><svg><use href="#i-copy"/></svg></button>`;
    $('.txt', item).textContent = text;
    $('.icon-btn', item).addEventListener('click', () => copyText(text));
    $('#historyList').prepend(item);
  }
  $('#copyAsr').addEventListener('click', () => copyText(liveText.textContent));
  $('#clearAsr').addEventListener('click', () => {
    clearInterval(asrTimer);
    liveText.innerHTML = '<span class="placeholder">说话后，文字会出现在这里…</span>';
    $('#asrCount').textContent = '0 字';
    toast('已清空');
  });

  function copyText(text) {
    if (!text || !text.trim()) { toast('没有可复制的内容', 'error'); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => toast('已复制到剪贴板')).catch(() => toast('复制失败', 'error'));
    } else toast('当前环境不支持剪贴板', 'error');
  }

  /* ==========================================================
     音色状态（两端共享）
     ========================================================== */
  let voiceList = VOICES.slice();
  let currentVoice = VOICES[1];
  let lastWav = null, audioPlayer = null, playing = false, playTimer = null, progress = 0;

  async function loadVoices() {
    const list = await call('listVoices', [], VOICES);
    if (Array.isArray(list) && list.length) {
      voiceList = list.map((v, i) => ({
        id: v.id, name: v.name, char: v.char || v.name[0],
        tag: v.tag || '', text: v.text || '', cls: ['a1', 'a2', 'a3', 'a4', 'a5'][i % 5],
      }));
    }
    if (!voiceList.find((v) => v.id === currentVoice.id)) currentVoice = voiceList[0];
    renderTtsVoices();
    renderLib();
  }

  /* ==========================================================
     页面 2：转语音
     ========================================================== */
  const ttsGrid = $('#voiceGridTts');
  function renderTtsVoices() {
    ttsGrid.innerHTML = '';
    voiceList.concat([{ id: '__custom', name: '自定义音色', char: '+', tag: '去定制 →', cls: 'a5' }]).forEach((v) => {
      const b = document.createElement('button');
      b.className = 'voice-card';
      b.setAttribute('aria-pressed', String(v.id === currentVoice.id));
      b.innerHTML = `<span class="check">✓</span><div class="avatar ${v.cls}">${v.char}</div>
        <div class="voice-name">${v.name}</div><div class="voice-tag">${v.tag}</div>`;
      b.addEventListener('click', () => {
        if (v.id === '__custom') { switchPage('voice'); return; }
        currentVoice = v;
        renderTtsVoices();
        $('#voiceHint').textContent = '当前：' + v.name;
      });
      ttsGrid.appendChild(b);
    });
  }

  const speed = $('#speed'), speedVal = $('#speedVal');
  speed.addEventListener('input', () => (speedVal.textContent = (speed.value / 100).toFixed(1) + 'x'));

  $('#genBtn').addEventListener('click', async () => {
    const btn = $('#genBtn'), text = $('#ttsText').value.trim();
    if (!text) { toast('请先输入文字', 'error'); return; }
    btn.disabled = true;
    $('span', btn).textContent = '合成中…';
    try {
      let wavB64 = null;
      if (HAS_BRIDGE) {
        wavB64 = await call('synthesize', [text, {
          speed: speed.value / 100, steps: 4, voiceId: currentVoice.id,
        }], null);
      }
      if (wavB64) {
        lastWav = wavB64;
        playB64(wavB64);
        toast(`已生成 ${currentVoice.name} 的语音`);
      } else {
        toast(`[演示] 已生成 ${currentVoice.name} 的语音`);
        playMock();
      }
      $('#playerCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (e) {
      toast('合成失败：' + e.message, 'error');
    } finally {
      btn.disabled = false;
      $('span', btn).textContent = '生成语音';
    }
  });

  function b64ToBlob(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: 'audio/wav' });
  }
  function playB64(b64) {
    if (audioPlayer) { audioPlayer.pause(); if (audioPlayer._url) URL.revokeObjectURL(audioPlayer._url); }
    const url = URL.createObjectURL(b64ToBlob(b64));
    audioPlayer = new Audio(url);
    audioPlayer._url = url;
    audioPlayer.play().catch(() => {});
    updatePlayerTime(6);
  }
  function updatePlayerTime(dur) {
    $('#playerTime').textContent = `0:00 / 0:${String(dur).padStart(2, '0')}`;
    $('#trackFill').style.width = '100%';
  }
  function playMock() {
    if (playing) { clearInterval(playTimer); playing = false; return; }
    playing = true; progress = 0;
    const fill = $('#trackFill');
    playTimer = setInterval(() => {
      progress = Math.min(100, progress + 1.2);
      fill.style.width = progress + '%';
      $('#playerTime').textContent = `0:0${Math.floor(progress / 17)} / 0:06`;
      if (progress >= 100) { clearInterval(playTimer); playing = false; toast('播放完成'); }
    }, 70);
  }
  $('#playBtn').addEventListener('click', () => {
    if (lastWav) { playB64(lastWav); return; }
    playMock();
  });
  $('#downloadBtn').addEventListener('click', () => {
    if (typeof bridge.saveFile === 'function' && lastWav) {
      bridge.saveFile(lastWav, `tts-${Date.now()}.wav`);
      toast('已保存到文件');
      return;
    }
    if (lastWav) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(b64ToBlob(lastWav));
      a.download = `tts-${Date.now()}.wav`;
      a.click();
      toast('已保存到下载目录');
    } else toast('请先生成语音', 'error');
  });

  /* ==========================================================
     页面 3：翻译（本地词典演示；桥接可选 translate）
     ========================================================== */
  const transInput = $('#transInput'), transOutput = $('#transOutput');
  transInput.addEventListener('input', () => ($('#charCount').textContent = transInput.value.length + ' 字符'));
  $('#transBtn').addEventListener('click', async () => {
    const text = transInput.value.trim();
    if (!text) { toast('请输入要翻译的文字', 'error'); return; }
    const src = $('#srcLang').value, dst = $('#dstLang').value;
    if (src === dst) { toast('源语言和目标语言不能相同', 'error'); return; }
    const btn = $('#transBtn');
    btn.disabled = true;
    $('span', btn).textContent = '翻译中…';
    transOutput.innerHTML = '<div class="skeleton-line" style="width:85%"></div><div class="skeleton-line" style="width:60%"></div>';
    let result = '';
    if (typeof bridge.translate === 'function') {
      try { result = await bridge.translate(text, src, dst); } catch (_) {}
    }
    if (!result) {
      await new Promise((r) => setTimeout(r, 500));
      result = DICT[text] || (dst === 'en' ? `Local translation: ${text}` : `本地翻译：${text}`);
    }
    transOutput.textContent = result;
    btn.disabled = false;
    $('span', btn).textContent = '翻译';
    toast('翻译完成');
  });
  $('#swapLang').addEventListener('click', () => {
    const s = $('#srcLang'), d = $('#dstLang');
    [s.value, d.value] = [d.value, s.value];
    [transInput.value, transOutput.textContent] = [transOutput.textContent, transInput.value];
    transInput.dispatchEvent(new Event('input'));
  });
  $('#copyTrans').addEventListener('click', () => copyText(transOutput.textContent));

  /* ==========================================================
     页面 4：定制音色
     ========================================================== */
  const voiceLib = $('#voiceLib');
  let lib = voiceList.slice();
  function renderLib() {
    lib = voiceList.slice();
    voiceLib.innerHTML = '';
    lib.forEach((v) => {
      const tile = document.createElement('div');
      tile.className = 'voice-tile';
      tile.innerHTML = `<button class="icon-btn del" aria-label="删除 ${v.name}"><svg><use href="#i-trash"/></svg></button>
        <div class="avatar ${v.cls}">${v.char}</div>
        <div class="meta"><div class="voice-name">${v.name}${v.id === currentVoice.id ? ' ✔' : ''}</div>
        <div class="voice-tag">${v.tag}</div></div>`;
      tile.addEventListener('click', async (e) => {
        if (e.target.closest('.del')) return;
        currentVoice = v;
        await call('setDefaultVoice', [v.id], null);
        renderLib(); renderTtsVoices();
        $('#voiceHint').textContent = '当前：' + v.name;
        toast(`已设为默认：${v.name}`);
      });
      $('.del', tile).addEventListener('click', async () => {
        await call('deleteVoice', [v.id], null);
        voiceList = voiceList.filter((x) => x.id !== v.id);
        if (currentVoice.id === v.id) currentVoice = voiceList[0];
        loadVoices();
        toast('已删除音色');
      });
      voiceLib.appendChild(tile);
    });
  }

  const miniRec = $('#miniRec'), miniWave = $('#miniWave');
  let refWavB64 = null, miniRecording = false;
  miniRec.addEventListener('click', async () => {
    miniRec.disabled = true;
    try {
      if (miniRecording) {
        miniRecording = false;
        miniRec.classList.remove('rec');
        miniWave.classList.remove('live');
        miniRec.setAttribute('aria-pressed', 'false');
        $('#miniRecLabel').textContent = '录音完成，填写信息后保存';
        refWavB64 = (await stopRec()) || null;
        toast(refWavB64 ? '录到参考音频' : '未录到音频');
      } else {
        await startRec((_c, peak) => updateWave(peak, miniWave));
        miniRecording = true;
        miniRec.classList.add('rec');
        miniWave.classList.add('live');
        miniRec.setAttribute('aria-pressed', 'true');
        $('#miniRecLabel').textContent = '录音中… 说完点停止';
      }
    } catch (e) {
      toast('无法访问麦克风', 'error');
      $('#miniRecLabel').textContent = '演示模式：直接填写信息即可保存';
    } finally {
      miniRec.disabled = false;
    }
  });

  $('#saveVoiceBtn').addEventListener('click', async () => {
    const name = $('#newVoiceName').value.trim(), text = $('#newVoiceText').value.trim();
    if (!name || !text) { toast('请填写音色名称和参考文字', 'error'); return; }
    const btn = $('#saveVoiceBtn');
    btn.disabled = true;
    let meta = null;
    if (HAS_BRIDGE) {
      meta = await call('addVoice', [name, text, refWavB64], null);
    }
    if (meta) {
      await loadVoices();
      toast('音色已保存，可在转语音页使用');
    } else {
      voiceList.push({ id: 'v' + Date.now(), name, char: name[0], tag: '我的音色', text, cls: 'a1' });
      loadVoices();
      toast('[演示] 音色已保存');
    }
    $('#newVoiceName').value = '';
    $('#newVoiceText').value = '';
    refWavB64 = null;
    btn.disabled = false;
  });

  /* ---------------- 初始化 ---------------- */
  loadVoices();
  if (HAS_BRIDGE) {
    const p = bridge.platform || 'native';
    console.log('[声灵] 原生桥接已就绪，平台：' + p);
  } else {
    console.log('[声灵] 演示模式（未检测到 SLBridge）');
  }
})();
