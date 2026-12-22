import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * O'YIN VIDEOSI (kamera integratsiyasi, sinov rejimi).
 *
 *  camera_agents        — klub kompyuteridagi video yozuvchi (desktop dastur): token xeshi,
 *                         «video yozish» kaliti, saqlash muddati, oxirgi hisobot.
 *                         Kamera manzili/paroli BU YERDA YO'Q — ular faqat klub kompyuterida.
 *  session_videos       — o'yin (sessiya) videosi: mijozga chekda beriladigan noyob kod.
 *  session_video_clips  — stol bo'yicha bo'laklar (sessiya segmentiga mos); Telegramga
 *                         yuklangan qismlar `parts` da (file_id qayta ishlatiladi).
 *  replay_requests      — botdagi so'rovlar navbati (qism yuklanishini kutadi).
 *  replay_chats         — bot chatlari: til va noto'g'ri kod urinishlari cheklovi.
 *
 * Yoqish/o'chirish platform_settings dagi platform_config jsonb ichida (cameraBeta).
 */
export class GameReplay1784250400000 implements MigrationInterface {
  name = 'GameReplay1784250400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "camera_agents" (
        "id" SERIAL NOT NULL,
        "clubId" integer NOT NULL,
        "enabled" boolean NOT NULL DEFAULT false,
        "tokenHash" varchar(64),
        "retentionDays" integer NOT NULL DEFAULT 7,
        "lastSeenAt" TIMESTAMP WITH TIME ZONE,
        "agentVersion" varchar(40),
        "lastIp" varchar(64),
        "status" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "tableIds" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_camera_agents" PRIMARY KEY ("id"),
        CONSTRAINT "uq_camera_agents_club" UNIQUE ("clubId"),
        CONSTRAINT "uq_camera_agents_token" UNIQUE ("tokenHash"),
        CONSTRAINT "chk_camera_agents_retention" CHECK ("retentionDays" BETWEEN 1 AND 90),
        CONSTRAINT "fk_camera_agents_club" FOREIGN KEY ("clubId") REFERENCES "clubs"("id") ON DELETE CASCADE
      )`,
    );

    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "session_videos" (
        "id" SERIAL NOT NULL,
        "clubId" integer NOT NULL,
        "sessionId" integer NOT NULL,
        "code" varchar(8) NOT NULL,
        "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        "endedAt" TIMESTAMP WITH TIME ZONE,
        "expiresAt" TIMESTAMP WITH TIME ZONE,
        "requestCount" integer NOT NULL DEFAULT 0,
        "lastRequestedAt" TIMESTAMP WITH TIME ZONE,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_session_videos" PRIMARY KEY ("id"),
        CONSTRAINT "uq_session_videos_session" UNIQUE ("sessionId"),
        CONSTRAINT "uq_session_videos_code" UNIQUE ("code"),
        CONSTRAINT "fk_session_videos_club" FOREIGN KEY ("clubId") REFERENCES "clubs"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_session_videos_session" FOREIGN KEY ("sessionId") REFERENCES "sessions"("id") ON DELETE CASCADE
      )`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_session_videos_club_created" ON "session_videos" ("clubId", "createdAt")`,
    );

    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "session_video_clips" (
        "id" SERIAL NOT NULL,
        "videoId" integer NOT NULL,
        "clubId" integer NOT NULL,
        "segmentId" integer NOT NULL,
        "tableId" integer NOT NULL,
        "tableName" varchar(100),
        "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        "endedAt" TIMESTAMP WITH TIME ZONE,
        "state" varchar(20) NOT NULL DEFAULT 'pending',
        "recordedSeconds" integer NOT NULL DEFAULT 0,
        "sizeBytes" bigint NOT NULL DEFAULT 0,
        "error" varchar(300),
        "parts" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_session_video_clips" PRIMARY KEY ("id"),
        CONSTRAINT "uq_session_video_clips_segment" UNIQUE ("segmentId"),
        CONSTRAINT "chk_session_video_clips_state" CHECK ("state" IN ('pending', 'recording', 'recorded', 'missing', 'failed', 'expired')),
        CONSTRAINT "fk_session_video_clips_video" FOREIGN KEY ("videoId") REFERENCES "session_videos"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_session_video_clips_club" FOREIGN KEY ("clubId") REFERENCES "clubs"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_session_video_clips_segment" FOREIGN KEY ("segmentId") REFERENCES "session_segments"("id") ON DELETE CASCADE
      )`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_session_video_clips_video" ON "session_video_clips" ("videoId")`,
    );
    // Yozuvchi so'rovi: klubdagi hali yakunlanmagan (yoziladigan/yozilayotgan) bo'laklar
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_session_video_clips_active" ON "session_video_clips" ("clubId") WHERE "state" IN ('pending', 'recording')`,
    );

    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "replay_requests" (
        "id" SERIAL NOT NULL,
        "videoId" integer NOT NULL,
        "clipId" integer,
        "partIndex" integer NOT NULL DEFAULT -1,
        "clubId" integer NOT NULL,
        "chatId" bigint NOT NULL,
        "lang" varchar(2) NOT NULL DEFAULT 'uz',
        "status" varchar(20) NOT NULL DEFAULT 'waiting',
        "error" varchar(300),
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_replay_requests" PRIMARY KEY ("id"),
        CONSTRAINT "chk_replay_requests_status" CHECK ("status" IN ('waiting', 'sent', 'failed', 'expired')),
        CONSTRAINT "fk_replay_requests_video" FOREIGN KEY ("videoId") REFERENCES "session_videos"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_replay_requests_clip" FOREIGN KEY ("clipId") REFERENCES "session_video_clips"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_replay_requests_club" FOREIGN KEY ("clubId") REFERENCES "clubs"("id") ON DELETE CASCADE
      )`,
    );
    // Bitta chat bir narsani bir vaqtda faqat bir marta kutadi (ikki marta bosish — bitta so'rov)
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_replay_requests_waiting" ON "replay_requests" ("videoId", "chatId", COALESCE("clipId", 0), "partIndex") WHERE "status" = 'waiting'`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_replay_requests_club_waiting" ON "replay_requests" ("clubId") WHERE "status" = 'waiting'`,
    );

    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "replay_chats" (
        "chatId" bigint NOT NULL,
        "lang" varchar(2) NOT NULL DEFAULT 'uz',
        "failedAttempts" integer NOT NULL DEFAULT 0,
        "windowStartedAt" TIMESTAMP WITH TIME ZONE,
        "blockedUntil" TIMESTAMP WITH TIME ZONE,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_replay_chats" PRIMARY KEY ("chatId")
      )`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "replay_chats"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "replay_requests"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "session_video_clips"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "session_videos"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "camera_agents"`);
  }
}
