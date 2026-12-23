import { describe, expect, it } from 'vitest';
import type { SessionVideo } from '../types';
import {
  adjacentPart,
  audioCodecLabel,
  botUsernameOf,
  cameraAudioState,
  cameraHostLabel,
  cameraLiveState,
  clipErrorKey,
  desktopAudioState,
  formatBytes,
  isHevc,
  partTimeRange,
  splitDuration,
  uploadPercent,
  vendorLabelOf,
  videoFileName,
  videoIsLive,
  videoParts,
  videoStateKey,
  videoStateColor,
} from './cameras';

type Clip = SessionVideo['clips'][number];
const clip = (over: Partial<Clip>): Clip => ({
  id: 1,
  tableId: 1,
  tableName: 'Stol 1',
  startedAt: '2026-12-22T15:00:00.000Z',
  endedAt: '2026-12-22T15:30:00.000Z',
  state: 'recorded',
  recordedSeconds: 1800,
  sizeBytes: 0,
  parts: 0,
  error: null,
  ...over,
});

describe('saytdagi pleyer: qismlar', () => {
  // Stol ko'chgan o'yin: 2-stoldagi bo'lak ro'yxatda keyin keladi, raqamlash botdagidek davom etadi
  const video = {
    clips: [
      clip({
        id: 7,
        tableName: 'Stol 2',
        startedAt: '2026-12-22T15:20:00.000Z',
        partList: [{ startSec: 0, durationSec: 600, sizeBytes: 30, available: true }],
      }),
      clip({
        id: 5,
        partList: [
          { startSec: 0, durationSec: 600, sizeBytes: 10, available: true },
          { startSec: 600, durationSec: 600, sizeBytes: 20, available: false },
        ],
      }),
      clip({ id: 9, state: 'recording', partList: [] }),
      clip({ id: 11, state: 'expired' }),
    ],
  };

  it('vaqt bo‘yicha tartiblaydi, haqiqiy vaqt oralig‘ini hisoblaydi', () => {
    const parts = videoParts(video);
    expect(parts.map((p) => [p.key, p.index, p.tableName, p.available])).toEqual([
      ['5:0', 1, 'Stol 1', true],
      ['5:1', 2, 'Stol 1', false],
      ['7:0', 3, 'Stol 2', true],
    ]);
    expect(parts[1].from).toBe('2026-12-22T15:10:00.000Z');
    expect(parts[1].to).toBe('2026-12-22T15:20:00.000Z');
    expect(parts[2].sizeBytes).toBe(30);
    // Eski server (partList yo'q) — pleyer ro'yxati bo'sh
    expect(videoParts({ clips: [clip({ parts: 2 })] })).toEqual([]);
  });

  it('keyingi/oldingi qism saqlanmaganini o‘tkazib yuboradi', () => {
    const parts = videoParts(video);
    expect(adjacentPart(parts, '5:0', 1)?.key).toBe('7:0');
    expect(adjacentPart(parts, '7:0', -1)?.key).toBe('5:0');
    expect(adjacentPart(parts, '7:0', 1)).toBeNull();
    expect(adjacentPart(parts, '5:0', -1)).toBeNull();
    expect(adjacentPart(parts, 'yoq', 1)).toBeNull();
  });

  it('yuklash foizi va fayl nomi', () => {
    expect(uploadPercent(null, 100)).toBeNull();
    expect(uploadPercent(10, 0)).toBeNull();
    expect(uploadPercent(0, 400)).toBe(0);
    expect(uploadPercent(199, 400)).toBe(49);
    expect(uploadPercent(500, 400)).toBe(100);
    expect(videoFileName('4PEA-3NQX', 2)).toBe('video-4PEA-3NQX-2.mp4');
    expect(videoFileName('../a b', 1)).toBe('video-ab-1.mp4');
  });

  it('qism vaqti: bir daqiqa ichidagi qisqa qism soniyalar bilan', () => {
    const at = (h: number, m: number, s: number) => new Date(2026, 11, 22, h, m, s).toISOString();
    expect(partTimeRange(at(21, 36, 9), at(21, 48, 30))).toBe('21:36–21:48');
    expect(partTimeRange(at(21, 36, 9), at(21, 36, 52))).toBe('21:36:09–21:36:52');
    expect(partTimeRange(at(9, 5, 0), at(9, 6, 0))).toBe('09:05–09:06');
    expect(partTimeRange('yoq', at(9, 6, 0))).toBe('—');
  });
});

