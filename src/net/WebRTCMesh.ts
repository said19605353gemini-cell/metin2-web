import { EmpireId, JoinProfilePayload, MapId, NetPacket, RoomPvpMode, RoomSnapshot } from '../types';
import { getFirebaseDbUrl, sanitizeText } from './FirebaseService';

export type MeshRole = 'offline' | 'solo' | 'host' | 'guest';

interface RTCIceDesc {
  type: RTCSdpType;
  sdp: string;
}

interface SignalingGuestRecord {
  guestId: string;
  ts: number;
  offer?: RTCIceDesc;
  answer?: RTCIceDesc;
  guestCandidates?: Record<string, RTCIceCandidateInit>;
  hostCandidates?: Record<string, RTCIceCandidateInit>;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' }
  ],
  iceCandidatePoolSize: 8
};

export function extractRoomCode(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  try {
    if (trimmed.includes('://') || trimmed.includes('room=')) {
      const url = new URL(trimmed, window.location.href);
      const q = url.searchParams.get('room');
      if (q) {
        return q.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      }
    }
  } catch {
    // Fallback
  }
  return trimmed.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

export function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

export function randomPeerId(prefix: string): string {
  return prefix + '_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);
}

export interface MeshCallbacks {
  onStatus: (role: MeshRole, stateText: string, roomCode: string) => void;
  onLog: (level: 'INFO' | 'WARN' | 'ERR', src: string, msg: string) => void;
  onPeerJoin: (peerId: string, profile: JoinProfilePayload) => true | string;
  onPeerLeave: (peerId: string) => void;
  onPeerPacket: (peerId: string, pkt: NetPacket) => void;
  onWelcome: (pkt: Extract<NetPacket, { type: 'welcome' }>) => void;
  onAuthError: (reason: string) => void;
  onSnapshot: (snap: RoomSnapshot) => void;
  onChat: (author: string, empire: EmpireId, text: string, kind?: 'room' | 'system') => void;
  onReward: (pkt: Extract<NetPacket, { type: 'reward' }>) => void;
  onDamageTaken: (pkt: Extract<NetPacket, { type: 'damage_taken' }>) => void;
  onHealGrant: (pkt: Extract<NetPacket, { type: 'heal_grant' }>) => void;
  onPingUpdate: (pingMs: number | null) => void;
  onPeerPing: (peerId: string, pingMs: number) => void;
  onHostMigrate: (pkt: Extract<NetPacket, { type: 'host_migrate' }>) => void;
  onHostLost: () => void;
}

interface HostPeerSlot {
  guestId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  remoteSet: boolean;
  bufferedCandidates: RTCIceCandidateInit[];
  seenGuestCandidateKeys: Set<string>;
  joined: boolean;
  name: string;
  lastChatAt: number;
}

export class WebRTCMesh {
  private cb: MeshCallbacks;
  private role: MeshRole = 'offline';
  private roomCode = '';
  private roomName = 'CH1 Köy';
  private roomPassword = '';
  private mapId: MapId = 'jinno_village';
  private pvpMode: RoomPvpMode = 'peace';
  private myId = '';

  // Host state
  private hostPeers = new Map<string, HostPeerSlot>();
  private hostSignalTimer: number | null = null;
  private hostEventSource: EventSource | null = null;
  private hostPollBusy = false;

  // Guest state
  private guestPc: RTCPeerConnection | null = null;
  private guestDc: RTCDataChannel | null = null;
  private guestSignalTimer: number | null = null;
  private guestEventSource: EventSource | null = null;
  private guestPingTimer: number | null = null;
  private lastGuestRtt: number | null = null;
  private guestRemoteSet = false;
  private guestBufferedCandidates: RTCIceCandidateInit[] = [];
  private seenHostCandidateKeys = new Set<string>();
  private guestConnectTimeout: number | null = null;
  private migrationHandled = false;

  constructor(callbacks: MeshCallbacks) {
    this.cb = callbacks;
  }

  getRole(): MeshRole {
    return this.role;
  }

  getMyId(): string {
    return this.myId;
  }

  getRoomCode(): string {
    return this.roomCode;
  }

  getRoomName(): string {
    return this.roomName;
  }

  getRoomPassword(): string {
    return this.roomPassword;
  }

  getPlayerCount(): number {
    if (this.role === 'host') {
      let n = 1;
      for (const p of this.hostPeers.values()) {
        if (p.joined) n++;
      }
      return n;
    }
    if (this.role === 'guest') return 2;
    if (this.role === 'solo') return 1;
    return 0;
  }

  startSolo(options: { roomName: string; mapId: MapId; pvpMode: RoomPvpMode; hostId?: string }): string {
    this.disconnect();
    this.role = 'solo';
    this.roomCode = generateRoomCode();
    this.roomName = options.roomName.trim() || 'Tek Oyunculu CH';
    this.mapId = options.mapId;
    this.pvpMode = options.pvpMode;
    this.myId = options.hostId || randomPeerId('solo');
    this.cb.onStatus('solo', 'Tek Oyunculu CH', this.roomCode);
    this.cb.onLog('INFO', 'Oda', `Tek oyunculu oturum açıldı (${this.roomCode})`);
    return this.roomCode;
  }

  promoteSoloToHost(password = ''): string {
    if (this.role !== 'solo') return this.roomCode;
    const existingCode = this.roomCode || generateRoomCode();
    const existingId = this.myId || randomPeerId('host');
    const savedName = this.roomName;
    const savedMap = this.mapId;
    const savedPvp = this.pvpMode;
    this.role = 'host';
    this.roomCode = existingCode;
    this.roomName = savedName;
    this.roomPassword = password.trim();
    this.mapId = savedMap;
    this.pvpMode = savedPvp;
    this.myId = existingId;
    this.startHostSignalingListener();
    this.cb.onStatus('host', 'WebRTC Oda Açık (1 oyuncu)', this.roomCode);
    this.cb.onLog('INFO', 'WebRTC', `Oda online olarak açıldı: ${this.roomCode}`);
    return this.roomCode;
  }

  hostRoom(options: {
    roomName: string;
    password?: string;
    mapId: MapId;
    pvpMode: RoomPvpMode;
    preferredCode?: string;
    preferredHostId?: string;
  }): string {
    this.disconnect();
    this.role = 'host';
    this.roomCode = (options.preferredCode || generateRoomCode()).toUpperCase();
    this.roomName = options.roomName.trim() || 'Shinsoo-Jinno CH1';
    this.roomPassword = (options.password || '').trim();
    this.mapId = options.mapId;
    this.pvpMode = options.pvpMode;
    this.myId = options.preferredHostId || randomPeerId('host');

    this.cb.onStatus('host', 'WebRTC sinyalleşme hazır (1 oyuncu)', this.roomCode);
    this.cb.onLog('INFO', 'WebRTC', `Oda kuruldu: ${this.roomCode} (${this.roomName})`);
    this.startHostSignalingListener();
    return this.roomCode;
  }

  private signalingUrl(path: string): string {
    return `${getFirebaseDbUrl()}/mt2_signaling/${encodeURIComponent(this.roomCode)}${path}`;
  }

  private startHostSignalingListener(): void {
    const clientsUrl = this.signalingUrl('/clients.json');

    // Clear stale signaling node from any previous owner if creating fresh
    void fetch(clientsUrl, { method: 'DELETE' }).catch(() => {});

    if (typeof EventSource !== 'undefined') {
      try {
        const es = new EventSource(clientsUrl);
        this.hostEventSource = es;
        es.addEventListener('put', (ev: MessageEvent) => {
          try {
            const payload = JSON.parse(ev.data) as { path: string; data: unknown };
            this.handleHostSignalingEvent(payload.path, payload.data);
          } catch {
            // Ignore malformed SSE
          }
        });
        es.addEventListener('patch', () => {
          void this.pollHostSignaling();
        });
      } catch {
        this.hostEventSource = null;
      }
    }

    // Reliable fallback poll (1.2s) in case SSE misses or drops
    this.hostSignalTimer = window.setInterval(() => {
      void this.pollHostSignaling();
    }, 1200);
  }

  private handleHostSignalingEvent(path: string, data: unknown): void {
    if (this.role !== 'host' || !data || typeof data !== 'object') return;
    if (path === '/') {
      const map = data as Record<string, SignalingGuestRecord>;
      for (const [guestId, rec] of Object.entries(map)) {
        if (rec && typeof rec === 'object') {
          void this.processGuestSignalRecord(guestId, rec);
        }
      }
      return;
    }
    const parts = path.split('/').filter(Boolean);
    if (parts.length === 1) {
      void this.processGuestSignalRecord(parts[0], data as SignalingGuestRecord);
    } else if (parts.length >= 2) {
      void this.pollHostSignaling();
    }
  }

  private async pollHostSignaling(): Promise<void> {
    if (this.role !== 'host' || this.hostPollBusy) return;
    this.hostPollBusy = true;
    try {
      const res = await fetch(this.signalingUrl('/clients.json'), { cache: 'no-store' });
      if (!res.ok) return;
      const map = (await res.json()) as Record<string, SignalingGuestRecord> | null;
      if (!map || typeof map !== 'object') return;
      for (const [guestId, rec] of Object.entries(map)) {
        if (rec && typeof rec === 'object') {
          await this.processGuestSignalRecord(guestId, rec);
        }
      }
    } catch {
      // Ignore transient poll errors
    } finally {
      this.hostPollBusy = false;
    }
  }

  private async processGuestSignalRecord(guestId: string, rec: SignalingGuestRecord): Promise<void> {
    if (!rec.offer || !rec.offer.sdp) return;
    // Ignore stale signaling older than 60s
    if (rec.ts && Date.now() - rec.ts > 60000) {
      void fetch(this.signalingUrl(`/clients/${encodeURIComponent(guestId)}.json`), { method: 'DELETE' }).catch(() => {});
      return;
    }

    let slot = this.hostPeers.get(guestId);
    if (!slot) {
      const pc = new RTCPeerConnection(RTC_CONFIG);
      slot = {
        guestId,
        pc,
        dc: null,
        remoteSet: false,
        bufferedCandidates: [],
        seenGuestCandidateKeys: new Set<string>(),
        joined: false,
        name: 'Oyuncu',
        lastChatAt: 0
      };
      this.hostPeers.set(guestId, slot);
      this.cb.onLog('INFO', 'WebRTC', `Gelen bağlantı isteği: ${guestId}`);

      pc.onicecandidate = (ev) => {
        if (ev.candidate && this.role === 'host') {
          void fetch(this.signalingUrl(`/clients/${encodeURIComponent(guestId)}/hostCandidates.json`), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(ev.candidate.toJSON())
          }).catch(() => {});
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          this.cleanupHostPeer(guestId);
        }
      };

      pc.ondatachannel = (ev) => {
        if (!slot) return;
        const dc = ev.channel;
        slot.dc = dc;
        this.wireHostDataChannel(slot, dc);
      };

      try {
        await pc.setRemoteDescription(new RTCSessionDescription(rec.offer));
        slot.remoteSet = true;

        // Flush any buffered candidates
        for (const cand of slot.bufferedCandidates) {
          await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
        slot.bufferedCandidates = [];

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await fetch(this.signalingUrl(`/clients/${encodeURIComponent(guestId)}/answer.json`), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: answer.type, sdp: answer.sdp })
        });
      } catch (err) {
        this.cb.onLog('ERR', 'WebRTC', `Offer işlenemedi (${guestId}): ${String(err)}`);
        this.cleanupHostPeer(guestId);
        return;
      }
    }

    // Consume guest ICE candidates
    if (rec.guestCandidates && typeof rec.guestCandidates === 'object') {
      for (const [k, cand] of Object.entries(rec.guestCandidates)) {
        if (slot.seenGuestCandidateKeys.has(k) || !cand) continue;
        slot.seenGuestCandidateKeys.add(k);
        if (slot.remoteSet) {
          await slot.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        } else {
          slot.bufferedCandidates.push(cand);
        }
      }
    }
  }

  private wireHostDataChannel(slot: HostPeerSlot, dc: RTCDataChannel): void {
    dc.onopen = () => {
      this.cb.onLog('INFO', 'WebRTC', `DataChannel açıldı: ${slot.guestId}`);
      // Remove signaling entry shortly after connection opens
      window.setTimeout(() => {
        void fetch(this.signalingUrl(`/clients/${encodeURIComponent(slot.guestId)}.json`), {
          method: 'DELETE'
        }).catch(() => {});
      }, 2500);
    };

    dc.onmessage = (ev) => {
      let pkt: NetPacket;
      try {
        pkt = JSON.parse(String(ev.data)) as NetPacket;
      } catch {
        return;
      }
      if (!pkt || typeof pkt !== 'object') return;

      if (pkt.type === 'join') {
        if (slot.joined) return;
        if (this.roomPassword && (pkt.password || '').trim() !== this.roomPassword) {
          this.sendToPeer(slot.guestId, { type: 'auth_error', reason: 'Oda şifresi yanlış!' });
          window.setTimeout(() => this.cleanupHostPeer(slot.guestId), 150);
          return;
        }
        const res = this.cb.onPeerJoin(slot.guestId, pkt.profile);
        if (res !== true) {
          this.sendToPeer(slot.guestId, { type: 'auth_error', reason: res });
          window.setTimeout(() => this.cleanupHostPeer(slot.guestId), 150);
          return;
        }
        slot.joined = true;
        slot.name = sanitizeText(pkt.profile.name, 20) || 'Oyuncu';
        this.cb.onStatus('host', `WebRTC Oda Açık (${this.getPlayerCount()} oyuncu)`, this.roomCode);
        return;
      }

      if (!slot.joined) return;

      if (pkt.type === 'ping') {
        if (typeof pkt.lastRtt === 'number') {
          this.cb.onPeerPing(slot.guestId, Math.max(1, Math.min(999, Math.round(pkt.lastRtt))));
        }
        this.sendToPeer(slot.guestId, { type: 'pong', ts: pkt.ts });
        return;
      }

      if (pkt.type === 'chat') {
        const now = performance.now();
        if (now - slot.lastChatAt < 500) return;
        slot.lastChatAt = now;
        const cleanText = sanitizeText(pkt.text, 160);
        if (!cleanText) return;
        const outPkt: NetPacket = {
          type: 'chat',
          author: slot.name,
          empire: pkt.empire,
          text: cleanText,
          kind: 'room'
        };
        this.cb.onChat(slot.name, pkt.empire, cleanText, 'room');
        this.broadcastPacket(outPkt, slot.guestId);
        return;
      }

      this.cb.onPeerPacket(slot.guestId, pkt);
    };

    dc.onclose = () => {
      this.cleanupHostPeer(slot.guestId);
    };

    dc.onerror = () => {
      this.cleanupHostPeer(slot.guestId);
    };
  }

  private cleanupHostPeer(guestId: string): void {
    const slot = this.hostPeers.get(guestId);
    if (!slot) return;
    this.hostPeers.delete(guestId);
    try {
      slot.dc?.close();
    } catch {}
    try {
      slot.pc.close();
    } catch {}
    if (slot.joined) {
      this.cb.onPeerLeave(guestId);
      if (this.role === 'host') {
        this.cb.onStatus('host', `WebRTC Oda Açık (${this.getPlayerCount()} oyuncu)`, this.roomCode);
      }
    }
  }

  // -------------------- GUEST JOIN FLOW --------------------

  async joinRoom(options: {
    roomCode: string;
    profile: JoinProfilePayload;
    password?: string;
    preferredGuestId?: string;
  }): Promise<void> {
    const code = extractRoomCode(options.roomCode);
    if (!code) {
      this.cb.onAuthError('Geçersiz oda kodu!');
      return;
    }

    this.disconnect();
    this.role = 'guest';
    this.roomCode = code;
    this.roomPassword = (options.password || '').trim();
    this.myId = options.preferredGuestId || randomPeerId('p');
    this.migrationHandled = false;

    this.cb.onStatus('guest', `Firebase sinyalleşme: ${code}...`, code);
    this.cb.onLog('INFO', 'WebRTC', `Odaya bağlanılıyor: ${code} (ID: ${this.myId})`);

    const pc = new RTCPeerConnection(RTC_CONFIG);
    this.guestPc = pc;
    const dc = pc.createDataChannel('mt2-game', { ordered: true });
    this.guestDc = dc;

    const guestNodeUrl = this.signalingUrl(`/clients/${encodeURIComponent(this.myId)}.json`);
    const guestCandUrl = this.signalingUrl(`/clients/${encodeURIComponent(this.myId)}/guestCandidates.json`);

    this.guestConnectTimeout = window.setTimeout(() => {
      if (this.role === 'guest' && (!this.guestDc || this.guestDc.readyState !== 'open')) {
        this.cb.onLog('ERR', 'WebRTC', 'Bağlantı zaman aşımı: Host yanıt vermedi.');
        this.cb.onAuthError('Oda bulunamadı veya Host yanıt vermedi (20sn zaman aşımı).');
        this.disconnect();
      }
    }, 20000);

    pc.onicecandidate = (ev) => {
      if (ev.candidate && this.role === 'guest') {
        void fetch(guestCandUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(ev.candidate.toJSON())
        }).catch(() => {});
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        if (this.role === 'guest' && !this.migrationHandled) {
          this.cb.onLog('WARN', 'WebRTC', `ICE durumu: ${pc.connectionState}`);
        }
      }
    };

    dc.onopen = () => {
      if (this.guestConnectTimeout !== null) {
        clearTimeout(this.guestConnectTimeout);
        this.guestConnectTimeout = null;
      }
      this.stopGuestSignalingListeners();
      this.cb.onStatus('guest', 'Yetkilendiriliyor...', this.roomCode);
      this.cb.onLog('INFO', 'WebRTC', 'P2P DataChannel açıldı, giriş paketi gönderiliyor.');
      dc.send(
        JSON.stringify({
          type: 'join',
          profile: options.profile,
          password: this.roomPassword
        } satisfies NetPacket)
      );

      this.guestPingTimer = window.setInterval(() => {
        if (dc.readyState === 'open') {
          dc.send(
            JSON.stringify({
              type: 'ping',
              ts: performance.now(),
              lastRtt: this.lastGuestRtt ?? undefined
            } satisfies NetPacket)
          );
        }
      }, 2000);
    };

    dc.onmessage = (ev) => {
      let pkt: NetPacket;
      try {
        pkt = JSON.parse(String(ev.data)) as NetPacket;
      } catch {
        return;
      }
      if (!pkt || typeof pkt !== 'object') return;
      if (pkt.type === 'welcome') {
        this.roomName = pkt.roomName;
        this.mapId = pkt.mapId;
        this.pvpMode = pkt.pvpMode;
        this.cb.onStatus('guest', 'Bağlandı (WebRTC P2P)', this.roomCode);
        this.cb.onWelcome(pkt);
      } else if (pkt.type === 'auth_error') {
        this.migrationHandled = true;
        this.cb.onAuthError(pkt.reason);
        this.disconnect();
      } else if (pkt.type === 'snapshot') {
        this.cb.onSnapshot(pkt.data);
      } else if (pkt.type === 'reward') {
        this.cb.onReward(pkt);
      } else if (pkt.type === 'damage_taken') {
        this.cb.onDamageTaken(pkt);
      } else if (pkt.type === 'heal_grant') {
        this.cb.onHealGrant(pkt);
      } else if (pkt.type === 'chat') {
        this.cb.onChat(pkt.author, pkt.empire, pkt.text, pkt.kind);
      } else if (pkt.type === 'host_migrate') {
        this.migrationHandled = true;
        this.cb.onHostMigrate(pkt);
      } else if (pkt.type === 'pong') {
        const rtt = Math.max(1, Math.round(performance.now() - pkt.ts));
        this.lastGuestRtt = rtt;
        this.cb.onPingUpdate(rtt);
      }
    };

    dc.onclose = () => {
      if (this.role === 'guest') {
        this.cb.onLog('WARN', 'WebRTC', 'Host ile DataChannel kapandı.');
        if (!this.migrationHandled) {
          this.cb.onHostLost();
        }
      }
    };

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      await fetch(guestNodeUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          guestId: this.myId,
          ts: Date.now(),
          offer: { type: offer.type, sdp: offer.sdp }
        })
      });

      this.startGuestSignalingListeners(guestNodeUrl);
    } catch (err) {
      this.cb.onLog('ERR', 'WebRTC', `Offer hatası: ${String(err)}`);
      this.cb.onAuthError('WebRTC başlatılamadı.');
      this.disconnect();
    }
  }

  private startGuestSignalingListeners(guestNodeUrl: string): void {
    if (typeof EventSource !== 'undefined') {
      try {
        const es = new EventSource(guestNodeUrl);
        this.guestEventSource = es;
        es.addEventListener('put', () => {
          void this.pollGuestSignaling(guestNodeUrl);
        });
        es.addEventListener('patch', () => {
          void this.pollGuestSignaling(guestNodeUrl);
        });
      } catch {
        this.guestEventSource = null;
      }
    }
    this.guestSignalTimer = window.setInterval(() => {
      void this.pollGuestSignaling(guestNodeUrl);
    }, 900);
  }

  private async pollGuestSignaling(guestNodeUrl: string): Promise<void> {
    if (this.role !== 'guest' || !this.guestPc) return;
    try {
      const res = await fetch(guestNodeUrl, { cache: 'no-store' });
      if (!res.ok) return;
      const rec = (await res.json()) as SignalingGuestRecord | null;
      if (!rec) return;

      if (rec.answer && rec.answer.sdp && !this.guestRemoteSet) {
        await this.guestPc.setRemoteDescription(new RTCSessionDescription(rec.answer));
        this.guestRemoteSet = true;
        for (const cand of this.guestBufferedCandidates) {
          await this.guestPc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
        this.guestBufferedCandidates = [];
        this.cb.onLog('INFO', 'WebRTC', 'Host Answer alındı, P2P el sıkışma sürüyor...');
      }

      if (rec.hostCandidates && typeof rec.hostCandidates === 'object') {
        for (const [k, cand] of Object.entries(rec.hostCandidates)) {
          if (this.seenHostCandidateKeys.has(k) || !cand) continue;
          this.seenHostCandidateKeys.add(k);
          if (this.guestRemoteSet) {
            await this.guestPc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          } else {
            this.guestBufferedCandidates.push(cand);
          }
        }
      }
    } catch {
      // Ignore transient poll errors
    }
  }

  private stopGuestSignalingListeners(): void {
    if (this.guestSignalTimer !== null) {
      clearInterval(this.guestSignalTimer);
      this.guestSignalTimer = null;
    }
    if (this.guestEventSource) {
      try {
        this.guestEventSource.close();
      } catch {}
      this.guestEventSource = null;
    }
  }

  // -------------------- SEND / BROADCAST HELPERS --------------------

  sendToPeer(peerId: string, pkt: NetPacket): void {
    const slot = this.hostPeers.get(peerId);
    if (slot && slot.dc && slot.dc.readyState === 'open') {
      slot.dc.send(JSON.stringify(pkt));
    }
  }

  broadcastPacket(pkt: NetPacket, excludePeerId?: string): void {
    if (this.role !== 'host') return;
    const raw = JSON.stringify(pkt);
    for (const [id, slot] of this.hostPeers.entries()) {
      if (id !== excludePeerId && slot.joined && slot.dc && slot.dc.readyState === 'open') {
        slot.dc.send(raw);
      }
    }
  }

  sendToHost(pkt: NetPacket): void {
    if (this.role === 'guest' && this.guestDc && this.guestDc.readyState === 'open') {
      this.guestDc.send(JSON.stringify(pkt));
    }
  }

  sendChat(author: string, empire: EmpireId, text: string, kind: 'room' | 'system' = 'room'): void {
    const clean = sanitizeText(text, 160);
    if (!clean) return;
    const pkt: NetPacket = { type: 'chat', author, empire, text: clean, kind };
    if (this.role === 'host') {
      this.cb.onChat(author, empire, clean, kind);
      this.broadcastPacket(pkt);
    } else if (this.role === 'guest') {
      this.sendToHost(pkt);
    } else if (this.role === 'solo') {
      this.cb.onChat(author, empire, clean, kind);
    }
  }

  kickPeer(peerId: string, reason = 'Oda yöneticisi tarafından odadan çıkarıldın.'): void {
    if (this.role !== 'host') return;
    this.sendToPeer(peerId, { type: 'auth_error', reason });
    window.setTimeout(() => this.cleanupHostPeer(peerId), 150);
  }

  disconnect(): void {
    if (this.hostSignalTimer !== null) {
      clearInterval(this.hostSignalTimer);
      this.hostSignalTimer = null;
    }
    if (this.hostEventSource) {
      try {
        this.hostEventSource.close();
      } catch {}
      this.hostEventSource = null;
    }
    for (const id of [...this.hostPeers.keys()]) {
      const slot = this.hostPeers.get(id);
      if (slot) {
        try {
          slot.dc?.close();
        } catch {}
        try {
          slot.pc.close();
        } catch {}
      }
    }
    this.hostPeers.clear();

    this.stopGuestSignalingListeners();
    if (this.guestConnectTimeout !== null) {
      clearTimeout(this.guestConnectTimeout);
      this.guestConnectTimeout = null;
    }
    if (this.guestPingTimer !== null) {
      clearInterval(this.guestPingTimer);
      this.guestPingTimer = null;
    }
    if (this.guestDc) {
      try {
        this.guestDc.close();
      } catch {}
      this.guestDc = null;
    }
    if (this.guestPc) {
      try {
        this.guestPc.close();
      } catch {}
      this.guestPc = null;
    }

    this.guestRemoteSet = false;
    this.guestBufferedCandidates = [];
    this.seenHostCandidateKeys.clear();
    this.lastGuestRtt = null;
    this.role = 'offline';
    this.roomCode = '';
    this.cb.onPingUpdate(null);
    this.cb.onStatus('offline', 'Lobi', '');
  }
}
