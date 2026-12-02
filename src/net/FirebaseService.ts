import { ClassId, EmpireId, GlobalChatEntry, PlayerProfile, PublicRoomInfo } from '../types';
import { calcNextExp, createStarterInventory } from '../game/constants';

export const DEFAULT_FIREBASE_DB_URL =
  'https://webrtcoyungerizekali-default-rtdb.europe-west1.firebasedatabase.app';

const FIREBASE_OVERRIDE_KEY = 'mt2_firebase_url_v1';
const LOCAL_ROOMS_KEY = 'mt2_local_rooms_v1';
const LOCAL_PROFILE_KEY = 'mt2_profile_v1';
const ROOM_TTL_MS = 22000;

export function getFirebaseDbUrl(): string {
  try {
    const custom = window.localStorage.getItem(FIREBASE_OVERRIDE_KEY);
    if (custom && custom.trim().startsWith('https://')) {
      return custom.trim().replace(/\/$/, '');
    }
  } catch {
    // Ignore storage error
  }
  return DEFAULT_FIREBASE_DB_URL;
}

export function setFirebaseDbUrl(url: string): void {
  try {
    const clean = url.trim().replace(/\/$/, '');
    if (!clean) {
      window.localStorage.removeItem(FIREBASE_OVERRIDE_KEY);
    } else {
      window.localStorage.setItem(FIREBASE_OVERRIDE_KEY, clean);
    }
  } catch {
    // Ignore
  }
}

export function sanitizeText(raw: string, maxLen = 140): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLen);
}

export function normalizeUsernameKey(username: string): string {
  return username
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .slice(0, 24);
}

export async function hashPassword(password: string): Promise<string> {
  const clean = password.trim();
  if (!clean) return '';
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const data = new TextEncoder().encode('mt2web:' + clean);
    const buf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return btoa(unescape(encodeURIComponent(clean)));
}

export function createNewProfile(
  username: string,
  classId: ClassId,
  empire: EmpireId,
  passHash = ''
): PlayerProfile {
  const now = Date.now();
  return {
    username: sanitizeText(username, 20) || 'Savasci',
    key: normalizeUsernameKey(username) || 'savasci',
    passHash,
    classId,
    empire,
    level: 1,
    exp: 0,
    nextExp: calcNextExp(1),
    yang: 500,
    stats: {
      vit: 5,
      int: 5,
      str: 5,
      dex: 5,
      statPoints: 0
    },
    redPotions: 12,
    bluePotions: 8,
    inventory: createStarterInventory(),
    kills: 0,
    metinsBroken: 0,
    playSeconds: 0,
    createdAt: now,
    updatedAt: now
  };
}

export class FirebaseService {
  private channel: BroadcastChannel | null = null;
  private ownerHashCache: string | null = null;
  private isGuestSession = false;

