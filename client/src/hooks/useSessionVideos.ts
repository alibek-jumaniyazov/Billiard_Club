import { useCallback, useEffect, useRef, useState } from 'react';
import { camerasApi } from '../api';
import type { SessionVideo } from '../types';
import { videoIsLive } from '../utils/cameras';

const LIVE_REFRESH_MS = 20_000;

/**
 * Ko'rinib turgan o'yinlar videolari (GET /cameras/videos?sessionIds=). Video yozilayotgan
 * yoki tayyorlanayotgan bo'lsa — 20 s da yangilanadi. Xato jim o'tadi: tarix baribir ishlaydi.
 */
export const useSessionVideos = (sessionIds: number[], enabled: boolean) => {
  const [videos, setVideos] = useState<Record<number, SessionVideo>>({});
  const key = enabled ? [...new Set(sessionIds.filter((id) => id > 0))].slice(0, 100).join(',') : '';
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const request = ++requestRef.current;
    if (!key) {
      setVideos({});
      return;
    }
    try {
      const res = await camerasApi.sessionVideos(key.split(',').map(Number));
      if (request !== requestRef.current) return; // eskirgan javob (sahifa almashgan)
      const map: Record<number, SessionVideo> = {};
      for (const video of res.data ?? []) map[video.sessionId] = video;
      setVideos(map);
    } catch {
      /* video — ixtiyoriy qism */
    }
  }, [key]);

  useEffect(() => {
    void load();
  }, [load]);

  const live = Object.values(videos).some(videoIsLive);
  useEffect(() => {
    if (!live) return undefined;
    const timer = window.setInterval(() => void load(), LIVE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [live, load]);

  const forget = useCallback((sessionId: number) => {
    setVideos((prev) => {
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
  }, []);

  return { videos, reload: load, forget };
};
