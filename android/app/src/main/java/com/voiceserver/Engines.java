package com.voiceserver;

import android.content.Context;
import android.content.res.AssetManager;

import com.k2fsa.sherpa.onnx.GenerationConfig;
import com.k2fsa.sherpa.onnx.GeneratedAudio;
import com.k2fsa.sherpa.onnx.OfflineModelConfig;
import com.k2fsa.sherpa.onnx.OfflineRecognizer;
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig;
import com.k2fsa.sherpa.onnx.OfflineSenseVoiceModelConfig;
import com.k2fsa.sherpa.onnx.OfflineStream;
import com.k2fsa.sherpa.onnx.OfflineTts;
import com.k2fsa.sherpa.onnx.OfflineTtsConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsZipVoiceModelConfig;
import com.k2fsa.sherpa.onnx.WaveData;
import com.k2fsa.sherpa.onnx.WaveReader;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** 引擎单例：TTS（ZipVoice int8 音色克隆）+ ASR（SenseVoice int8）+ 音色管理 */
public final class Engines {
    private static volatile OfflineTts tts = null;
    private static volatile OfflineRecognizer asr = null;
    private static final Object TTS_LOCK = new Object();
    private static final Object ASR_LOCK = new Object();

    private Engines() {}

    public static File modelsRoot(Context c) { return new File(c.getFilesDir(), "models"); }
    public static File voicesRoot(Context c) { return new File(c.getFilesDir(), "voices"); }

    public static boolean assetsCopied(Context c) {
        return new File(modelsRoot(c), "asr/model.int8.onnx").isFile()
                && new File(modelsRoot(c), "tts/decoder.int8.onnx").isFile();
    }

    public interface Progress { void onProgress(String msg); }

    public static void copyAssets(Context c, Progress p) {
        File root = modelsRoot(c);
        copyAssetDir(c.getAssets(), "asr", new File(root, "asr"), p);
        copyAssetDir(c.getAssets(), "tts", new File(root, "tts"), p);
    }

    private static void copyAssetDir(AssetManager am, String from, File to, Progress p) {
        String[] names;
        try { names = am.list(from); } catch (Throwable t) { return; }
        if (names == null) return;
        to.mkdirs();
        for (String name : names) {
            File f = new File(to, name);
            if (f.isFile() && f.length() > 0) continue;
            p.onProgress("解压模型: " + from + "/" + name);
            try (java.io.InputStream in = am.open(from + "/" + name);
                 FileOutputStream out = new FileOutputStream(f)) {
                byte[] buf = new byte[1 << 20];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            } catch (Throwable ignored) {}
        }
    }

    /** 内置音色播种：首次启动复制内置角色音色 */
    public static void seedBuiltInVoices(Context c, Progress p) {
        File root = voicesRoot(c);
        File meta = new File(root, "voices.json");
        if (!meta.isFile()) {
            try (java.io.InputStream in = c.getAssets().open("voices/voices.json")) {
                root.mkdirs();
                writeBytes(meta, readAll(in));
            } catch (Throwable ignored) {}
        }
        String[] names;
        try { names = c.getAssets().list("voices"); } catch (Throwable t) { return; }
        if (names == null) return;
        for (String name : names) {
            if (!name.endsWith(".wav")) continue;
            File f = new File(root, name);
            if (f.isFile() && f.length() > 0) continue;
            p.onProgress("内置音色: " + name);
            try (java.io.InputStream in = c.getAssets().open("voices/" + name)) {
                writeBytes(f, readAll(in));
            } catch (Throwable ignored) {}
        }
    }

    public static boolean ttsReady() { synchronized (TTS_LOCK) { return tts != null; } }
    public static boolean asrReady() { synchronized (ASR_LOCK) { return asr != null; } }

    /** 校验模型文件齐全，避免 native 层找不到文件时 abort 导致整个进程闪退 */
    private static boolean allExist(File dir, String... names) {
        for (String n : names) {
            File f = new File(dir, n);
            if (!f.isFile() || f.length() == 0) return false;
        }
        return true;
    }

