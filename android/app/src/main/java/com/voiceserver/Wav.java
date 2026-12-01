package com.voiceserver;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;

/** WAV 编解码：float[] <-> PCM16 WAV 字节 */
public final class Wav {
    private Wav() {}

    /** float(-1..1) 编码为单声道 16bit WAV */
    public static byte[] encode(float[] samples, int sampleRate) {
        ByteArrayOutputStream out = new ByteArrayOutputStream(44 + samples.length * 2);
        int dataLen = samples.length * 2;
        writeStr(out, "RIFF"); writeI32(out, 36 + dataLen); writeStr(out, "WAVE");
        writeStr(out, "fmt "); writeI32(out, 16); writeI16(out, 1); writeI16(out, 1);
        writeI32(out, sampleRate); writeI32(out, sampleRate * 2); writeI16(out, 2); writeI16(out, 16);
        writeStr(out, "data"); writeI32(out, dataLen);
        for (float s : samples) {
            int v = (int) (Math.max(-1f, Math.min(1f, s)) * 32767);
            writeI16(out, v);
        }
        return out.toByteArray();
    }

    /** 把 16bit PCM（小端，单声道）字节直接封装成 WAV 文件字节 */
    public static byte[] encodePcm16(byte[] pcm, int sampleRate) {
        ByteArrayOutputStream out = new ByteArrayOutputStream(44 + pcm.length);
        writeStr(out, "RIFF"); writeI32(out, 36 + pcm.length); writeStr(out, "WAVE");
        writeStr(out, "fmt "); writeI32(out, 16); writeI16(out, 1); writeI16(out, 1);
        writeI32(out, sampleRate); writeI32(out, sampleRate * 2); writeI16(out, 2); writeI16(out, 16);
        writeStr(out, "data"); writeI32(out, pcm.length);
        out.write(pcm, 0, pcm.length);
        return out.toByteArray();
    }

    /** 解码 WAV（16bit PCM 或 32bit float，单/双声道）为 {samples, sampleRate} */
    public static Decoded decode(byte[] bytes) {
        // 找 data 块
        int pos = 12, dataStart = -1, dataLen = bytes.length - 44;
        int format = 1, bits = 16;
        int sampleRate = 16000, channels = 1;
        while (pos + 8 <= bytes.length) {
            String id = ascii(bytes, pos, 4);
            int size = readI32(bytes, pos + 4);
            if (id.equals("fmt ")) {
                format = readI16(bytes, pos + 8);
                channels = readI16(bytes, pos + 10);
                sampleRate = readI32(bytes, pos + 12);
                bits = readI16(bytes, pos + 8 + 16);
            } else if (id.equals("data")) {
                dataStart = pos + 8;
                dataLen = Math.min(size, bytes.length - dataStart);
                break;
            }
            pos += 8 + size + (size % 2);
        }
        if (dataStart < 0) throw new IllegalArgumentException("WAV 中未找到 data 块");

        java.util.ArrayList<Float> list = new java.util.ArrayList<>(dataLen / (bits / 8) / channels);
        if (format == 3 && bits == 32) {
            int i = dataStart;
            while (i + 4 * channels <= dataStart + dataLen) {
                float acc = 0;
                for (int c = 0; c < channels; c++) {
                    acc += Float.intBitsToFloat(readI32(bytes, i + 4 * c));
                }
                list.add(acc / channels);
                i += 4 * channels;
            }
        } else {
            int i = dataStart;
            while (i + 2 * channels <= dataStart + dataLen) {
                int acc = 0;
                for (int c = 0; c < channels; c++) acc += readI16(bytes, i + 2 * c);
                list.add(acc / channels / 32767f);
                i += 2 * channels;
            }
        }
        float[] out = new float[list.size()];
        for (int i = 0; i < out.length; i++) out[i] = list.get(i);
        return new Decoded(out, sampleRate);
    }

    public static final class Decoded {
        public final float[] samples;
        public final int sampleRate;
        public Decoded(float[] samples, int sampleRate) {
            this.samples = samples; this.sampleRate = sampleRate;
        }
    }

    private static void writeStr(ByteArrayOutputStream o, String s) {
        for (byte b : s.getBytes(java.nio.charset.StandardCharsets.US_ASCII)) o.write(b & 0xFF);
    }
    private static void writeI16(ByteArrayOutputStream o, int v) {
        o.write(v & 0xFF); o.write((v >> 8) & 0xFF);
    }
    private static void writeI32(ByteArrayOutputStream o, int v) {
        o.write(v & 0xFF); o.write((v >> 8) & 0xFF); o.write((v >> 16) & 0xFF); o.write((v >> 24) & 0xFF);
    }
    private static String ascii(byte[] b, int off, int len) {
        return new String(b, off, len, java.nio.charset.StandardCharsets.US_ASCII);
    }
    private static int readI16(byte[] b, int off) {
        return (b[off] & 0xFF) | ((b[off + 1] & 0xFF) << 8);
    }
    private static int readI32(byte[] b, int off) {
        return (b[off] & 0xFF) | ((b[off + 1] & 0xFF) << 8)
                | ((b[off + 2] & 0xFF) << 16) | ((b[off + 3] & 0xFF) << 24);
    }
}
