import { useEffect, useState } from 'react';
import { publicApi } from '../api';

/**
 * Kameralar sinov rejimi yoqilganmi (GET /public/config → cameraBeta). Bir nechta joy
 * (menyu, o'yin tarixi, chek) bitta so'rovdan foydalanadi: natija 10 daqiqa keshlanadi.
 * Tarmoq yo'q bo'lsa — oxirgi ma'lum qiymat (bo'lmasa o'chiq): bu ixtiyoriy imkoniyat.
 */
const TTL_MS = 10 * 60 * 1000;
let cached: { value: boolean; at: number } | null = null;
let inflight: Promise<boolean> | null = null;
const listeners = new Set<(value: boolean) => void>();

const publish = (value: boolean) => {
  cached = { value, at: Date.now() };
  for (const listener of listeners) listener(value);
};

const fetchFlag = (): Promise<boolean> => {
  if (!inflight) {
    inflight = publicApi
      .config()
      .then((res) => res.data?.cameraBeta === true)
      .catch(() => cached?.value ?? false)
      .then((value) => {
        inflight = null;
        publish(value);
        return value;
      });
  }
  return inflight;
};

/** Superadmin sozlamani o'zgartirganda — darhol (qayta so'ramasdan) */
export const setCameraBetaCache = (value: boolean): void => publish(value);

export const useCameraBeta = (): boolean => {
  const [value, setValue] = useState<boolean>(cached?.value ?? false);
  useEffect(() => {
    listeners.add(setValue);
    if (!cached || Date.now() - cached.at > TTL_MS) void fetchFlag();
    else setValue(cached.value);
    return () => {
      listeners.delete(setValue);
    };
  }, []);
  return value;
};
