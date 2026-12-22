import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ClipPart, ClipState } from '../../entities/session-video-clip.entity';
import { CameraMediaService } from './camera-media.service';
import { CameraUploadsService } from './camera-uploads.service';
import { AGENT_ONLINE_MS, CamerasService } from './cameras.service';

/** Nega qismni saytda ko'rsatib bo'lmaydi */
export type PlaybackUnavailableReason =
  | 'recording' // o'yin (shu stoldagi bo'lak) hali yozilyapti
  | 'not_recorded' // kamera yozmagan (ulanmagan, xato)
  | 'lost' // klub kompyuterida yozuv o'chgan
  | 'expired' // saqlash muddati tugagan
  | 'deleted' // admin o'chirgan
  | 'no_recorder'; // klubga yozuvchi kompyuter ulanmagan

export type PlaybackStatus =
  | { state: 'ready'; url: string; expiresAt: string; sizeBytes: number; durationSec: number }
  | {
      state: 'preparing';
      /** Klub kompyuteri aloqada (yo'q bo'lsa — yoqilishi bilan yuklanadi) */
      recorderOnline: boolean;
      /** Kompyuter hozir boshqa qismni yuklayapti — navbatda */
      queued: boolean;
      /** Yuklash boshlangan bo'lsa: kelgan va jami baytlar */
      received: number | null;
      size: number | null;
    }
  | { state: 'unavailable'; reason: PlaybackUnavailableReason };

interface ClipRow {
  clipId: number;
  state: ClipState;
  error: string | null;
  parts: ClipPart[] | null;
  expiresAt: Date | null;
}

const unavailable = (reason: PlaybackUnavailableReason): PlaybackStatus => ({ state: 'unavailable', reason });

/**
 * O'yin tarixidagi PLEYER: xodim qismni ochadi — server nusxasi bo'lsa darhol imzoli havola,
 * bo'lmasa klub kompyuteridan so'raladi va holat (navbat, yuklash foizi) qaytariladi.
 * Pleyer shu so'rovni bir necha soniyada takrorlaydi (so'rov kuchini ham yangilaydi).
 */
@Injectable()
export class CameraPlaybackService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly cameras: CamerasService,
    private readonly media: CameraMediaService,
    private readonly uploads: CameraUploadsService,
  ) {}

  async play(clubId: number, sessionId: number, clipId: number, part: number): Promise<PlaybackStatus> {
    const [row] = (await this.dataSource.query(
      `SELECT c.id AS "clipId", c.state, c.error, c.parts, v."expiresAt"
         FROM session_videos v
         JOIN session_video_clips c ON c."videoId" = v.id
        WHERE v."clubId" = $1 AND v."sessionId" = $2 AND c.id = $3`,
      [clubId, sessionId, clipId],
    )) as ClipRow[];
    if (!row) throw new NotFoundException({ key: 'cameras.videoNotFound' });

    const expired = row.state === 'expired' || (row.expiresAt != null && new Date(row.expiresAt).getTime() <= Date.now());
    if (expired) {
      this.media.dropClips([clipId]);
      if (row.error === 'deleted') return unavailable('deleted');
      return unavailable(row.error === 'data_lost' ? 'lost' : 'expired');
    }
    if (row.state === 'pending' || row.state === 'recording') return unavailable('recording');
    if (row.state !== 'recorded') return unavailable('not_recorded');

    const meta = Array.isArray(row.parts) ? row.parts[part] : undefined;
    if (!meta) throw new NotFoundException({ key: 'cameras.videoNotFound' });

    const cached = this.media.get(clipId, part);
    if (cached && cached.clubId === clubId) {
      this.media.release(clipId, part);
      const { token, expiresAt } = this.media.sign(cached);
      return {
        state: 'ready',
        url: `/camera-media/${token}`,
        expiresAt,
        sizeBytes: cached.sizeBytes,
        durationSec: cached.durationSec ?? meta.durationSec,
      };
    }
    if (meta.lost || row.error === 'data_lost') return unavailable('lost');

    const [agent] = (await this.dataSource.query(
      `SELECT "tokenHash", "lastSeenAt" FROM camera_agents WHERE "clubId" = $1`,
      [clubId],
    )) as Array<{ tokenHash: string | null; lastSeenAt: Date | null }>;
    if (!agent?.tokenHash) return unavailable('no_recorder');

    if (this.media.want(clubId, clipId, part)) this.cameras.wake(clubId);
    const progress = this.uploads.progressOf(clubId, clipId, part);
    return {
      state: 'preparing',
      recorderOnline: Boolean(agent.lastSeenAt && Date.now() - new Date(agent.lastSeenAt).getTime() < AGENT_ONLINE_MS),
      queued: !progress && this.uploads.busyWithOther(clubId, clipId, part),
      received: progress?.received ?? null,
      size: progress?.size ?? null,
    };
  }
}