    public static void initTts(Context c, Progress done) {
        synchronized (TTS_LOCK) {
            if (tts != null) return;
            File dirF = new File(modelsRoot(c), "tts");
            if (!allExist(dirF, "tokens.txt", "lexicon.txt", "encoder.int8.onnx",
                    "decoder.int8.onnx", "vocos_24khz.onnx")) {
                done.onProgress("TTS 模型文件缺失，已跳过（请检查存储/重装）");
                return;
            }
            try {
                String dir = dirF.getAbsolutePath();
                OfflineTtsZipVoiceModelConfig zip = new OfflineTtsZipVoiceModelConfig();
                zip.setTokens(dir + "/tokens.txt");
                zip.setLexicon(dir + "/lexicon.txt");
                zip.setEncoder(dir + "/encoder.int8.onnx");
                zip.setDecoder(dir + "/decoder.int8.onnx");
                zip.setVocoder(dir + "/vocos_24khz.onnx");

                OfflineTtsModelConfig model = new OfflineTtsModelConfig();
                model.setZipvoice(zip);
                model.setNumThreads(2);
                model.setDebug(false);
                model.setProvider("cpu");

                OfflineTtsConfig cfg = new OfflineTtsConfig();
                cfg.setModel(model);
                cfg.setRuleFsts("");
                cfg.setMaxNumSentences(1);
                cfg.setSilenceScale(0.2f);

                tts = new OfflineTts(null, cfg);
                done.onProgress("TTS 引擎就绪 (ZipVoice int8)");
            } catch (Throwable t) {
                tts = null;
                done.onProgress("TTS 初始化失败: " + safeMsg(t));
            }
        }
    }

    public static void initAsr(Context c, Progress done) {
        synchronized (ASR_LOCK) {
            if (asr != null) return;
            File dirF = new File(modelsRoot(c), "asr");
            if (!allExist(dirF, "model.int8.onnx", "tokens.txt")) {
                done.onProgress("ASR 模型文件缺失，已跳过（请检查存储/重装）");
                return;
            }
            try {
                String dir = dirF.getAbsolutePath();
                OfflineSenseVoiceModelConfig sv = new OfflineSenseVoiceModelConfig();
                sv.setModel(dir + "/model.int8.onnx");
                sv.setLanguage("");
                sv.setUseInverseTextNormalization(true);

                OfflineModelConfig model = new OfflineModelConfig();
                model.setSenseVoice(sv);
                model.setTokens(dir + "/tokens.txt");
                model.setNumThreads(2);
                model.setDebug(false);
                model.setProvider("cpu");

                OfflineRecognizerConfig cfg = new OfflineRecognizerConfig();
                cfg.setModelConfig(model);

                asr = new OfflineRecognizer(null, cfg);
                done.onProgress("ASR 引擎就绪 (SenseVoice int8)");
            } catch (Throwable t) {
                asr = null;
                done.onProgress("ASR 初始化失败: " + safeMsg(t));
            }
        }
    }

    /** 合成：voiceId='default' 用默认音色；返回 WAV 字节 */
    public static byte[] synthesize(Context c, String text, String voiceId, float speed, int steps) {
        OfflineTts engine;
        synchronized (TTS_LOCK) { engine = tts; }
        if (engine == null) throw new IllegalStateException("TTS 引擎未就绪，请稍候重试");

        VoiceMeta voice = resolveVoice(c, voiceId);
        GenerationConfig gc = new GenerationConfig();
        gc.setSilenceScale(0.2f);
        gc.setSpeed(speed);
        gc.setNumSteps(steps);
        if (voice != null) {
            File ref = new File(voicesRoot(c), voice.id + ".wav");
            if (ref.isFile()) {
                WaveData wave = WaveReader.Companion.readWave(ref.getAbsolutePath());
                gc.setReferenceAudio(wave.getSamples());
                gc.setReferenceSampleRate(wave.getSampleRate());
                gc.setReferenceText(voice.text);
            }
        }
        Map<String, String> extra = new HashMap<>();
        extra.put("min_char_in_sentence", "10");
        gc.setExtra(extra);

        GeneratedAudio audio;
        synchronized (TTS_LOCK) { audio = engine.generateWithConfig(text, gc); }
        return Wav.encode(audio.getSamples(), audio.getSampleRate());
    }

    /** 识别 WAV 字节，返回文本 */
    public static String recognize(Context c, byte[] wavBytes) {
        OfflineRecognizer engine;
        synchronized (ASR_LOCK) { engine = asr; }
        if (engine == null) throw new IllegalStateException("ASR 引擎未就绪，请稍候重试");
        Wav.Decoded d = Wav.decode(wavBytes);
        OfflineStream stream = engine.createStream();
        try {
            stream.acceptWaveform(d.samples, d.sampleRate);
            engine.decode(stream);
            return engine.getResult(stream).getText();
        } finally {
            stream.release();
        }
    }

