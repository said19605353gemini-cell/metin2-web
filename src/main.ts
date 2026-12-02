import './styles.css';
import {
  AnimState,
  ClassId,
  EmpireId,
  JoinProfilePayload,
  MapId,
  NetPacket,
  PlayerProfile,
  PublicRoomInfo,
  RoomPvpMode,
  RoomSnapshot
} from './types';
import {
  calcItemEffectiveBonuses,
  calcNextExp,
  CLASSES,
  computeDerivedStats,
  createStarterInventory,
  EMPIRES,
  GEAR_CATALOG,
  MAPS,
  PVP_MODES
} from './game/constants';
import { AssetLoader } from './game/AssetLoader';
import { AudioEngine } from './game/AudioEngine';
import { SceneRenderer } from './game/SceneRenderer';
import { WorldSimulation } from './game/WorldSimulation';
import {
  DEFAULT_FIREBASE_DB_URL,
  FirebaseService,
  getFirebaseDbUrl,
  sanitizeText,
  setFirebaseDbUrl
} from './net/FirebaseService';
import { extractRoomCode, MeshRole, WebRTCMesh } from './net/WebRTCMesh';

type ScreenName = 'auth' | 'lobby' | 'game';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing DOM element #${id}`);
  return node as T;
}

class Metin2WebApp {
  private firebase: FirebaseService;
  private mesh: WebRTCMesh;
  private assets = new AssetLoader();
  private audio = new AudioEngine();
  private renderer: SceneRenderer;
  private sim: WorldSimulation;

  private activeScreen: ScreenName = 'auth';
  private selectedEmpire: EmpireId = 'shinsoo';
  private selectedClass: ClassId = 'warrior';
  private profile: PlayerProfile | null = null;
  private pendingInviteCode = '';
  private currentRoomPassword = '';
  private currentRoomName = 'CH1 Köy';
  private currentMapId: MapId = 'jinno_village';
  private currentPvpMode: RoomPvpMode = 'peace';
  private maxRoomPlayers = 8;

  // Local player runtime state
  private localX = 0;
  private localZ = 14;
  private localYaw = 0;
  private localHp = 900;
  private localMaxHp = 900;
  private localSp = 280;
  private localMaxSp = 280;
  private localAnim: AnimState = 'idle';
  private localAnimSeq = 0;
  private localAttackAnimUntil = 0;
  private comboStep: 1 | 2 | 3 | 4 = 1;
  private lastComboAt = 0;
  private localAuraUntil = 0;
  private localAuraColor: string | null = null;
  private localCooldowns: Record<number, number> = {};
  private selectedTargetId: string | null = null;
  private clickMoveTarget: { x: number; z: number } | null = null;

  // Snapshot / Networking timers
  private latestSnapshot: RoomSnapshot = {
    tick: 0,
    mapId: 'jinno_village',
    pvpMode: 'peace',
    players: [],
    mobs: [],
    drops: [],
    effects: []
  };
  private lastSnapshotTime = 0;
  private lastSyncSendAt = 0;
  private lobbyPollTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private heartbeatWorker: Worker | null = null;
  private playTimeAccum = 0;
  private lastProfileSaveAt = 0;
  private pingMs: number | null = null;

  // Input tracking
  private keys = new Set<string>();
  private rightDragging = false;
  private lastDragX = 0;
  private lastDragY = 0;
  private touchMoveX = 0;
  private touchMoveY = 0;
  private debugLines: string[] = [];

  // DOM
  private viewAuth = el<HTMLElement>('view-auth');
  private viewLobby = el<HTMLElement>('view-lobby');
  private viewGame = el<HTMLElement>('view-game');

  constructor() {
    this.pendingInviteCode = extractRoomCode(new URLSearchParams(window.location.search).get('room') || '');

    this.firebase = new FirebaseService(() => {
      if (this.activeScreen === 'lobby') void this.refreshLobbyRooms();
    });

    this.sim = new WorldSimulation({
      onReward: (targetId, reward) => {
        if (targetId === this.mesh.getMyId()) {
          this.applyReward(reward);
        } else {
          this.mesh.sendToPeer(targetId, { type: 'reward', targetPlayerId: targetId, ...reward });
        }
      },
      onDamageTaken: (targetId, damage, attackerName, isCrit, knockX, knockZ) => {
        if (targetId === this.mesh.getMyId()) {
          this.applyIncomingDamage(damage, attackerName, isCrit, knockX, knockZ);
        } else {
          this.mesh.sendToPeer(targetId, {
            type: 'damage_taken',
            targetPlayerId: targetId,
            damage,
            attackerName,
            isCrit,
            knockX,
            knockZ
          });
        }
      },
      onHealGrant: (targetId, hp, sp, fromName) => {
        if (targetId === this.mesh.getMyId()) {
          this.applyHeal(hp, sp, fromName);
        } else {
          this.mesh.sendToPeer(targetId, { type: 'heal_grant', targetPlayerId: targetId, hp, sp, fromName });
        }
      },
      onSystemChat: (text) => {
        this.mesh.sendChat('Sistem', 'jinno', text, 'system');
      }
    });

    this.mesh = new WebRTCMesh({
      onStatus: (role, stateText, code) => this.handleMeshStatus(role, stateText, code),
      onLog: (level, src, msg) => this.pushLog(level, src, msg),
      onPeerJoin: (peerId, prof) => this.handleHostPeerJoin(peerId, prof),
      onPeerLeave: (peerId) => this.handleHostPeerLeave(peerId),
      onPeerPacket: (peerId, pkt) => this.handleHostPeerPacket(peerId, pkt),
      onWelcome: (pkt) => this.handleGuestWelcome(pkt),
      onAuthError: (reason) => this.handleAuthOrJoinError(reason),
      onSnapshot: (snap) => {
        this.latestSnapshot = snap;
        if (snap.mapId !== this.currentMapId) {
          this.currentMapId = snap.mapId;
          this.renderer.buildMap(snap.mapId);
        }
        this.currentPvpMode = snap.pvpMode;
        this.syncRemoteVisuals(snap);
      },
      onChat: (author, empire, text, kind) => this.appendGameChat(author, empire, text, kind),
      onReward: (pkt) => this.applyReward(pkt),
      onDamageTaken: (pkt) =>
        this.applyIncomingDamage(pkt.damage, pkt.attackerName, Boolean(pkt.isCrit), pkt.knockX || 0, pkt.knockZ || 0),
      onHealGrant: (pkt) => this.applyHeal(pkt.hp, pkt.sp, pkt.fromName),
      onPingUpdate: (ms) => {
        this.pingMs = ms;
        this.updateTopbarStatus();
      },
      onPeerPing: (peerId, ms) => this.sim.setPlayerPing(peerId, ms),
      onHostMigrate: (pkt) => this.handleGuestHostMigrate(pkt),
      onHostLost: () => this.handleHostConnectionLost()
    });

    this.renderer = new SceneRenderer(
      el<HTMLCanvasElement>('game-canvas'),
      el<HTMLElement>('labels-layer'),
      el<HTMLCanvasElement>('minimap-canvas'),
      this.assets
    );

    this.wireUI();
    this.assets.preloadAll();
    this.hydrateLastUsername();
    void this.refreshAuthSidePanels();
    this.startFrameLoop();

    window.addEventListener('beforeunload', () => {
      if (this.mesh.getRole() === 'host' && this.mesh.getRoomCode()) {
        void this.firebase.removeRoom(this.mesh.getRoomCode());
      }
      if (this.profile) {
        this.firebase.saveLocalProfile(this.profile);
      }
    });
  }

  private pushLog(level: 'INFO' | 'WARN' | 'ERR', src: string, msg: string): void {
    const ts = new Date().toLocaleTimeString();
    const line = `[${ts}] [${level}] [${src}] ${msg}`;
    this.debugLines.push(line);
    if (this.debugLines.length > 150) this.debugLines.shift();
    const box = document.getElementById('debug-log-box');
    if (box) {
      box.innerHTML = this.debugLines.map((l) => `<div>${l.replace(/</g, '&lt;')}</div>`).join('');
      box.scrollTop = box.scrollHeight;
    }
  }

  private hydrateLastUsername(): void {
    const saved = this.firebase.readLocalProfile();
    if (saved) {
      el<HTMLInputElement>('input-username').value = saved.username;
      this.selectEmpire(saved.empire || 'shinsoo');
      this.selectClass(saved.classId || 'warrior');
    }
  }