  constructor(onLocalRoomChange?: () => void) {
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.channel = new BroadcastChannel('mt2_rooms_bc_v1');
        if (onLocalRoomChange) {
          this.channel.onmessage = () => onLocalRoomChange();
        }
      } catch {
        this.channel = null;
      }
    }
  }

  setGuestMode(guest: boolean): void {
    this.isGuestSession = guest;
  }

  isGuest(): boolean {
    return this.isGuestSession;
  }

  async getOwnerHash(): Promise<string> {
    if (this.ownerHashCache) return this.ownerHashCache;
    let id = '';
    try {
      id = window.localStorage.getItem('mt2_client_cid') || '';
      if (!id) {
        id = 'm2_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
        window.localStorage.setItem('mt2_client_cid', id);
      }
    } catch {
      id = 'm2_' + Math.random().toString(36).slice(2, 10);
    }
    this.ownerHashCache = id;
    return id;
  }

  private dbUrl(path: string): string {
    return `${getFirebaseDbUrl()}/${path.replace(/^\//, '')}`;
  }

  // -------------------- ROOMS DIRECTORY --------------------

  async listRooms(): Promise<{ rooms: PublicRoomInfo[]; mode: 'firebase' | 'local'; latencyMs: number }> {
    const localRooms = this.readLocalRooms();
    const t0 = performance.now();
    try {
      const res = await fetch(this.dbUrl('mt2_rooms.json'), { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as Record<string, PublicRoomInfo> | null;
        const now = Date.now();
        const rooms: PublicRoomInfo[] = [];
        if (data && typeof data === 'object') {
          for (const r of Object.values(data)) {
            if (!r || !r.code) continue;
            if (now - (r.updatedAt || 0) <= ROOM_TTL_MS) {
              rooms.push({ ...r, source: 'firebase' });
            } else {
              void this.removeCloudRoom(r.code);
            }
          }
        }
        rooms.sort((a, b) => b.players - a.players || a.code.localeCompare(b.code));
        return {
          rooms,
          mode: 'firebase',
          latencyMs: Math.max(1, Math.round(performance.now() - t0))
        };
      }
    } catch {
      // Fallback to local rooms
    }
    return { rooms: localRooms, mode: 'local', latencyMs: 0 };
  }

  async getRoom(code: string): Promise<PublicRoomInfo | null> {
    const clean = code.trim().toUpperCase();
    if (!clean) return null;
    try {
      const res = await fetch(this.dbUrl(`mt2_rooms/${encodeURIComponent(clean)}.json`), { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as PublicRoomInfo | null;
        if (data && data.code && Date.now() - (data.updatedAt || 0) <= ROOM_TTL_MS * 2) {
          return { ...data, source: 'firebase' };
        }
      }
    } catch {
      // Fallback local
    }
    return this.readLocalRooms().find((r) => r.code === clean) || null;
  }

  async publishRoom(room: Omit<PublicRoomInfo, 'updatedAt' | 'ownerHash' | 'source'>): Promise<void> {
    const now = Date.now();
    const ownerHash = await this.getOwnerHash();
    const payload: PublicRoomInfo = {
      ...room,
      ownerHash,
      updatedAt: now
    };
    this.writeLocalRoom({ ...payload, source: 'local' });
    try {
      await fetch(this.dbUrl(`mt2_rooms/${encodeURIComponent(room.code)}.json`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch {
      // Ignore offline errors
    }
  }

  async removeRoom(code: string): Promise<void> {
    this.removeLocalRoom(code);
    await this.removeCloudRoom(code);
  }

  private async removeCloudRoom(code: string): Promise<void> {
    try {
      await fetch(this.dbUrl(`mt2_rooms/${encodeURIComponent(code)}.json`), {
        method: 'DELETE',
        keepalive: true
      });
      await fetch(this.dbUrl(`mt2_signaling/${encodeURIComponent(code)}.json`), {
        method: 'DELETE',
        keepalive: true
      });
    } catch {
      // Ignore
    }
  }

  private readLocalRooms(): PublicRoomInfo[] {
    try {
      const raw = window.localStorage.getItem(LOCAL_ROOMS_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw) as PublicRoomInfo[];
      if (!Array.isArray(arr)) return [];
      const now = Date.now();
      return arr.filter((r) => r && r.code && now - (r.updatedAt || 0) <= ROOM_TTL_MS);
    } catch {
      return [];
    }
  }

  private writeLocalRoom(room: PublicRoomInfo): void {
    try {
      const arr = this.readLocalRooms().filter((r) => r.code !== room.code);
      arr.unshift(room);
      window.localStorage.setItem(LOCAL_ROOMS_KEY, JSON.stringify(arr));
      this.channel?.postMessage({ type: 'refresh' });
    } catch {
      // Ignore
    }
  }

  private removeLocalRoom(code: string): void {
    try {
      const arr = this.readLocalRooms().filter((r) => r.code !== code);
      window.localStorage.setItem(LOCAL_ROOMS_KEY, JSON.stringify(arr));
      this.channel?.postMessage({ type: 'refresh' });
    } catch {
      // Ignore
    }
  }

  // -------------------- PROFILES & LEADERBOARD --------------------

  async checkMemberLocked(username: string): Promise<boolean> {
    const key = normalizeUsernameKey(username);
    if (!key) return false;
    try {
      const res = await fetch(this.dbUrl(`mt2_profiles/${encodeURIComponent(key)}.json`), { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as PlayerProfile | null;
        return Boolean(data && data.passHash);
      }
    } catch {
      // Ignore
    }
    return false;
  }

  async loginOrRegister(
    username: string,
    password: string,
    classId: ClassId,
    empire: EmpireId
  ): Promise<{ ok: boolean; profile?: PlayerProfile; error?: string; isNew?: boolean }> {
    const cleanName = sanitizeText(username, 20);
    const key = normalizeUsernameKey(cleanName);
    if (!cleanName || !key) {
      return { ok: false, error: 'Lütfen geçerli bir karakter adı girin.' };
    }
    const passHash = await hashPassword(password);

    try {
      const res = await fetch(this.dbUrl(`mt2_profiles/${encodeURIComponent(key)}.json`), { cache: 'no-store' });
      if (res.ok) {
        const existing = (await res.json()) as PlayerProfile | null;
        if (existing && existing.username) {
          if (existing.passHash && existing.passHash !== passHash) {
            return { ok: false, error: 'Bu karakter adı şifre ile korunuyor. Şifre yanlış!' };
          }
          if (!existing.passHash && passHash) {
            existing.passHash = passHash;
          }
          // Hydrate missing fields safely
          const merged: PlayerProfile = {
            ...createNewProfile(existing.username, existing.classId || classId, existing.empire || empire, existing.passHash || ''),
            ...existing,
            inventory: Array.isArray(existing.inventory) && existing.inventory.length > 0 ? existing.inventory : createStarterInventory()
          };
          merged.updatedAt = Date.now();
          this.saveLocalProfile(merged);
          await this.saveProfile(merged);
          return { ok: true, profile: merged, isNew: false };
        }
      }
    } catch {
      // Offline fallback to localStorage
      const local = this.readLocalProfile();
      if (local && local.key === key) {
        if (local.passHash && local.passHash !== passHash) {
          return { ok: false, error: 'Yerel kayıt şifresi yanlış!' };
        }
        return { ok: true, profile: local, isNew: false };
      }
    }

    const fresh = createNewProfile(cleanName, classId, empire, passHash);
    this.saveLocalProfile(fresh);
    await this.saveProfile(fresh);
    return { ok: true, profile: fresh, isNew: true };
  }

  readLocalProfile(): PlayerProfile | null {
    try {
      const raw = window.localStorage.getItem(LOCAL_PROFILE_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as PlayerProfile;
    } catch {
      return null;
    }
  }

  saveLocalProfile(profile: PlayerProfile): void {
    try {
      window.localStorage.setItem(LOCAL_PROFILE_KEY, JSON.stringify(profile));
    } catch {
      // Ignore
    }
  }

  async saveProfile(profile: PlayerProfile): Promise<void> {
    profile.updatedAt = Date.now();
    this.saveLocalProfile(profile);
    if (this.isGuestSession) return;
    try {
      await fetch(this.dbUrl(`mt2_profiles/${encodeURIComponent(profile.key)}.json`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(profile)
      });
    } catch {
      // Ignore network error
    }
  }

  async fetchLeaderboard(): Promise<PlayerProfile[]> {
    try {
      const res = await fetch(this.dbUrl('mt2_profiles.json'), { cache: 'no-store' });
      if (!res.ok) return [];
      const data = (await res.json()) as Record<string, PlayerProfile> | null;
      if (!data || typeof data !== 'object') return [];
      return Object.values(data)
        .filter((p) => p && p.username)
        .sort((a, b) => (b.level - a.level) || (b.metinsBroken - a.metinsBroken) || (b.exp - a.exp))
        .slice(0, 20);
    } catch {
      return [];
    }
  }

  // -------------------- GLOBAL CHAT --------------------

  async fetchGlobalChat(): Promise<GlobalChatEntry[]> {
    try {
      const res = await fetch(this.dbUrl('mt2_chat.json?orderBy=%22$key%22&limitToLast=35'), {
        cache: 'no-store'
      });
      if (!res.ok) return [];
      const data = (await res.json()) as Record<string, GlobalChatEntry> | null;
      if (!data || typeof data !== 'object') return [];
      return Object.entries(data)
        .map(([id, v]) => ({ ...v, id }))
        .filter((m) => m && m.text)
        .sort((a, b) => a.ts - b.ts);
    } catch {
      return [];
    }
  }

  async sendGlobalChat(entry: Omit<GlobalChatEntry, 'id' | 'ts'>): Promise<void> {
    const clean = sanitizeText(entry.text, 160);
    if (!clean) return;
    const payload = {
      author: sanitizeText(entry.author, 20) || 'Oyuncu',
      empire: entry.empire,
      classId: entry.classId,
      level: entry.level,
      text: clean,
      ts: Date.now()
    };
    try {
      await fetch(this.dbUrl('mt2_chat.json'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch {
      // Ignore
    }
  }
}
