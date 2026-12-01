package com.voiceserver;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** 麦克风运行时权限辅助：确保录音前权限到位 */
public final class PermissionHelper {
    private static final int REQ = 2001;
    private static volatile CountDownLatch latch = null;

    private PermissionHelper() {}

    /** 在任意线程调用；主线程弹权限并等待结果（最多 15 秒） */
    public static boolean ensureRecordAudio(final Activity activity) {
        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED) return true;
        final CountDownLatch myLatch = new CountDownLatch(1);
        latch = myLatch;
        activity.runOnUiThread(() -> {
            try { activity.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ); }
            catch (Throwable t) { myLatch.countDown(); }
        });
        try { myLatch.await(15, TimeUnit.SECONDS); }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); }
        return activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED;
    }

    /** Activity.onRequestPermissionsResult 中调用，唤醒等待 */
    public static void onResult() {
        CountDownLatch l = latch;
        if (l != null) { l.countDown(); latch = null; }
    }
}