  private selectEmpire(empire: EmpireId): void {
    this.selectedEmpire = empire;
    document.querySelectorAll('#empire-picker .choice-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-empire') === empire);
    });
  }

  private selectClass(classId: ClassId): void {
    this.selectedClass = classId;
    document.querySelectorAll('#class-picker .choice-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-class') === classId);
    });
  }

  private setScreen(screen: ScreenName): void {
    this.activeScreen = screen;
    this.viewAuth.classList.toggle('hidden', screen !== 'auth');
    this.viewLobby.classList.toggle('hidden', screen !== 'lobby');
    this.viewGame.classList.toggle('hidden', screen !== 'game');

    const inGame = screen === 'game';
    el('btn-hud-stats').classList.toggle('hidden', !inGame);
    el('btn-hud-inv').classList.toggle('hidden', !inGame);
    el('btn-hud-room').classList.toggle('hidden', !inGame);
    el('btn-leave-room').classList.toggle('hidden', !inGame);
    el('badge-ch').classList.toggle('hidden', !inGame);
    el('badge-ping').classList.toggle('hidden', !inGame);
    el('room-invite-pill').classList.toggle('hidden', !inGame);

    if (screen === 'lobby') {
      this.updateLobbyHeroSummary();
      void this.refreshLobbyRooms();
      void this.refreshGlobalChat();
      if (this.lobbyPollTimer === null) {
        this.lobbyPollTimer = window.setInterval(() => {
          if (this.activeScreen === 'lobby') {
            void this.refreshLobbyRooms();
            void this.refreshGlobalChat();
          }
        }, 4500);
      }
    } else if (this.lobbyPollTimer !== null) {
      clearInterval(this.lobbyPollTimer);
      this.lobbyPollTimer = null;
    }

    if (inGame) {
      this.renderer.resize();
      this.updateGameHud();
    }
  }

  private wireUI(): void {
    // Empire & Class buttons
    document.querySelectorAll('#empire-picker .choice-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.getAttribute('data-empire') as EmpireId | null;
        if (val) this.selectEmpire(val);
      });
    });

    document.querySelectorAll('#class-picker .choice-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.getAttribute('data-class') as ClassId | null;
        if (val) this.selectClass(val);
      });
    });

    el<HTMLInputElement>('input-username').addEventListener('blur', async () => {
      const name = el<HTMLInputElement>('input-username').value.trim();
      const hint = el('auth-lock-hint');
      if (!name) {
        hint.textContent = '(İsteğe bağlı — karakterini korur)';
        return;
      }
      const locked = await this.firebase.checkMemberLocked(name);
      hint.textContent = locked ? '🔒 Bu ad şifre korumalı' : '(Yeni hesap veya şifresiz)';
    });

    el('btn-login-enter').addEventListener('click', () => void this.handleAuthSubmit(false));
    el('btn-guest-enter').addEventListener('click', () => void this.handleAuthSubmit(true));
    el('btn-refresh-leaders').addEventListener('click', () => void this.refreshAuthSidePanels());

    // Lobby buttons
    el('btn-refresh-rooms').addEventListener('click', () => void this.refreshLobbyRooms());
    el('btn-solo-start').addEventListener('click', () => this.startSoloSession());
    el('btn-open-create-room').addEventListener('click', () => el('modal-create-room').classList.remove('hidden'));
    el('btn-confirm-create-room').addEventListener('click', () => void this.handleCreateRoomSubmit());
    el('btn-join-code').addEventListener('click', () => {
      const code = el<HTMLInputElement>('input-join-code').value;
      void this.tryJoinRoomByCode(code);
    });
    el('btn-logout').addEventListener('click', () => {
      this.profile = null;
      el('user-pill').classList.add('hidden');
      this.setScreen('auth');
    });

    el<HTMLFormElement>('form-lobby-chat').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const inp = el<HTMLInputElement>('input-lobby-chat');
      const text = inp.value.trim();
      if (!text || !this.profile) return;
      inp.value = '';
      await this.firebase.sendGlobalChat({
        author: this.profile.username,
        empire: this.profile.empire,
        classId: this.profile.classId,
        level: this.profile.level,
        text
      });
      await this.refreshGlobalChat();
    });

    // Topbar actions
    el('btn-mute').addEventListener('click', () => {
      const next = !this.audio.isMuted();
      this.audio.setMuted(next);
      el('btn-mute').textContent = next ? '🔇 Ses: Kapalı' : '🔊 Ses: Açık';
    });

    el('btn-copy-invite').addEventListener('click', async () => {
      const code = this.mesh.getRoomCode();
      if (!code) return;
      const url = `${window.location.origin}${window.location.pathname}?room=${code}`;
      try {
        await navigator.clipboard.writeText(url);
        el('btn-copy-invite').textContent = '✅ Kopyalandı!';
        setTimeout(() => {
          el('btn-copy-invite').textContent = '🔗 Davet Kopyala';
        }, 1800);
      } catch {
        window.prompt('Oda davet bağlantısı:', url);
      }
    });

    el('btn-leave-room').addEventListener('click', () => this.leaveCurrentRoom());
    el('btn-hud-stats').addEventListener('click', () => this.toggleModal('modal-stats'));
    el('btn-hud-inv').addEventListener('click', () => this.toggleModal('modal-inventory'));
    el('btn-hud-room').addEventListener('click', () => this.toggleModal('modal-room'));
    el('btn-debug').addEventListener('click', () => {
      el<HTMLInputElement>('debug-firebase-url').value = getFirebaseDbUrl();
      this.toggleModal('modal-debug');
    });

    el('btn-save-firebase-url').addEventListener('click', () => {
      setFirebaseDbUrl(el<HTMLInputElement>('debug-firebase-url').value);
      this.pushLog('INFO', 'Firebase', `URL güncellendi: ${getFirebaseDbUrl()}`);
    });
    el('btn-reset-firebase-url').addEventListener('click', () => {
      setFirebaseDbUrl('');
      el<HTMLInputElement>('debug-firebase-url').value = DEFAULT_FIREBASE_DB_URL;
      this.pushLog('INFO', 'Firebase', 'Varsayılan Firebase URL geri yüklendi.');
    });

    // Modal close buttons
    document.querySelectorAll('.close-modal').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.getAttribute('data-close');
        if (id) el(id).classList.add('hidden');
      });
    });

    // Stat allocation
    document.querySelectorAll('[data-stat]').forEach((b) => {
      b.addEventListener('click', () => {
        const stat = b.getAttribute('data-stat') as 'vit' | 'int' | 'str' | 'dex' | null;
        if (stat) this.allocateStatPoint(stat);
      });
    });

    // Potion shop
    el('btn-buy-red').addEventListener('click', () => this.buyPotions('red'));
    el('btn-buy-blue').addEventListener('click', () => this.buyPotions('blue'));

    // Solo -> Online WebRTC promote
    el('btn-solo-go-online').addEventListener('click', () => {
      if (this.mesh.getRole() !== 'solo' || !this.profile) return;
      const code = this.mesh.promoteSoloToHost('');
      this.startRoomHeartbeat();
      this.updateTopbarStatus();
      el('btn-solo-go-online').classList.add('hidden');
      this.appendGameChat('Sistem', 'jinno', `🌐 Oda online WebRTC'ye açıldı! Kod: ${code}`, 'system');
    });

    // Room Admin actions
    el<HTMLSelectElement>('room-pvp-select').addEventListener('change', () => {
      const mode = el<HTMLSelectElement>('room-pvp-select').value as RoomPvpMode;
      if (this.mesh.getRole() === 'host' || this.mesh.getRole() === 'solo') {
        this.currentPvpMode = mode;
        this.sim.setPvpMode(mode);
        void this.publishCurrentRoom();
        this.mesh.sendChat('Sistem', 'jinno', `⚔️ PvP modu değiştirildi: ${PVP_MODES[mode].label}`, 'system');
      }
    });
    el('btn-spawn-metin').addEventListener('click', () => {
      if (this.mesh.getRole() === 'host' || this.mesh.getRole() === 'solo') {
        this.sim.spawnExtraMetin();
      }
    });
    el('btn-heal-all').addEventListener('click', () => {
      if (this.mesh.getRole() === 'host' || this.mesh.getRole() === 'solo') {
        this.sim.healAllPlayers();
      }
    });

    // Skill & Potion HUD clicks
    [1, 2, 3, 4].forEach((slot) => {
      el(`skill-btn-${slot}`).addEventListener('click', () => this.triggerSkill(slot as 1 | 2 | 3 | 4));
    });
    el('btn-pot-red').addEventListener('click', () => this.usePotion('red'));
    el('btn-pot-blue').addEventListener('click', () => this.usePotion('blue'));
    el('btn-quick-attack').addEventListener('click', () => this.triggerBasicAttack());
    el('btn-quick-loot').addEventListener('click', () => this.triggerPickup());
    el('btn-quick-target').addEventListener('click', () => this.cycleNearestTarget());
    el('btn-respawn').addEventListener('click', () => this.respawnLocalPlayer());

    // In-game chat
    el<HTMLFormElement>('form-game-chat').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const inp = el<HTMLInputElement>('input-game-chat');
      const text = inp.value.trim();
      inp.value = '';
      inp.blur();
      if (!text || !this.profile) return;
      this.mesh.sendChat(this.profile.username, this.profile.empire, text, 'room');
    });

    // Keyboard controls
    window.addEventListener('keydown', (ev) => {
      if (this.activeScreen !== 'game') return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'SELECT') {
        if (ev.key === 'Escape') (document.activeElement as HTMLElement).blur();
        return;
      }
      const k = ev.key.toLowerCase();
      this.keys.add(k);

      if (k === ' ') {
        ev.preventDefault();
        this.triggerBasicAttack();
      } else if (k === '1' || k === '2' || k === '3' || k === '4') {
        this.triggerSkill(Number(k) as 1 | 2 | 3 | 4);
      } else if (k === '5') {
        this.usePotion('red');
      } else if (k === '6') {
        this.usePotion('blue');
      } else if (k === 'z' || k === '"') {
        this.triggerPickup();
      } else if (k === 'tab') {
        ev.preventDefault();
        this.cycleNearestTarget();
      } else if (k === 'c') {
        this.toggleModal('modal-stats');
      } else if (k === 'i') {
        this.toggleModal('modal-inventory');
      } else if (k === 'escape') {
        this.toggleModal('modal-room');
      } else if (k === 'enter') {
        ev.preventDefault();
        el<HTMLInputElement>('input-game-chat').focus();
      }
    });

    window.addEventListener('keyup', (ev) => {
      this.keys.delete(ev.key.toLowerCase());
    });

    // 3D Canvas Mouse / Touch interaction
    const canvas = el<HTMLCanvasElement>('game-canvas');
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('mousedown', (ev) => {
      if (this.activeScreen !== 'game') return;
      if (ev.button === 2) {
        this.rightDragging = true;
        this.lastDragX = ev.clientX;
        this.lastDragY = ev.clientY;
        return;
      }
      if (ev.button === 0) {
        const hit = this.renderer.pickWorld(ev.clientX, ev.clientY);
        if (!hit) return;
        if (hit.kind === 'mob' || hit.kind === 'player') {
          if (hit.id && hit.id !== this.mesh.getMyId()) {
            this.selectedTargetId = hit.id;
            this.updateTargetHud();
          }
        } else if (hit.kind === 'drop') {
          this.triggerPickup(hit.id);
        } else {
          this.clickMoveTarget = { x: hit.x, z: hit.z };
          this.renderer.showMoveMarker(hit.x, hit.z);
        }
      }
    });

    window.addEventListener('mousemove', (ev) => {
      if (!this.rightDragging) return;
      const dx = ev.clientX - this.lastDragX;
      const dy = ev.clientY - this.lastDragY;
      this.lastDragX = ev.clientX;
      this.lastDragY = ev.clientY;
      this.renderer.adjustCamera(-dx * 0.008, dy * 0.006, 0);
    });

    window.addEventListener('mouseup', () => {
      this.rightDragging = false;
    });

    canvas.addEventListener(
      'wheel',
      (ev) => {
        if (this.activeScreen !== 'game') return;
        ev.preventDefault();
        this.renderer.adjustCamera(0, 0, ev.deltaY * 0.015);
      },
      { passive: false }
    );

    window.addEventListener('resize', () => {
      if (this.activeScreen === 'game') this.renderer.resize();
    });

    this.setupMobileTouch();
  }

  private setupMobileTouch(): void {
    const hasTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    if (!hasTouch) return;
    el('mobile-touch-ui').classList.remove('hidden');

    const pad = el('touch-joystick');
    const knob = el('touch-knob');
    let activeId: number | null = null;

    const updateStick = (cx: number, cy: number) => {
      const rect = pad.getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      const midY = rect.top + rect.height / 2;
      const maxR = rect.width * 0.42;
      let dx = cx - midX;
      let dy = cy - midY;
      const d = Math.hypot(dx, dy);
      if (d > maxR) {
        dx = (dx / d) * maxR;
        dy = (dy / d) * maxR;
      }
      knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
      this.touchMoveX = dx / maxR;
      this.touchMoveY = -dy / maxR;
      if (d > 6) this.clickMoveTarget = null;
    };

    pad.addEventListener('touchstart', (e) => {
      e.preventDefault();
      const t = e.changedTouches[0];
      activeId = t.identifier;
      updateStick(t.clientX, t.clientY);
    });
    pad.addEventListener('touchmove', (e) => {
      e.preventDefault();
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === activeId) updateStick(t.clientX, t.clientY);
      }
    });
    const resetStick = () => {
      activeId = null;
      this.touchMoveX = 0;
      this.touchMoveY = 0;
      knob.style.transform = 'translate(-50%, -50%)';
    };
    pad.addEventListener('touchend', resetStick);
    pad.addEventListener('touchcancel', resetStick);
  }

  private toggleModal(id: string): void {
    const m = el(id);
    const willOpen = m.classList.contains('hidden');
    m.classList.toggle('hidden');
    if (willOpen) {
      if (id === 'modal-stats') this.renderStatsModal();
      if (id === 'modal-inventory') this.renderInventoryModal();
      if (id === 'modal-room') this.renderRoomModal();
    }
  }

  // -------------------- AUTH & LOBBY --------------------

  private async refreshAuthSidePanels(): Promise<void> {
    const [leaders, chats] = await Promise.all([this.firebase.fetchLeaderboard(), this.firebase.fetchGlobalChat()]);
    const tbody = el('auth-leaderboard-body');
    if (leaders.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="muted">Henüz kayıtlı savaşçı yok. İlk sen ol!</td></tr>';
    } else {
      tbody.innerHTML = leaders
        .slice(0, 10)
        .map((p, idx) => {
          const emp = EMPIRES[p.empire] || EMPIRES.jinno;
          const cls = CLASSES[p.classId] || CLASSES.warrior;
          return `<tr><td>${idx + 1}</td><td><strong>${p.username}</strong> <span class="muted">(${cls.name})</span></td><td style="color:${emp.color}">${emp.tag}</td><td>${p.level}</td><td>${p.metinsBroken || 0}</td></tr>`;
        })
        .join('');
    }
    this.renderChatList('auth-global-chat', chats);
  }

  private async handleAuthSubmit(guestMode: boolean): Promise<void> {
    const errBox = el('auth-error');
    errBox.classList.add('hidden');
    this.firebase.setGuestMode(guestMode);

    let name = el<HTMLInputElement>('input-username').value.trim();
    const pass = el<HTMLInputElement>('input-password').value;

    if (guestMode) {
      if (!name) name = `Gezgin_${Math.floor(100 + Math.random() * 899)}`;
      this.profile = {
        username: sanitizeText(name, 20),
        key: 'guest_' + Math.random().toString(36).slice(2, 8),
        classId: this.selectedClass,
        empire: this.selectedEmpire,
        level: 1,
        exp: 0,
        nextExp: calcNextExp(1),
        yang: 500,
        stats: { vit: 5, int: 5, str: 5, dex: 5, statPoints: 0 },
        redPotions: 12,
        bluePotions: 8,
        inventory: createStarterInventory(),
        kills: 0,
        metinsBroken: 0,
        playSeconds: 0,
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
    } else {
      const res = await this.firebase.loginOrRegister(name, pass, this.selectedClass, this.selectedEmpire);
      if (!res.ok || !res.profile) {
        errBox.textContent = res.error || 'Giriş yapılamadı!';
        errBox.classList.remove('hidden');
        return;
      }
      this.profile = res.profile;
      // Allow switching empire/class if user newly clicked or update class if new
      if (res.isNew) {
        this.profile.classId = this.selectedClass;
        this.profile.empire = this.selectedEmpire;
        await this.firebase.saveProfile(this.profile);
      }
    }

    el('user-pill').textContent = `${this.profile.username} (Lv.${this.profile.level})`;
    el('user-pill').classList.remove('hidden');

    if (this.pendingInviteCode) {
      const invite = this.pendingInviteCode;
      this.pendingInviteCode = '';
      this.setScreen('lobby');
      await this.tryJoinRoomByCode(invite);
      return;
    }

    this.setScreen('lobby');
  }

  private updateLobbyHeroSummary(): void {
    if (!this.profile) return;
    const cls = CLASSES[this.profile.classId];
    const emp = EMPIRES[this.profile.empire];
    el('lobby-hero-title').textContent = `${this.profile.username} — Lv.${this.profile.level} ${cls.name}`;
    el('lobby-hero-meta').textContent = `${emp.name} • ${this.profile.yang.toLocaleString()} Yang • ${this.profile.metinsBroken} Metin`;
    el('user-pill').textContent = `${this.profile.username} (Lv.${this.profile.level})`;
  }

  private async refreshLobbyRooms(): Promise<void> {
    const res = await this.firebase.listRooms();
    const pill = el('firebase-status-pill');
    pill.textContent =
      res.mode === 'firebase' ? `Firebase RTDB: Bağlı (${res.latencyMs}ms)` : 'Yerel Mod (Aynı Tarayıcı)';

    const tbody = el('rooms-table-body');
    if (res.rooms.length === 0) {
      tbody.innerHTML =
        '<tr><td colspan="7" class="muted">Şu an açık WebRTC odası yok. "WebRTC Oda Kur" ile ilk odayı açabilirsin!</td></tr>';
      return;
    }

    tbody.innerHTML = res.rooms
      .map((r) => {
        const mapLabel = MAPS[r.mapId]?.name || r.mapId;
        const pvpLabel = PVP_MODES[r.pvpMode]?.label || r.pvpMode;
        const lock = r.hasPassword ? '🔒 ' : '';
        return `<tr>
          <td><strong>${r.code}</strong></td>
          <td>${lock}${sanitizeText(r.name, 36)}</td>
          <td>${mapLabel}</td>
          <td>${pvpLabel}</td>
          <td>${sanitizeText(r.hostName, 20)}</td>
          <td>${r.players} / ${r.maxPlayers}</td>
          <td><button type="button" class="btn-mini primary join-room-btn" data-code="${r.code}" data-pass="${r.hasPassword ? '1' : '0'}">Katıl</button></td>
        </tr>`;
      })
      .join('');

    tbody.querySelectorAll('.join-room-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const code = btn.getAttribute('data-code') || '';
        const needsPass = btn.getAttribute('data-pass') === '1';
        let pass = '';
        if (needsPass) {
          pass = window.prompt(`${code} odası şifreli. Oda şifresini girin:`) || '';
          if (!pass) return;
        }
        void this.tryJoinRoomByCode(code, pass);
      });
    });
  }

  private async refreshGlobalChat(): Promise<void> {
    const msgs = await this.firebase.fetchGlobalChat();
    this.renderChatList('lobby-global-chat', msgs);
  }

  private renderChatList(containerId: string, msgs: { author: string; empire: EmpireId; level: number; text: string }[]): void {
    const box = el(containerId);
    if (msgs.length === 0) {
      box.innerHTML = '<div class="muted">Henüz mesaj yok.</div>';
      return;
    }
    box.innerHTML = msgs
      .map((m) => {
        const emp = EMPIRES[m.empire] || EMPIRES.jinno;
        return `<div><span style="color:${emp.color}">[${emp.tag} Lv.${m.level}]</span> <strong>${sanitizeText(m.author, 20)}:</strong> ${sanitizeText(m.text, 160)}</div>`;
      })
      .join('');
    box.scrollTop = box.scrollHeight;
  }

  // -------------------- ROOM CREATE / JOIN / SOLO --------------------

  private resetLocalHeroForSpawn(): void {
    if (!this.profile) return;
    const derived = computeDerivedStats(this.profile);
    this.localMaxHp = derived.maxHp;
    this.localHp = derived.maxHp;
    this.localMaxSp = derived.maxSp;
    this.localSp = derived.maxSp;
    const emp = EMPIRES[this.profile.empire];
    this.localX = emp.spawnX + (Math.random() - 0.5) * 4;
    this.localZ = emp.spawnZ + (Math.random() - 0.5) * 4;
    this.localYaw = Math.PI;
    this.localAnim = 'idle';
    this.localAuraUntil = 0;
    this.localAuraColor = null;
    this.selectedTargetId = null;
    this.clickMoveTarget = null;
    el('death-overlay').classList.add('hidden');
    this.renderer.clearAllOverlays();
  }

  private buildJoinPayload(): JoinProfilePayload {
    const p = this.profile!;
    const derived = computeDerivedStats(p);
    return {
      name: p.username,
      classId: p.classId,
      empire: p.empire,
      level: p.level,
      maxHp: derived.maxHp,
      maxSp: derived.maxSp,
      weaponPlus: derived.weaponPlus,
      armorPlus: derived.armorPlus,
      atk: derived.atk,
      def: derived.def,
      critChance: derived.critChance
    };
  }

  private startSoloSession(): void {
    if (!this.profile) return;
    this.currentMapId = 'jinno_village';
    this.currentPvpMode = 'free';
    this.currentRoomName = `${this.profile.username} CH`;
    this.currentRoomPassword = '';
    this.maxRoomPlayers = 8;

    this.resetLocalHeroForSpawn();
    const code = this.mesh.startSolo({
      roomName: this.currentRoomName,
      mapId: this.currentMapId,
      pvpMode: this.currentPvpMode
    });
    this.sim.initWorld(this.currentMapId, this.currentPvpMode);
    this.sim.addOrUpdatePlayer(this.mesh.getMyId(), true, this.buildJoinPayload(), this.localX, this.localZ);
    this.renderer.buildMap(this.currentMapId);
    this.latestSnapshot = this.sim.consumeSnapshot();
    this.syncRemoteVisuals(this.latestSnapshot);

    el('btn-solo-go-online').classList.remove('hidden');
    el('topbar-room-code').textContent = code;
    this.setScreen('game');
    this.appendGameChat('Sistem', 'jinno', '🗡️ Tek oyunculu CH açıldı. İstersen sağ üstten WebRTC Odası olarak online açabilirsin!', 'system');
  }

  private async handleCreateRoomSubmit(): Promise<void> {
    if (!this.profile) return;
    const roomName = el<HTMLInputElement>('create-room-name').value.trim() || `${this.profile.username} Odası`;
    const mapId = el<HTMLSelectElement>('create-room-map').value as MapId;
    const pvpMode = el<HTMLSelectElement>('create-room-pvp').value as RoomPvpMode;
    const maxPlayers = Number(el<HTMLSelectElement>('create-room-max').value) || 8;
    const password = el<HTMLInputElement>('create-room-pass').value.trim();

    el('modal-create-room').classList.add('hidden');

    this.currentMapId = mapId;
    this.currentPvpMode = pvpMode;
    this.currentRoomName = roomName;
    this.currentRoomPassword = password;
    this.maxRoomPlayers = maxPlayers;

    this.resetLocalHeroForSpawn();
    const code = this.mesh.hostRoom({
      roomName,
      password,
      mapId,
      pvpMode
    });
    this.sim.initWorld(mapId, pvpMode);
    this.sim.addOrUpdatePlayer(this.mesh.getMyId(), true, this.buildJoinPayload(), this.localX, this.localZ);
    this.renderer.buildMap(mapId);
    this.latestSnapshot = this.sim.consumeSnapshot();
    this.syncRemoteVisuals(this.latestSnapshot);

    el('btn-solo-go-online').classList.add('hidden');
    el('topbar-room-code').textContent = code;
    this.setScreen('game');
    this.startRoomHeartbeat();
    this.appendGameChat('Sistem', 'jinno', `🌐 WebRTC Odası açıldı (${code}). Arkadaşların Firebase listesinden veya davet linkiyle katılabilir!`, 'system');
  }

  private async tryJoinRoomByCode(rawCode: string, pass = ''): Promise<void> {
    if (!this.profile) return;
    const code = extractRoomCode(rawCode);
    if (!code) return;

    const info: PublicRoomInfo | null = await this.firebase.getRoom(code);
    if (info && info.hasPassword && !pass) {
      const entered = window.prompt(`${code} odası şifreli. Oda şifresini girin:`);
      if (entered === null) return;
      pass = entered;
    }

    this.currentRoomPassword = pass;
    this.resetLocalHeroForSpawn();
    el('btn-solo-go-online').classList.add('hidden');
    el('topbar-room-code').textContent = code;
    this.setScreen('game');
    this.appendGameChat('Sistem', 'jinno', `🔗 ${code} odasına WebRTC P2P bağlantısı kuruluyor...`, 'system');

    await this.mesh.joinRoom({
      roomCode: code,
      profile: this.buildJoinPayload(),
      password: pass
    });
  }

  private leaveCurrentRoom(): void {
    const role = this.mesh.getRole();
    const code = this.mesh.getRoomCode();
    this.stopRoomHeartbeat();
    if (role === 'host' && code) {
      void this.firebase.removeRoom(code);
    }
    this.mesh.disconnect();
    this.renderer.clearAllOverlays();
    if (this.profile) {
      void this.firebase.saveProfile(this.profile);
    }
    el('modal-stats').classList.add('hidden');
    el('modal-inventory').classList.add('hidden');
    el('modal-room').classList.add('hidden');
    this.setScreen('lobby');
  }

  // -------------------- ROOM HEARTBEAT & HOST MIGRATION --------------------

  private async publishCurrentRoom(): Promise<void> {
    if (this.mesh.getRole() !== 'host' || !this.profile) return;
    await this.firebase.publishRoom({
      code: this.mesh.getRoomCode(),
      name: this.currentRoomName,
      hostId: this.mesh.getMyId(),
      hostName: this.profile.username,
      mapId: this.currentMapId,
      pvpMode: this.currentPvpMode,
      players: this.mesh.getPlayerCount(),
      maxPlayers: this.maxRoomPlayers,
      hasPassword: Boolean(this.currentRoomPassword)
    });
  }

  private startRoomHeartbeat(): void {
    this.stopRoomHeartbeat();
    void this.publishCurrentRoom();
    const workerSrc = `setInterval(() => postMessage(1), 5000);`;
    try {
      const blob = new Blob([workerSrc], { type: 'application/javascript' });
      const w = new Worker(URL.createObjectURL(blob));
      w.onmessage = () => void this.publishCurrentRoom();
      this.heartbeatWorker = w;
    } catch {
      this.heartbeatTimer = window.setInterval(() => void this.publishCurrentRoom(), 5000);
    }
  }

  private stopRoomHeartbeat(): void {
    if (this.heartbeatWorker) {
      this.heartbeatWorker.terminate();
      this.heartbeatWorker = null;
    }
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  // -------------------- MESH HANDLERS --------------------

  private handleMeshStatus(role: MeshRole, stateText: string, code: string): void {
    this.pushLog('INFO', 'Durum', `${role}: ${stateText} (${code})`);
    this.updateTopbarStatus();
  }

  private updateTopbarStatus(): void {
    const role = this.mesh.getRole();
    const chBadge = el('badge-ch');
    const pingBadge = el('badge-ping');
    chBadge.textContent = role === 'solo' ? 'SOLO' : role === 'host' ? `HOST • ${this.mesh.getPlayerCount()}P` : 'P2P';
    pingBadge.textContent = role === 'guest' && this.pingMs !== null ? `${this.pingMs} ms` : role === 'host' ? '0 ms (Host)' : 'Yerel';
    el('topbar-room-code').textContent = this.mesh.getRoomCode() || '------';
  }

  private handleHostPeerJoin(peerId: string, prof: JoinProfilePayload): true | string {
    if (this.mesh.getPlayerCount() >= this.maxRoomPlayers) {
      return 'Oda dolu!';
    }
    const emp = EMPIRES[prof.empire] || EMPIRES.jinno;
    this.sim.addOrUpdatePlayer(peerId, false, prof, emp.spawnX + (Math.random() - 0.5) * 4, emp.spawnZ + (Math.random() - 0.5) * 4);
    const snap = this.sim.consumeSnapshot();
    this.mesh.sendToPeer(peerId, {
      type: 'welcome',
      playerId: peerId,
      roomName: this.currentRoomName,
      mapId: this.currentMapId,
      pvpMode: this.currentPvpMode,
      hostId: this.mesh.getMyId(),
      snapshot: snap
    });
    this.mesh.sendChat('Sistem', prof.empire, `✨ ${prof.name} (Lv.${prof.level} ${CLASSES[prof.classId].name}) odaya katıldı!`, 'system');
    void this.publishCurrentRoom();
    this.updateTopbarStatus();
    return true;
  }

  private handleHostPeerLeave(peerId: string): void {
    const leaving = this.sim.getPlayers().find((p) => p.id === peerId);
    this.sim.removePlayer(peerId);
    if (leaving) {
      this.mesh.sendChat('Sistem', leaving.empire, `🚪 ${leaving.name} odadan ayrıldı.`, 'system');
    }
    void this.publishCurrentRoom();
    this.updateTopbarStatus();
  }

  private handleHostPeerPacket(peerId: string, pkt: NetPacket): void {
    if (pkt.type === 'move_state') {
      this.sim.updatePlayerSync(peerId, pkt);
    } else if (pkt.type === 'attack_req') {
      this.sim.handleAttack(peerId, pkt.targetId, pkt.yaw, pkt.x, pkt.z);
    } else if (pkt.type === 'skill_req') {
      this.sim.handleSkill(peerId, pkt.slot, pkt.targetId, pkt.yaw, pkt.x, pkt.z);
    } else if (pkt.type === 'pickup_req') {
      this.sim.handlePickup(peerId, pkt.dropId);
    }
  }

  private handleGuestWelcome(pkt: Extract<NetPacket, { type: 'welcome' }>): void {
    this.currentRoomName = pkt.roomName;
    this.currentMapId = pkt.mapId;
    this.currentPvpMode = pkt.pvpMode;
    this.latestSnapshot = pkt.snapshot;
    this.renderer.buildMap(pkt.mapId);
    this.syncRemoteVisuals(pkt.snapshot);
    this.updateTopbarStatus();
    this.appendGameChat('Sistem', 'jinno', `✅ "${pkt.roomName}" odasına bağlandın!`, 'system');
  }

  private handleAuthOrJoinError(reason: string): void {
    window.alert(reason);
    this.leaveCurrentRoom();
  }

  private handleGuestHostMigrate(pkt: Extract<NetPacket, { type: 'host_migrate' }>): void {
    this.promoteOrRejoinAfterMigration(pkt.newHostId, pkt.roomCode, pkt.roomName, pkt.mapId, pkt.pvpMode);
  }

  private handleHostConnectionLost(): void {
    // Deterministic Host Election among connected players in last snapshot
    const myId = this.mesh.getMyId();
    const candidates = this.latestSnapshot.players.filter((p) => !p.isHost && p.id !== myId);
    const allRemaining = [myId, ...candidates.map((p) => p.id)].sort();
    const newHostId = allRemaining[0];
    this.promoteOrRejoinAfterMigration(
      newHostId,
      this.mesh.getRoomCode(),
      this.currentRoomName,
      this.currentMapId,
      this.currentPvpMode
    );
  }

  private promoteOrRejoinAfterMigration(
    newHostId: string,
    roomCode: string,
    roomName: string,
    mapId: MapId,
    pvpMode: RoomPvpMode
  ): void {
    const myId = this.mesh.getMyId();
    if (newHostId === myId && this.profile) {
      const snapCopy = { ...this.latestSnapshot };
      this.mesh.hostRoom({
        roomName,
        password: this.currentRoomPassword,
        mapId,
        pvpMode,
        preferredCode: roomCode,
        preferredHostId: myId
      });
      this.sim.restoreFromSnapshot(snapCopy, myId);
      this.startRoomHeartbeat();
      this.appendGameChat('Sistem', 'jinno', '👑 Önceki oda kurucusu ayrıldı. Yeni Oda Hostu sensin!', 'system');
    } else {
      this.appendGameChat('Sistem', 'jinno', '🔄 Oda kurucusu değişti, yeni Hosta bağlanılıyor...', 'system');
      window.setTimeout(() => {
        if (this.activeScreen === 'game') {
          void this.mesh.joinRoom({
            roomCode,
            profile: this.buildJoinPayload(),
            password: this.currentRoomPassword,
            preferredGuestId: myId
          });
        }
      }, 1400);
    }
  }

  // -------------------- GAMEPLAY ACTIONS --------------------

  private triggerBasicAttack(): void {
    if (this.activeScreen !== 'game' || this.localHp <= 0) return;
    const now = performance.now();
    if (now < this.localAttackAnimUntil - 60) return;

    if (now - this.lastComboAt < 1350) {
      this.comboStep = ((this.comboStep % 4) + 1) as 1 | 2 | 3 | 4;
    } else {
      this.comboStep = 1;
    }
    this.lastComboAt = now;

    this.localAttackAnimUntil = now + 440;
    this.localAnim = `combo${this.comboStep}` as AnimState;
    this.localAnimSeq++;
    this.audio.playSlash(this.comboStep === 4);

    // Face target if selected & nearby
    this.faceSelectedTargetIfClose(9);

    if (this.mesh.getRole() === 'host' || this.mesh.getRole() === 'solo') {
      this.sim.handleAttack(this.mesh.getMyId(), this.selectedTargetId, this.localYaw, this.localX, this.localZ);
    } else {
      this.mesh.sendToHost({
        type: 'attack_req',
        targetId: this.selectedTargetId,
        yaw: this.localYaw,
        x: this.localX,
        z: this.localZ
      });
    }
  }

  private triggerSkill(slot: 1 | 2 | 3 | 4): void {
    if (this.activeScreen !== 'game' || this.localHp <= 0 || !this.profile) return;
    const cls = CLASSES[this.profile.classId];
    const skill = cls.skills.find((s) => s.slot === slot);
    if (!skill) return;

    const now = Date.now();
    if ((this.localCooldowns[slot] || 0) > now) return;
    if (this.localSp < skill.spCost) {
      this.renderer.spawnFloatingText(this.localX, 2.5, this.localZ, 'SP Yetersiz!', '#60a5fa', false);
      return;
    }

    this.localSp = Math.max(0, this.localSp - skill.spCost);
    this.localCooldowns[slot] = now + skill.cooldownMs;
    this.localAttackAnimUntil = performance.now() + 920;
    this.localAnim = `skill${slot}` as AnimState;
    this.localAnimSeq++;

    if (skill.kind === 'buff') {
      this.localAuraUntil = now + 18000;
      this.localAuraColor = skill.color;
      this.audio.playSkill();
    } else if (skill.kind === 'heal') {
      this.audio.playHeal();
    } else {
      this.audio.playSkill();
      this.faceSelectedTargetIfClose(skill.range + 2);
    }

    if (this.mesh.getRole() === 'host' || this.mesh.getRole() === 'solo') {
      this.sim.handleSkill(this.mesh.getMyId(), slot, this.selectedTargetId, this.localYaw, this.localX, this.localZ);
    } else {
      this.mesh.sendToHost({
        type: 'skill_req',
        slot,
        targetId: this.selectedTargetId,
        yaw: this.localYaw,
        x: this.localX,
        z: this.localZ
      });
    }
    this.updateGameHud();
  }

  private faceSelectedTargetIfClose(maxDist: number): void {
    if (!this.selectedTargetId) return;
    const mob = this.latestSnapshot.mobs.find((m) => m.id === this.selectedTargetId && m.hp > 0);
    const ply = this.latestSnapshot.players.find((p) => p.id === this.selectedTargetId && p.hp > 0);
    const t = mob || ply;
    if (!t) return;
    const dx = t.x - this.localX;
    const dz = t.z - this.localZ;
    if (Math.hypot(dx, dz) <= maxDist) {
      this.localYaw = Math.atan2(dx, dz);
    }
  }

  private usePotion(kind: 'red' | 'blue'): void {
    if (!this.profile || this.localHp <= 0) return;
    if (kind === 'red') {
      if (this.profile.redPotions <= 0 || this.localHp >= this.localMaxHp) return;
      this.profile.redPotions--;
      const gain = Math.round(this.localMaxHp * 0.36);
      this.localHp = Math.min(this.localMaxHp, this.localHp + gain);
      this.renderer.spawnFloatingText(this.localX, 2.4, this.localZ, `+${gain} HP`, '#4ade80', false);
    } else {
      if (this.profile.bluePotions <= 0 || this.localSp >= this.localMaxSp) return;
      this.profile.bluePotions--;
      const gain = Math.round(this.localMaxSp * 0.42);
      this.localSp = Math.min(this.localMaxSp, this.localSp + gain);
      this.renderer.spawnFloatingText(this.localX, 2.4, this.localZ, `+${gain} SP`, '#60a5fa', false);
    }
    this.audio.playPotion();
    this.updateGameHud();
  }

  private triggerPickup(dropId?: string): void {
    if (this.activeScreen !== 'game' || this.localHp <= 0) return;
    if (this.mesh.getRole() === 'host' || this.mesh.getRole() === 'solo') {
      this.sim.handlePickup(this.mesh.getMyId(), dropId);
    } else {
      this.mesh.sendToHost({ type: 'pickup_req', dropId });
    }
  }

  private cycleNearestTarget(): void {
    const myId = this.mesh.getMyId();
    const candidates: { id: string; x: number; z: number }[] = [
      ...this.latestSnapshot.mobs.filter((m) => m.hp > 0),
      ...this.latestSnapshot.players.filter((p) => p.id !== myId && p.hp > 0)
    ].sort((a, b) => Math.hypot(a.x - this.localX, a.z - this.localZ) - Math.hypot(b.x - this.localX, b.z - this.localZ));
    if (candidates.length === 0) return;
    const curIdx = candidates.findIndex((c) => c.id === this.selectedTargetId);
    const next = candidates[(curIdx + 1) % candidates.length];
    this.selectedTargetId = next.id;
    this.updateTargetHud();
  }

  private respawnLocalPlayer(): void {
    if (!this.profile) return;
    const emp = EMPIRES[this.profile.empire];
    this.localX = emp.spawnX;
    this.localZ = emp.spawnZ;
    this.localHp = this.localMaxHp;
    this.localSp = this.localMaxSp;
    this.localAnim = 'idle';
    el('death-overlay').classList.add('hidden');
    this.updateGameHud();
  }

  // -------------------- PROGRESSION, STATS & BLACKSMITH --------------------

  private applyReward(r: {
    exp: number;
    yang: number;
    redPotions?: number;
    bluePotions?: number;
    itemId?: string;
    itemPlus?: number;
    killInc?: boolean;
    metinInc?: boolean;
  }): void {
    if (!this.profile) return;
    if (r.yang > 0) {
      this.profile.yang += r.yang;
      this.audio.playPickup();
      this.renderer.spawnFloatingText(this.localX, 2.7, this.localZ, `+${r.yang} Yang`, '#fde047', false);
    }
    if (r.redPotions) {
      this.profile.redPotions += r.redPotions;
      this.audio.playPickup();
      this.renderer.spawnFloatingText(this.localX, 2.7, this.localZ, `+${r.redPotions} K. İksir`, '#fca5a5', false);
    }
    if (r.bluePotions) {
      this.profile.bluePotions += r.bluePotions;
      this.audio.playPickup();
      this.renderer.spawnFloatingText(this.localX, 2.7, this.localZ, `+${r.bluePotions} M. İksir`, '#93c5fd', false);
    }
    if (r.itemId && GEAR_CATALOG[r.itemId]) {
      const cat = GEAR_CATALOG[r.itemId];
      const plus = r.itemPlus || 0;
      this.profile.inventory.push({
        uid: 'it_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        itemId: cat.itemId,
        name: cat.name,
        slotType: cat.slotType,
        plus,
        atkBonus: cat.atkBonus,
        defBonus: cat.defBonus,
        hpBonus: cat.hpBonus,
        equipped: false
      });
      this.audio.playPickup();
      this.appendGameChat('Ganimet', this.profile.empire, `🎁 Eşya kazandın: ${cat.name} +${plus}`, 'system');
    }
    if (r.killInc) this.profile.kills = (this.profile.kills || 0) + 1;
    if (r.metinInc) this.profile.metinsBroken = (this.profile.metinsBroken || 0) + 1;

    if (r.exp > 0) {
      this.profile.exp += r.exp;
      while (this.profile.exp >= this.profile.nextExp) {
        this.profile.exp -= this.profile.nextExp;
        this.profile.level++;
        this.profile.nextExp = calcNextExp(this.profile.level);
        this.profile.stats.statPoints += 3;

        const derived = computeDerivedStats(this.profile);
        this.localMaxHp = derived.maxHp;
        this.localMaxSp = derived.maxSp;
        this.localHp = derived.maxHp;
        this.localSp = derived.maxSp;

        this.audio.playLevelUp();
        this.renderer.spawnLocalLevelUp(this.localX, this.localZ);
        this.mesh.sendChat(
          'Sistem',
          this.profile.empire,
          `🌟 Tebrikler! ${this.profile.username} Lv.${this.profile.level} oldu!`,
          'system'
        );
      }
    }

    this.updateGameHud();
    if (!el('modal-inventory').classList.contains('hidden')) this.renderInventoryModal();
    if (!el('modal-stats').classList.contains('hidden')) this.renderStatsModal();
  }

  private applyIncomingDamage(damage: number, attackerName: string, isCrit: boolean, kx: number, kz: number): void {
    if (this.localHp <= 0) return;
    this.localHp = Math.max(0, this.localHp - damage);
    const half = MAPS[this.currentMapId].size * 0.46;
    this.localX = Math.max(-half, Math.min(half, this.localX + kx));
    this.localZ = Math.max(-half, Math.min(half, this.localZ + kz));

    if (this.localHp === 0) {
      this.localAnim = 'dead';
      el('death-overlay').classList.remove('hidden');
      this.appendGameChat('Savaş', 'shinsoo', `💀 ${attackerName} saldırısıyla yere yığıldın!`, 'system');
    } else if (isCrit) {
      this.audio.playSlash(true);
    }
    this.updateGameHud();
  }

  private applyHeal(hp: number, sp: number, fromName: string): void {
    if (this.localHp <= 0) return;
    this.localHp = Math.min(this.localMaxHp, this.localHp + hp);
    this.localSp = Math.min(this.localMaxSp, this.localSp + sp);
    this.audio.playHeal();
    this.renderer.spawnFloatingText(this.localX, 2.5, this.localZ, `+${hp} HP (${fromName})`, '#34d399', false);
    this.updateGameHud();
  }

  private allocateStatPoint(stat: 'vit' | 'int' | 'str' | 'dex'): void {
    if (!this.profile || this.profile.stats.statPoints <= 0) return;
    this.profile.stats[stat]++;
    this.profile.stats.statPoints--;
    const d = computeDerivedStats(this.profile);
    this.localMaxHp = d.maxHp;
    this.localMaxSp = d.maxSp;
    this.localHp = Math.min(this.localMaxHp, this.localHp + 24);
    this.renderStatsModal();
    this.updateGameHud();
  }

  private buyPotions(kind: 'red' | 'blue'): void {
    if (!this.profile) return;
    if (this.profile.yang < 120) {
      window.alert('Yeterli Yang yok! (120 Yang gerekir)');
      return;
    }
    this.profile.yang -= 120;
    if (kind === 'red') this.profile.redPotions += 5;
    else this.profile.bluePotions += 5;
    this.audio.playPickup();
    this.renderInventoryModal();
    this.updateGameHud();
  }

  private equipItem(uid: string): void {
    if (!this.profile) return;
    const item = this.profile.inventory.find((i) => i.uid === uid);
    if (!item) return;
    for (const other of this.profile.inventory) {
      if (other.slotType === item.slotType) other.equipped = false;
    }
    item.equipped = true;
    const d = computeDerivedStats(this.profile);
    this.localMaxHp = d.maxHp;
    this.localMaxSp = d.maxSp;
    this.localHp = Math.min(this.localMaxHp, this.localHp);
    this.renderInventoryModal();
    this.updateGameHud();
  }

  private upgradeItem(uid: string): void {
    if (!this.profile) return;
    const item = this.profile.inventory.find((i) => i.uid === uid);
    if (!item || item.plus >= 9) return;
    const cost = (item.plus + 1) * 180;
    if (this.profile.yang < cost) {
      window.alert(`Demirci için ${cost} Yang gerekiyor!`);
      return;
    }
    this.profile.yang -= cost;
    const successRate = Math.max(0.35, 0.96 - item.plus * 0.075);
    const success = Math.random() < successRate;
    this.audio.playUpgrade(success);

    if (success) {
      item.plus++;
      this.appendGameChat('Demirci', this.profile.empire, `🔨 Başarılı! ${item.name} +${item.plus} oldu!`, 'system');
    } else {
      item.plus = Math.max(0, item.plus - 1);
      this.appendGameChat('Demirci', 'shinsoo', `💥 Yükseltme başarısız oldu! ${item.name} +${item.plus} seviyesine düştü.`, 'system');
    }
    const d = computeDerivedStats(this.profile);
    this.localMaxHp = d.maxHp;
    this.localHp = Math.min(this.localMaxHp, this.localHp);
    this.renderInventoryModal();
    this.updateGameHud();
  }

  private sellItem(uid: string): void {
    if (!this.profile) return;
    const idx = this.profile.inventory.findIndex((i) => i.uid === uid);
    if (idx === -1 || this.profile.inventory[idx].equipped) return;
    const item = this.profile.inventory[idx];
    const price = 85 + item.plus * 90;
    this.profile.inventory.splice(idx, 1);
    this.profile.yang += price;
    this.audio.playPickup();
    this.renderInventoryModal();
    this.updateGameHud();
  }

  // -------------------- HUD RENDERERS --------------------

  private renderStatsModal(): void {
    if (!this.profile) return;
    const d = computeDerivedStats(this.profile);
    const cls = CLASSES[this.profile.classId];
    el('stats-summary').innerHTML = `
      <strong>${this.profile.username}</strong> — Lv.${this.profile.level} ${cls.name}<br/>
      Saldırı Gücü (ATK): <strong>${d.atk}</strong> • Savunma (DEF): <strong>${d.def}</strong><br/>
      Maks HP: <strong>${d.maxHp}</strong> • Maks SP: <strong>${d.maxSp}</strong> • Kritik: <strong>${Math.round(d.critChance * 100)}%</strong><br/>
      Öldürülen Canavar: <strong>${this.profile.kills}</strong> • Kırılan Metin: <strong>${this.profile.metinsBroken}</strong>
    `;
    el('stats-avail-points').textContent = String(this.profile.stats.statPoints);
    el('val-vit').textContent = String(this.profile.stats.vit);
    el('val-int').textContent = String(this.profile.stats.int);
    el('val-str').textContent = String(this.profile.stats.str);
    el('val-dex').textContent = String(this.profile.stats.dex);
  }

  private renderInventoryModal(): void {
    if (!this.profile) return;
    el('inv-yang').textContent = this.profile.yang.toLocaleString();
    const list = el('inventory-list');
    list.innerHTML = '';
    for (const item of this.profile.inventory) {
      const b = calcItemEffectiveBonuses(item);
      const cost = (item.plus + 1) * 180;
      const row = document.createElement('div');
      row.className = 'inv-item' + (item.equipped ? ' equipped' : '');
      row.innerHTML = `
        <div>
          <strong>${item.name} +${item.plus}</strong> ${item.equipped ? '<span class="pill gold">Kuşanıldı</span>' : ''}<br/>
          <small class="muted">ATK +${b.atk} • DEF +${b.def} • HP +${b.hp}</small>
        </div>
        <div class="inv-item-actions"></div>
      `;
      const actions = row.querySelector('.inv-item-actions')!;
      if (!item.equipped) {
        const eqBtn = document.createElement('button');
        eqBtn.className = 'btn-mini primary';
        eqBtn.textContent = 'Kuşan';
        eqBtn.onclick = () => this.equipItem(item.uid);
        actions.appendChild(eqBtn);
      }
      if (item.plus < 9) {
        const upBtn = document.createElement('button');
        upBtn.className = 'btn-mini gold';
        upBtn.textContent = `🔨 +Bas (${cost} Y)`;
        upBtn.onclick = () => this.upgradeItem(item.uid);
        actions.appendChild(upBtn);
      }
      if (!item.equipped) {
        const sellBtn = document.createElement('button');
        sellBtn.className = 'btn-mini';
        sellBtn.textContent = `Sat (+${85 + item.plus * 90})`;
        sellBtn.onclick = () => this.sellItem(item.uid);
        actions.appendChild(sellBtn);
      }
      list.appendChild(row);
    }
  }

  private renderRoomModal(): void {
    const role = this.mesh.getRole();
    const isAdmin = role === 'host' || role === 'solo';
    el('room-admin-controls').classList.toggle('hidden', !isAdmin);
    el<HTMLSelectElement>('room-pvp-select').value = this.currentPvpMode;

    const tbody = el('room-players-body');
    const players = this.latestSnapshot.players;
    tbody.innerHTML = '';
    for (const p of players) {
      const tr = document.createElement('tr');
      const cls = CLASSES[p.classId];
      const emp = EMPIRES[p.empire];
      tr.innerHTML = `
        <td><strong>${sanitizeText(p.name, 20)}</strong> ${p.isHost ? '👑' : ''}</td>
        <td>${cls.name}</td>
        <td style="color:${emp.color}">${emp.tag}</td>
        <td>${p.level}</td>
        <td>${p.isHost ? 'Host' : `${p.pingMs}ms`}</td>
        <td></td>
      `;
      const td = tr.lastElementChild!;
      if (isAdmin && p.id !== this.mesh.getMyId()) {
        const kick = document.createElement('button');
        kick.className = 'btn-mini danger';
        kick.textContent = 'At';
        kick.onclick = () => {
          this.mesh.kickPeer(p.id);
          this.renderRoomModal();
        };
        td.appendChild(kick);
      }
      tbody.appendChild(tr);
    }
  }

  private updateGameHud(): void {
    if (!this.profile) return;
    el('hud-level').textContent = String(this.profile.level);
    el('hud-hp-fill').style.width = `${Math.max(0, Math.min(100, (this.localHp / Math.max(1, this.localMaxHp)) * 100))}%`;
    el('hud-hp-text').textContent = `${Math.round(this.localHp)} / ${this.localMaxHp}`;
    el('hud-sp-fill').style.width = `${Math.max(0, Math.min(100, (this.localSp / Math.max(1, this.localMaxSp)) * 100))}%`;
    el('hud-sp-text').textContent = `${Math.round(this.localSp)} / ${this.localMaxSp}`;
    const expPct = Math.min(100, Math.round((this.profile.exp / Math.max(1, this.profile.nextExp)) * 100));
    el('hud-exp-fill').style.width = `${expPct}%`;
    el('hud-exp-text').textContent = `${expPct}%`;
    el('hud-yang').textContent = this.profile.yang.toLocaleString();
    el('qty-pot-red').textContent = String(this.profile.redPotions);
    el('qty-pot-blue').textContent = String(this.profile.bluePotions);
    el('user-pill').textContent = `${this.profile.username} (Lv.${this.profile.level})`;

    const cls = CLASSES[this.profile.classId];
    const now = Date.now();
    cls.skills.forEach((sk) => {
      el(`skill-name-${sk.slot}`).textContent = sk.name;
      const cdEl = el(`skill-cd-${sk.slot}`);
      const rem = (this.localCooldowns[sk.slot] || 0) - now;
      if (rem > 0) {
        cdEl.classList.remove('hidden');
        cdEl.textContent = `${(rem / 1000).toFixed(1)}s`;
      } else {
        cdEl.classList.add('hidden');
      }
    });

    el('minimap-map-name').textContent = MAPS[this.currentMapId].name;
    el('minimap-coords').textContent = `${Math.round(this.localX)}, ${Math.round(this.localZ)}`;
    el('minimap-pvp-badge').textContent = PVP_MODES[this.currentPvpMode].label;
    this.updateTargetHud();
  }

  private updateTargetHud(): void {
    const hud = el('target-hud');
    if (!this.selectedTargetId) {
      hud.classList.add('hidden');
      return;
    }
    const mob = this.latestSnapshot.mobs.find((m) => m.id === this.selectedTargetId && m.hp > 0);
    const ply = this.latestSnapshot.players.find((p) => p.id === this.selectedTargetId && p.hp > 0);
    const t = mob || ply;
    if (!t) {
      hud.classList.add('hidden');
      return;
    }
    hud.classList.remove('hidden');
    el('target-name').textContent = t.name;
    el('target-lv').textContent = `Lv.${t.level}`;
    el('target-hp-fill').style.width = `${Math.max(0, Math.min(100, (t.hp / Math.max(1, t.maxHp)) * 100))}%`;
  }

  private appendGameChat(author: string, empire: EmpireId, text: string, kind: 'room' | 'system' = 'room'): void {
    const feed = el('game-chat-feed');
    const row = document.createElement('div');
    if (kind === 'system') {
      row.innerHTML = `<span style="color:#fde047">[${sanitizeText(author, 20)}]</span> ${sanitizeText(text, 160)}`;
    } else {
      const emp = EMPIRES[empire] || EMPIRES.jinno;
      row.innerHTML = `<span style="color:${emp.color}">[${emp.tag}]</span> <strong>${sanitizeText(author, 20)}:</strong> ${sanitizeText(text, 160)}`;
    }
    feed.appendChild(row);
    while (feed.children.length > 50) feed.removeChild(feed.firstChild!);
    feed.scrollTop = feed.scrollHeight;
  }

  private syncRemoteVisuals(snap: RoomSnapshot): void {
    const myId = this.mesh.getMyId();
    const mergedPlayers = snap.players.map((p) => {
      if (p.id === myId && this.profile) {
        const d = computeDerivedStats(this.profile);
        return {
          ...p,
          x: this.localX,
          z: this.localZ,
          yaw: this.localYaw,
          anim: this.localAnim,
          animSeq: this.localAnimSeq,
          hp: this.localHp,
          maxHp: this.localMaxHp,
          sp: this.localSp,
          maxSp: this.localMaxSp,
          level: this.profile.level,
          weaponPlus: d.weaponPlus,
          armorPlus: d.armorPlus,
          auraUntil: this.localAuraUntil,
          auraColor: this.localAuraColor
        };
      }
      return p;
    });
    this.renderer.syncState(mergedPlayers, snap.mobs, snap.drops, snap.effects, myId, this.selectedTargetId);
  }

  // -------------------- MAIN FRAME LOOP --------------------

  private startFrameLoop(): void {
    let lastTs = performance.now();
    const tickFrame = (now: number) => {
      const dtSec = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      if (this.activeScreen === 'game' && this.profile) {
        this.stepLocalMovementAndRegen(dtSec, now);

        const role = this.mesh.getRole();
        if (role === 'host' || role === 'solo') {
          const d = computeDerivedStats(this.profile);
          this.sim.updatePlayerSync(this.mesh.getMyId(), {
            x: this.localX,
            z: this.localZ,
            yaw: this.localYaw,
            anim: this.localAnim,
            animSeq: this.localAnimSeq,
            hp: this.localHp,
            maxHp: this.localMaxHp,
            sp: this.localSp,
            maxSp: this.localMaxSp,
            level: this.profile.level,
            weaponPlus: d.weaponPlus,
            armorPlus: d.armorPlus,
            atk: d.atk,
            def: d.def,
            critChance: d.critChance,
            auraUntil: this.localAuraUntil,
            auraColor: this.localAuraColor
          });
          this.sim.step(dtSec);

          if (now - this.lastSnapshotTime >= 50) {
            this.lastSnapshotTime = now;
            this.latestSnapshot = this.sim.consumeSnapshot();
            if (role === 'host') {
              this.mesh.broadcastPacket({ type: 'snapshot', data: this.latestSnapshot });
            }
            this.syncRemoteVisuals(this.latestSnapshot);
          } else {
            this.syncRemoteVisuals({ ...this.latestSnapshot, effects: [] });
          }
        } else if (role === 'guest') {
          if (now - this.lastSyncSendAt >= 50) {
            this.lastSyncSendAt = now;
            const d = computeDerivedStats(this.profile);
            this.mesh.sendToHost({
              type: 'move_state',
              x: this.localX,
              z: this.localZ,
              yaw: this.localYaw,
              anim: this.localAnim,
              animSeq: this.localAnimSeq,
              hp: this.localHp,
              maxHp: this.localMaxHp,
              sp: this.localSp,
              maxSp: this.localMaxSp,
              level: this.profile.level,
              weaponPlus: d.weaponPlus,
              armorPlus: d.armorPlus,
              atk: d.atk,
              def: d.def,
              critChance: d.critChance,
              auraUntil: this.localAuraUntil,
              auraColor: this.localAuraColor
            });
          }
          this.syncRemoteVisuals({ ...this.latestSnapshot, effects: [] });
        }

        this.renderer.render(dtSec, this.mesh.getMyId(), this.selectedTargetId);
        this.updateGameHud();

        // Persist profile play time periodically
        this.playTimeAccum += dtSec;
        if (now - this.lastProfileSaveAt >= 15000) {
          this.lastProfileSaveAt = now;
          this.profile.playSeconds += Math.round(this.playTimeAccum);
          this.playTimeAccum = 0;
          void this.firebase.saveProfile(this.profile);
        }
      }

      requestAnimationFrame(tickFrame);
    };
    requestAnimationFrame(tickFrame);
  }

  private stepLocalMovementAndRegen(dtSec: number, now: number): void {
    if (!this.profile) return;

    if (this.localHp <= 0) {
      this.localAnim = 'dead';
      return;
    }

    // Natural HP / SP regeneration
    this.localHp = Math.min(this.localMaxHp, this.localHp + dtSec * 8);
    this.localSp = Math.min(this.localMaxSp, this.localSp + dtSec * 6);

    let inForward = 0;
    let inRight = 0;
    if (this.keys.has('w') || this.keys.has('arrowup')) inForward += 1;
    if (this.keys.has('s') || this.keys.has('arrowdown')) inForward -= 1;
    if (this.keys.has('d') || this.keys.has('arrowright')) inRight += 1;
    if (this.keys.has('a') || this.keys.has('arrowleft')) inRight -= 1;

    if (Math.abs(this.touchMoveX) > 0.1 || Math.abs(this.touchMoveY) > 0.1) {
      inRight += this.touchMoveX;
      inForward += this.touchMoveY;
    }

    const cls = CLASSES[this.profile.classId];
    const moveSpeed = cls.moveSpeed * (this.localAuraUntil > Date.now() && this.profile.classId === 'assassin' ? 1.25 : 1.0);
    const half = MAPS[this.currentMapId].size * 0.46;

    let moving = false;
    if (Math.abs(inForward) > 0.05 || Math.abs(inRight) > 0.05) {
      this.clickMoveTarget = null;
      const camYaw = this.renderer.getCameraYaw();
      const fwdX = Math.sin(camYaw);
      const fwdZ = Math.cos(camYaw);
      const rightX = -Math.cos(camYaw);
      const rightZ = Math.sin(camYaw);

      let dx = fwdX * inForward + rightX * inRight;
      let dz = fwdZ * inForward + rightZ * inRight;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len;
      dz /= len;

      this.localX = Math.max(-half, Math.min(half, this.localX + dx * moveSpeed * dtSec));
      this.localZ = Math.max(-half, Math.min(half, this.localZ + dz * moveSpeed * dtSec));
      this.localYaw = Math.atan2(dx, dz);
      moving = true;
    } else if (this.clickMoveTarget) {
      const dx = this.clickMoveTarget.x - this.localX;
      const dz = this.clickMoveTarget.z - this.localZ;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.45) {
        const step = Math.min(dist, moveSpeed * dtSec);
        this.localX = Math.max(-half, Math.min(half, this.localX + (dx / dist) * step));
        this.localZ = Math.max(-half, Math.min(half, this.localZ + (dz / dist) * step));
        this.localYaw = Math.atan2(dx, dz);
        moving = true;
      } else {
        this.clickMoveTarget = null;
      }
    }

    if (now > this.localAttackAnimUntil) {
      this.localAnim = moving ? 'run' : 'idle';
    }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new Metin2WebApp();
});
