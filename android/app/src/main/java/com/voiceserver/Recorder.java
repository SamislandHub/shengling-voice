package com.voiceserver;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;

import java.io.ByteArrayOutputStream;

/**
 * 原生麦克风录音器：16kHz / 单声道 / 16bit PCM，输出标准 WAV。
 * 绕开 WebView getUserMedia 的权限/安全上下文兼容问题。
 */
public final class Recorder {
    private static final int RATE = 16000;
    private static volatile AudioRecord record = null;
    private static volatile Thread thread = null;
    private static volatile boolean recording = false;
    private static final ByteArrayOutputStream PCM = new ByteArrayOutputStream();
    private static volatile float peak = 0f;

    private Recorder() {}

    public static boolean hasPermission(Context c) {
        return c.checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED;
    }

    public static synchronized boolean start(Context c) {
        if (recording) return true;
        if (!hasPermission(c)) return false;
        try {
            int min = AudioRecord.getMinBufferSize(RATE,
                    AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            if (min <= 0) return false;
            final int bufSize = Math.max(min, RATE); // 至少 1 秒缓冲
            record = new AudioRecord(MediaRecorder.AudioSource.MIC, RATE,
                    AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSize);
            if (record.getState() != AudioRecord.STATE_INITIALIZED) {
                record.release(); record = null; return false;
            }
            PCM.reset();
            peak = 0;
            record.startRecording();
            recording = true;
            thread = new Thread(() -> {
                byte[] buf = new byte[bufSize];
                while (recording && record != null) {
                    int n = record.read(buf, 0, buf.length);
                    if (n > 0) {
                        synchronized (PCM) { PCM.write(buf, 0, n); }
                        // 计算峰值（每 16 个采样取一个，大致估算）
                        int p = 0;
                        for (int i = 0; i + 1 < n; i += 32) {
                            int s = (buf[i + 1] << 8) | (buf[i] & 0xFF);
                            int v = Math.abs(s);
                            if (v > p) p = v;
                        }
                        peak = Math.max(peak, p / 32768f);
                    }
                }
            }, "recorder");
            thread.start();
            return true;
        } catch (Throwable t) {
            try { if (record != null) { record.release(); } } catch (Throwable ignored) {}
            record = null;
            return false;
        }
    }

    /** 停止录音并返回 WAV 字节；未录音或失败返回 null */
    public static synchronized byte[] stop() {
        if (!recording) return null;
        recording = false;
        try { if (thread != null) thread.join(500); } catch (Throwable ignored) {}
        try {
            if (record != null) {
                record.stop();
                record.release();
            }
        } catch (Throwable ignored) {}
        record = null;
        thread = null;
        byte[] pcm;
        synchronized (PCM) { pcm = PCM.toByteArray(); }
        if (pcm.length == 0) return null;
        return Wav.encodePcm16(pcm, RATE);
    }

    public static float getPeak() {
        float p = peak;
        peak = 0; // 读取后清零，让前端拿到实时波动
        return p;
    }

    public static boolean isRecording() { return recording; }
}
