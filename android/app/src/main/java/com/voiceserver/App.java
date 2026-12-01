package com.voiceserver;

import android.app.Application;
import android.content.Context;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;

/** 全局 Context，供 JsBridge 等后台组件访问；兜底捕获未处理异常写日志 */
public class App extends Application {
    private static Context ctx;
    private static final String TAG = "ShengLing";

    @Override
    public void onCreate() {
        super.onCreate();
        ctx = getApplicationContext();
        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, throwable) -> {
            try {
                StringWriter sw = new StringWriter();
                PrintWriter pw = new PrintWriter(sw);
                pw.println("thread=" + thread.getName());
                throwable.printStackTrace(pw);
                pw.flush();
                Log.e(TAG, "未捕获异常:\n" + sw);
                File f = new File(getFilesDir(), "crash.log");
                try (FileOutputStream out = new FileOutputStream(f, true)) {
                    out.write((sw.toString() + "\n====\n").getBytes("UTF-8"));
                }
            } catch (Throwable ignored) {}
            if (prev != null) prev.uncaughtException(thread, throwable);
        });
    }

    public static Context ctx() {
        return ctx;
    }
}