    // ---------------- 音色管理 ----------------
    public static final class VoiceMeta {
        public final String id, name, text, chr, tag, desc;
        public final boolean isDefault;
        public VoiceMeta(String id, String name, String text, boolean isDefault, String chr, String tag, String desc) {
            this.id = id; this.name = name; this.text = text; this.isDefault = isDefault;
            this.chr = chr; this.tag = tag; this.desc = desc;
        }
        public JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("id", id).put("name", name).put("text", text)
                        .put("default", isDefault).put("char", chr).put("tag", tag);
            } catch (Throwable ignored) {}
            return o;
        }
    }

    private static File metaFile(Context c) { return new File(voicesRoot(c), "voices.json"); }

    public static List<VoiceMeta> listVoices(Context c) {
        File f = metaFile(c);
        if (!f.isFile()) return Collections.emptyList();
        try {
            JSONArray arr = new JSONArray(readText(f));
            List<VoiceMeta> out = new ArrayList<>();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                String name = o.getString("name");
                out.add(new VoiceMeta(
                        o.getString("id"), name, o.getString("text"), o.getBoolean("default"),
                        o.optString("char", name.isEmpty() ? "音" : name.substring(0, 1)),
                        o.optString("tag", ""), o.optString("desc", "")));
            }
            return out;
        } catch (Throwable t) {
            return Collections.emptyList();
        }
    }

    private static void saveVoices(Context c, List<VoiceMeta> voices) {
        JSONArray arr = new JSONArray();
        for (VoiceMeta v : voices) arr.put(v.toJson());
        try {
            writeBytes(metaFile(c), arr.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Throwable ignored) {}
    }

    public static VoiceMeta addVoice(Context c, String name, String text, byte[] wavBytes) {
        String id = "v" + (System.currentTimeMillis() % 100000000L);
        try {
            writeBytes(new File(voicesRoot(c), id + ".wav"), wavBytes);
        } catch (IOException e) { throw new RuntimeException("保存音频失败: " + e.getMessage()); }
        List<VoiceMeta> voices = new ArrayList<>(listVoices(c));
        VoiceMeta meta = new VoiceMeta(id, name, text, voices.isEmpty(),
                name.isEmpty() ? "音" : name.substring(0, 1), "我的音色", "");
        voices.add(meta);
        saveVoices(c, voices);
        return meta;
    }

    public static boolean deleteVoice(Context c, String id) {
        List<VoiceMeta> voices = new ArrayList<>(listVoices(c));
        VoiceMeta target = null;
        for (VoiceMeta v : voices) if (v.id.equals(id)) { target = v; break; }
        if (target == null) return false;
        voices.remove(target);
        if (target.isDefault && !voices.isEmpty()) voices.set(0, copyDefault(voices.get(0)));
        saveVoices(c, voices);
        new File(voicesRoot(c), id + ".wav").delete();
        return true;
    }

    private static VoiceMeta copyDefault(VoiceMeta v) {
        return new VoiceMeta(v.id, v.name, v.text, true, v.chr, v.tag, v.desc);
    }

    public static boolean setDefaultVoice(Context c, String id) {
        List<VoiceMeta> voices = listVoices(c);
        boolean found = false;
        for (VoiceMeta v : voices) if (v.id.equals(id)) { found = true; break; }
        if (!found) return false;
        List<VoiceMeta> out = new ArrayList<>();
        for (VoiceMeta v : voices) out.add(new VoiceMeta(v.id, v.name, v.text, v.id.equals(id), v.chr, v.tag, v.desc));
        saveVoices(c, out);
        return true;
    }

    public static VoiceMeta resolveVoice(Context c, String voiceId) {
        List<VoiceMeta> voices = listVoices(c);
        if ("default".equals(voiceId)) {
            for (VoiceMeta v : voices) if (v.isDefault) return v;
            return voices.isEmpty() ? null : voices.get(0);
        }
        for (VoiceMeta v : voices) if (v.id.equals(voiceId)) return v;
        return null;
    }

    public static String defaultVoiceName(Context c) {
        VoiceMeta v = resolveVoice(c, "default");
        return v == null ? "(无)" : v.name;
    }

    // ---------------- 传统 IO（替代 java.nio.file，避免 Android 兼容问题） ----------------
    private static byte[] readAll(java.io.InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        return bos.toByteArray();
    }

    private static String readText(File f) throws IOException {
        try (FileInputStream in = new FileInputStream(f)) {
            return new String(readAll(in), StandardCharsets.UTF_8);
        }
    }

    private static void writeBytes(File f, byte[] data) throws IOException {
        File parent = f.getParentFile();
        if (parent != null) parent.mkdirs();
        try (FileOutputStream out = new FileOutputStream(f)) {
            out.write(data);
        }
    }

    private static String safeMsg(Throwable t) {
        String m = t.getMessage();
        return (m == null || m.isEmpty()) ? t.getClass().getSimpleName() : m;
    }
}