describe('kameralar yordamchilari', () => {
  it('hajmni o‘qiladigan qiladi', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(45 * 1024 * 1024)).toBe('45.0 MB');
    expect(formatBytes(150 * 1024 ** 3)).toBe('150 GB');
    expect(formatBytes(undefined)).toBe('0 B');
  });

  it('kamera holati', () => {
    expect(cameraLiveState(null)).toBe('unknown');
    expect(cameraLiveState({ online: true, recording: true })).toBe('recording');
    expect(cameraLiveState({ online: true, recording: false })).toBe('online');
    expect(cameraLiveState({ online: false, recording: false })).toBe('offline');
  });

  it('video holati va kodlar', () => {
    expect(videoStateColor('ready')).toBe('green');
    expect(videoStateColor('recording')).toBe('red');
    expect(videoIsLive({ state: 'processing' })).toBe(true);
    expect(videoIsLive({ state: 'ready' })).toBe(false);
    expect(clipErrorKey('data_lost')).toBe('cameras.err_data_lost');
    expect(clipErrorKey('disk_full')).toBe('cameras.err_disk_full');
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    const lost = [{ error: 'data_lost' }];
    expect(videoStateKey({ state: 'expired', expiresAt: future, clips: lost })).toBe('cameras.state_lost');
    expect(videoStateKey({ state: 'expired', expiresAt: past, clips: lost })).toBe('cameras.state_expired');
    expect(videoStateKey({ state: 'expired', expiresAt: future, clips: [{ error: 'deleted' }] })).toBe('cameras.state_expired');
    expect(videoStateKey({ state: 'ready', expiresAt: future, clips: [{ error: null }] })).toBe('cameras.state_ready');
    expect(clipErrorKey("Login yoki parol noto'g'ri")).toBeNull();
    expect(isHevc('hevc')).toBe(true);
    expect(isHevc('h264')).toBe(false);
    expect(botUsernameOf('https://t.me/PrimeReplayBot?start=K7M2Q9XP')).toBe('PrimeReplayBot');
    expect(botUsernameOf('https://evil.example/x')).toBeNull();
    expect(splitDuration(4320)).toEqual({ h: 1, m: 12 });
    expect(vendorLabelOf('hikvision')).toBe('Hikvision');
    expect(vendorLabelOf('hikvision', [{ id: 'hikvision', label: 'Hikvision / HiWatch / EZVIZ' }])).toBe('Hikvision / HiWatch / EZVIZ');
    expect(vendorLabelOf('acme')).toBe('acme');
    expect(cameraHostLabel('test', 'test')).toBe('');
    expect(cameraHostLabel('hikvision', '192.168.1.64:554')).toBe('192.168.1.64:554');
  });
});

describe('kamera ovozi', () => {
  it('kodek nomi odamga tushunarli', () => {
    expect(audioCodecLabel('pcm_mulaw')).toBe('G.711μ');
    expect(audioCodecLabel('PCM_ALAW')).toBe('G.711A');
    expect(audioCodecLabel('adpcm_g726le')).toBe('G.726');
    expect(audioCodecLabel('aac')).toBe('AAC');
    expect(audioCodecLabel('pcm_s16le')).toBe('PCM');
    expect(audioCodecLabel(null)).toBe('');
  });

  it('holat: sozlamada o‘chirilgani ustun, noma’lum qiymat — null', () => {
    expect(cameraAudioState('on')).toBe('on');
    expect(cameraAudioState('failed', true)).toBe('failed');
    expect(cameraAudioState('on', false)).toBe('off');
    expect(cameraAudioState(null, false)).toBe('off');
    expect(cameraAudioState('kelajak')).toBeNull();
    expect(cameraAudioState(undefined)).toBeNull();
    expect(desktopAudioState({ audio: true, state: null })).toBeNull();
    expect(desktopAudioState({ audio: undefined, state: null })).toBeNull();
    expect(
      desktopAudioState({
        audio: true,
        state: { id: 'c', online: true, recording: true, lastError: null, codec: 'h264', width: 640, height: 360, audio: 'none' },
      }),
    ).toBe('none');
  });
});
