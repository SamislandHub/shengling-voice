package com.voiceserver;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.File;
import java.io.InputStream;

/** Java + WebView 混合架构主界面：加载统一 web 前端，注入 SLBridge */
public class MainActivity extends Activity {
    private static final int REQ_PERMS = 1;
    // 用官方 WebViewAssetLoader 约定的域名，WebView 视为安全来源，getUserMedia 可用
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private WebView web;
    private JsBridge bridge;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.parseColor("#f6f7fb"));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            getWindow().getDecorView().setSystemUiVisibility(
                    android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        }

        web = new WebView(this);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            s.setForceDark(WebSettings.FORCE_DARK_OFF);
        }

        // 用安全 origin 提供 assets：file:// 不是安全上下文，getUserMedia 会被拒绝
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                Uri uri = req.getUrl();
                if (!ORIGIN.equals(uri.getScheme() + "://" + uri.getHost())) return null;
                String path = uri.getPath();
                if (path == null || path.equals("/") || path.equals("/index.html")) path = "/web/index.html";
                else if (!path.startsWith("/web/")) path = "/web" + path;
                String asset = path.startsWith("/") ? path.substring(1) : path;
                try {
                    InputStream is = getAssets().open(asset);
                    String mime = asset.endsWith(".html") ? "text/html"
                            : asset.endsWith(".js") ? "application/javascript"
                            : asset.endsWith(".css") ? "text/css"
                            : asset.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream";
                    // mimeType 只传纯类型，编码走独立参数：mimeType 里带 charset 会被部分 WebView 当作纯文本渲染
                    return new WebResourceResponse(mime, "utf-8", is);
                } catch (Exception e) {
                    return null;
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    try { request.grant(request.getResources()); }
                    catch (Throwable ignored) {}
                });
            }
        });

        bridge = new JsBridge(web);
        // 注入 NativeBridge：web/native-bridge.js 会在页面脚本最前面把它包装成 Promise 化的 SLBridge
        web.addJavascriptInterface(bridge, "NativeBridge");

        requestPerms();
        prepareModels();

        web.loadUrl(ORIGIN + "/index.html");
    }

    private void requestPerms() {
        java.util.List<String> perms = new java.util.ArrayList<>();
        perms.add(Manifest.permission.RECORD_AUDIO);
        if (Build.VERSION.SDK_INT >= 33) perms.add(Manifest.permission.POST_NOTIFICATIONS);
        java.util.List<String> missing = new java.util.ArrayList<>();
        for (String p : perms) {
            if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) missing.add(p);
        }
        if (!missing.isEmpty()) requestPermissions(missing.toArray(new String[0]), REQ_PERMS);
    }

    /** 首启解压模型并初始化引擎（后台线程），整体兜底任何 Error 避免杀进程 */
    private void prepareModels() {
        new Thread(() -> {
            try {
                if (!Engines.assetsCopied(this)) Engines.copyAssets(this, msg -> log(msg));
                Engines.seedBuiltInVoices(this, msg -> log(msg));
                Engines.initTts(this, msg -> log(msg));
                Engines.initAsr(this, msg -> log(msg));
            } catch (Throwable t) {
                log("引擎初始化异常: " + (t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage()));
            }
        }, "engine-init").start();
    }

    private void log(String msg) {
        final String safe = msg.replace("'", "\\'").replace("\n", " ").replace("\\", "\\\\");
        web.post(() -> {
            web.evaluateJavascript("console.log('[声灵] " + safe + "')", null);
            // 引擎关键状态用 toast 直接呈现，便于用户和诊断查看
            if (msg.contains("就绪") || msg.contains("失败") || msg.contains("缺失")
                    || msg.contains("异常") || msg.contains("解压完成")) {
                Toast.makeText(this, msg, Toast.LENGTH_LONG).show();
            }
        });
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        PermissionHelper.onResult();
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (bridge != null) bridge.shutdown();
        super.onDestroy();
    }
}
