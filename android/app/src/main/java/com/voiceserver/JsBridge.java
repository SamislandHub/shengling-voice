package com.voiceserver;

import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * SLBridge 的 Android 实现。
 * JS 侧所有方法都返回 Promise：这里用 @JavascriptInterface 同步方法，
 * 在 Java 后台线程执行，再把结果以 Promise resolve 的方式回灌 JS。
 *
 * 约定：JS 调用 window.SLBridge.xxx(args...) 时，实际上调用的是
 * 本类两个特殊方法 __invoke(name, argsJson, callbackId)，由注入的 JS 适配层
 * 包装成 Promise。见 MainActivity 中的 BRIDGE_JS_INIT。
 */
public class JsBridge {
    private final WebView webView;
    private final ExecutorService pool = Executors.newFixedThreadPool(2);

    public JsBridge(WebView webView) {
        this.webView = webView;
    }

    /** 由注入的 JS 适配层调用：统一入口，异步执行并回调 */
    @JavascriptInterface
    public void __invoke(String name, String argsJson, String callbackId) {
        pool.execute(() -> {
            Object result = null;
            try {
                JSONArray args = new JSONArray(argsJson);
                result = dispatch(name, args);
                callback(callbackId, true, result, null);
            } catch (Throwable e) {
                callback(callbackId, false, null, e.getMessage() != null ? e.getMessage() : e.toString());
            }
        });
    }

    private Object dispatch(String name, JSONArray a) throws Exception {
        switch (name) {
            case "recognize": {
                String wavB64 = a.getString(0);
                byte[] wav = Base64.decode(wavB64, Base64.DEFAULT);
                return Engines.recognize(App.ctx(), wav);
            }
            case "listVoices": {
                JSONArray arr = new JSONArray();
                for (Engines.VoiceMeta v : Engines.listVoices(App.ctx())) arr.put(v.toJson());
                return arr;
            }
            case "synthesize": {
                String text = a.getString(0);
                JSONObject opt = a.getJSONObject(1);
                float speed = (float) opt.optDouble("speed", 1.0);
                int steps = opt.optInt("steps", 4);
                String voiceId = opt.optString("voiceId", "default");
                byte[] wav = Engines.synthesize(App.ctx(), text, voiceId, speed, steps);
                return Base64.encodeToString(wav, Base64.NO_WRAP);
            }
            case "addVoice": {
                String voiceName = a.getString(0);
                String text = a.getString(1);
                String wavB64 = a.optString(2, "");
                byte[] wav = wavB64.isEmpty() ? new byte[0] : Base64.decode(wavB64, Base64.DEFAULT);
                return App.ctx() != null && wav.length > 0
                        ? Engines.addVoice(App.ctx(), voiceName, text, wav).toJson()
                        : new JSONObject().put("id", "demo-" + System.currentTimeMillis())
                            .put("name", voiceName).put("char", voiceName.substring(0, 1))
                            .put("tag", "我的音色").put("text", text);
            }
            case "deleteVoice": {
                return Engines.deleteVoice(App.ctx(), a.getString(0));
            }
            case "setDefaultVoice": {
                return Engines.setDefaultVoice(App.ctx(), a.getString(0));
            }
            case "translate": {
                // 翻译模型未接入，返回空让前端回退到本地词典
                return "";
            }
            case "status": {
                JSONObject s = new JSONObject();
                s.put("ttsReady", Engines.ttsReady());
                s.put("asrReady", Engines.asrReady());
                s.put("defaultVoice", Engines.defaultVoiceName(App.ctx()));
                return s;
            }
            case "requestMic": {
                // 由前端点录音时调用：确保运行时麦克风权限已授予
                boolean granted = PermissionHelper.ensureRecordAudio((android.app.Activity) webView.getContext());
                return granted;
            }
            case "recStart": {
                // 原生录音：申请权限（如需）后启动 AudioRecord
                if (!Recorder.hasPermission(App.ctx())) {
                    PermissionHelper.ensureRecordAudio((android.app.Activity) webView.getContext());
                }
                boolean started = Recorder.start(App.ctx());
                return started;
            }
            case "recStop": {
                byte[] wav = Recorder.stop();
                return wav == null ? "" : Base64.encodeToString(wav, Base64.NO_WRAP);
            }
            case "recPeak": {
                return Recorder.getPeak();
            }
            default:
                throw new IllegalArgumentException("未知桥接方法: " + name);
        }
    }

    private void callback(String id, boolean ok, Object value, String error) {
        String resultJson;
        try {
            JSONObject r = new JSONObject();
            r.put("ok", ok);
            if (ok && value != null) r.put("value", value);
            if (!ok) r.put("error", error);
            resultJson = r.toString();
        } catch (Exception e) {
            resultJson = "{\"ok\":false,\"error\":\"回调序列化失败\"}";
        }
        final String js = "window.__bridgeResolve(" + JSONObject.quote(id) + "," + resultJson + ")";
        webView.post(() -> webView.evaluateJavascript(js, null));
    }

    public void shutdown() {
        pool.shutdownNow();
    }
}
