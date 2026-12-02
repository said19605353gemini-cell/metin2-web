import {
  CLASSES,
  GEAR_CATALOG,
  MAPS,
  MOB_TEMPLATES
} from './constants';
import {
  JoinProfilePayload,
  MapId,
  MobKind,
  NetDropItem,
  NetEffectEvent,
  NetMobState,
  NetPlayerState,
  RoomPvpMode,
  RoomSnapshot
} from '../types';

export interface SimPlayerCombatStats {
  atk: number;
  def: number;
  critChance: number;
  lastAttackAt: number;
  skillCooldowns: Record<number, number>;
}

interface InternalMob extends NetMobState {
  atk: number;
  speed: number;
  aggroRange: number;
  exp: number;
  yangMin: number;
  yangMax: number;
  lastHitAt: number;
  respawnAt: number;
  spawnedWave75: boolean;
  spawnedWave50: boolean;
  spawnedWave25: boolean;
  wanderAngle: number;
  wanderUntil: number;
}

export interface SimulationCallbacks {
  onReward: (
    targetPlayerId: string,
    payload: {
      exp: number;
      yang: number;
      redPotions?: number;
      bluePotions?: number;
      itemId?: string;
      itemPlus?: number;
      killInc?: boolean;
      metinInc?: boolean;
    }
  ) => void;
  onDamageTaken: (
    targetPlayerId: string,
    damage: number,
    attackerName: string,
    isCrit: boolean,
    knockX: number,
    knockZ: number
  ) => void;
  onHealGrant: (targetPlayerId: string, hp: number, sp: number, fromName: string) => void;
  onSystemChat: (text: string) => void;
}

export class WorldSimulation {
  private mapId: MapId = 'jinno_village';
  private pvpMode: RoomPvpMode = 'peace';
  private tick = 0;
  private players = new Map<string, NetPlayerState>();
  private playerCombat = new Map<string, SimPlayerCombatStats>();
  private mobs: InternalMob[] = [];
  private drops: NetDropItem[] = [];
  private pendingEffects: NetEffectEvent[] = [];
  private cb: SimulationCallbacks;
  private idCounter = 1;

  constructor(cb: SimulationCallbacks) {
    this.cb = cb;
  }

  private nextId(prefix: string): string {
    return `${prefix}_${this.idCounter++}`;
  }

  initWorld(mapId: MapId, pvpMode: RoomPvpMode): void {
    this.mapId = mapId;
    this.pvpMode = pvpMode;
    this.tick = 0;
    this.mobs = [];
    this.drops = [];
    this.pendingEffects = [];
    this.spawnInitialMobs();
  }

  setPvpMode(mode: RoomPvpMode): void {
    this.pvpMode = mode;
  }

  getMapId(): MapId {
    return this.mapId;
  }

  getPvpMode(): RoomPvpMode {
    return this.pvpMode;
  }

  getPlayers(): NetPlayerState[] {
    return Array.from(this.players.values());
  }

  restoreFromSnapshot(snap: RoomSnapshot, newHostId: string): void {
    this.mapId = snap.mapId;
    this.pvpMode = snap.pvpMode;
    this.tick = snap.tick;
    this.players.clear();
    this.playerCombat.clear();
    for (const p of snap.players) {
      const clone: NetPlayerState = { ...p, isHost: p.id === newHostId };
      this.players.set(p.id, clone);
      this.playerCombat.set(p.id, {
        atk: 65 + p.level * 7 + p.weaponPlus * 8,
        def: 22 + p.level * 3 + p.armorPlus * 4,
        critChance: 0.12,
        lastAttackAt: 0,
        skillCooldowns: {}
      });
    }
    this.mobs = snap.mobs.map((m) => {
      const tpl = MOB_TEMPLATES[m.kind];
      return {
        ...m,
        atk: tpl.atk,
        speed: tpl.speed,
        aggroRange: tpl.aggroRange,
        exp: tpl.exp,
        yangMin: tpl.yangMin,
        yangMax: tpl.yangMax,
        lastHitAt: 0,
        respawnAt: m.hp <= 0 ? Date.now() + 8000 : 0,
        spawnedWave75: m.hp < m.maxHp * 0.75,
        spawnedWave50: m.hp < m.maxHp * 0.5,
        spawnedWave25: m.hp < m.maxHp * 0.25,
        wanderAngle: Math.random() * Math.PI * 2,
        wanderUntil: 0
      };
    });
    this.drops = snap.drops.map((d) => ({ ...d }));
    this.pendingEffects = [];
  }

  addOrUpdatePlayer(id: string, isHost: boolean, profile: JoinProfilePayload, x = 0, z = 14): NetPlayerState {
    const p: NetPlayerState = {
      id,
      name: profile.name,
      classId: profile.classId,
      empire: profile.empire,
      x,
      z,
      yaw: 0,
      anim: 'idle',
      animSeq: 0,
      hp: profile.maxHp,
      maxHp: profile.maxHp,
      sp: profile.maxSp,
      maxSp: profile.maxSp,
      level: profile.level,
      weaponPlus: profile.weaponPlus,
      armorPlus: profile.armorPlus,
      auraUntil: 0,
      auraColor: null,
      pingMs: isHost ? 0 : 35,
      isHost
    };
    this.players.set(id, p);
    this.playerCombat.set(id, {
      atk: profile.atk,
      def: profile.def,
      critChance: profile.critChance,
      lastAttackAt: 0,
      skillCooldowns: {}
    });
    return p;
  }

  removePlayer(id: string): void {
    this.players.delete(id);
    this.playerCombat.delete(id);
  }

  setPlayerPing(id: string, pingMs: number): void {
    const p = this.players.get(id);
    if (p) p.pingMs = pingMs;
  }

  updatePlayerSync(
    id: string,
    payload: {
      x: number;
      z: number;
      yaw: number;
      anim: NetPlayerState['anim'];
      animSeq: number;
      hp: number;
      maxHp: number;
      sp: number;
      maxSp: number;
      level: number;
      weaponPlus: number;
      armorPlus: number;
      atk: number;
      def: number;
      critChance: number;
      auraUntil: number;
      auraColor: string | null;
    }
  ): void {
    const p = this.players.get(id);
    if (!p) return;
    const half = MAPS[this.mapId].size * 0.46;
    p.x = Math.max(-half, Math.min(half, payload.x));
    p.z = Math.max(-half, Math.min(half, payload.z));
    p.yaw = payload.yaw;
    p.anim = payload.anim;
    p.animSeq = payload.animSeq;
    p.hp = Math.max(0, Math.min(payload.maxHp, payload.hp));
    p.maxHp = payload.maxHp;
    p.sp = Math.max(0, Math.min(payload.maxSp, payload.sp));
    p.maxSp = payload.maxSp;
    p.level = payload.level;
    p.weaponPlus = payload.weaponPlus;
    p.armorPlus = payload.armorPlus;
    p.auraUntil = payload.auraUntil;
    p.auraColor = payload.auraColor;

    const cs = this.playerCombat.get(id);
    if (cs) {
      cs.atk = payload.atk;
      cs.def = payload.def;
      cs.critChance = payload.critChance;
    }
  }

  private spawnMob(kind: MobKind, x: number, z: number): InternalMob {
    const tpl = MOB_TEMPLATES[kind];
    const mob: InternalMob = {
      id: this.nextId('mob'),
      kind,
      name: tpl.name,
      level: tpl.level,
      x,
      z,
      homeX: x,
      homeZ: z,
      yaw: Math.random() * Math.PI * 2,
      hp: tpl.maxHp,
      maxHp: tpl.maxHp,
      isMetin: tpl.isMetin,
      isBoss: tpl.isBoss,
      anim: 'idle',
      targetId: null,
      atk: tpl.atk,
      speed: tpl.speed,
      aggroRange: tpl.aggroRange,
      exp: tpl.exp,
      yangMin: tpl.yangMin,
      yangMax: tpl.yangMax,
      lastHitAt: 0,
      respawnAt: 0,
      spawnedWave75: false,
      spawnedWave50: false,
      spawnedWave25: false,
      wanderAngle: Math.random() * Math.PI * 2,
      wanderUntil: 0
    };
    this.mobs.push(mob);
    return mob;
  }

  private spawnInitialMobs(): void {
    const ringPoint = (minR: number, maxR: number, idx: number, total: number): [number, number] => {
      const ang = (idx / total) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      const r = minR + Math.random() * (maxR - minR);
      return [Math.cos(ang) * r, Math.sin(ang) * r];
    };

    if (this.mapId === 'jinno_village') {
      for (let i = 0; i < 8; i++) {
        const [x, z] = ringPoint(22, 42, i, 8);
        this.spawnMob('wild_dog', x, z);
      }
      for (let i = 0; i < 6; i++) {
        const [x, z] = ringPoint(26, 48, i, 6);
        this.spawnMob('hungry_wolf', x, z);
      }
      for (let i = 0; i < 5; i++) {
        const [x, z] = ringPoint(36, 56, i, 5);
        this.spawnMob('alpha_wolf', x, z);
      }
      for (let i = 0; i < 4; i++) {
        const [x, z] = ringPoint(42, 60, i, 4);
        this.spawnMob('savage_archer', x, z);
      }
      this.spawnMob('metin_battle', -34, -32);
      this.spawnMob('metin_battle', 36, -30);
      this.spawnMob('metin_darkness', 0, -52);
    } else if (this.mapId === 'valley') {
      for (let i = 0; i < 7; i++) {
        const [x, z] = ringPoint(22, 45, i, 7);
        this.spawnMob('savage_archer', x, z);
      }
      for (let i = 0; i < 9; i++) {
        const [x, z] = ringPoint(26, 56, i, 9);
        this.spawnMob('black_orc', x, z);
      }
      this.spawnMob('orc_chief', 0, -48);
      this.spawnMob('metin_darkness', -38, -28);
      this.spawnMob('metin_darkness', 38, -28);
      this.spawnMob('metin_jealousy', 0, 48);
    } else {
      // Arena
      for (let i = 0; i < 5; i++) {
        const [x, z] = ringPoint(24, 44, i, 5);
        this.spawnMob('black_orc', x, z);
      }
      this.spawnMob('orc_chief', 0, -34);
      this.spawnMob('metin_jealousy', 0, 0);
    }
  }

  spawnExtraMetin(): void {
    const kind: MobKind = this.mapId === 'jinno_village' ? 'metin_battle' : this.mapId === 'valley' ? 'metin_darkness' : 'metin_jealousy';
    const ang = Math.random() * Math.PI * 2;
    const dist = 24 + Math.random() * 18;
    const x = Math.cos(ang) * dist;
    const z = Math.sin(ang) * dist;
    const m = this.spawnMob(kind, x, z);
    this.pendingEffects.push({
      id: this.nextId('fx'),
      type: 'metin_break',
      x,
      z,
      color: '#a855f7',
      radius: 5
    });
    this.cb.onSystemChat(`☄️ Gökyüzünden yeni bir ${m.name} düştü!`);
  }

  healAllPlayers(): void {
    for (const p of this.players.values()) {
      this.cb.onHealGrant(p.id, p.maxHp, p.maxSp, 'Oda Yöneticisi');
      this.pendingEffects.push({
        id: this.nextId('fx'),
        type: 'skill_heal',
        x: p.x,
        z: p.z,
        color: '#34d399',
        radius: 3
      });
    }
    this.cb.onSystemChat('💚 Oda yöneticisi tüm oyuncuları iyileştirdi!');
  }

  handleAttack(attackerId: string, targetId: string | null, yaw: number, x: number, z: number): void {
    const attacker = this.players.get(attackerId);
    const cs = this.playerCombat.get(attackerId);
    if (!attacker || !cs || attacker.hp <= 0) return;

    const now = Date.now();
    if (now - cs.lastAttackAt < 340) return;
    cs.lastAttackAt = now;
    attacker.x = x;
    attacker.z = z;
    attacker.yaw = yaw;

    const cls = CLASSES[attacker.classId];
    const auraMult = attacker.auraUntil > now ? 1.4 : 1.0;
    const baseDmg = cs.atk * auraMult;

    this.pendingEffects.push({
      id: this.nextId('fx'),
      type: 'slash',
      x: attacker.x + Math.sin(yaw) * 1.4,
      z: attacker.z + Math.cos(yaw) * 1.4,
      color: cls.color,
      radius: cls.attackRange
    });

    this.applyDamageInArea(attacker, cs, targetId, attacker.x, attacker.z, cls.attackRange + 0.8, baseDmg, false);
  }

  handleSkill(attackerId: string, slot: 1 | 2 | 3 | 4, targetId: string | null, yaw: number, x: number, z: number): void {
    const attacker = this.players.get(attackerId);
    const cs = this.playerCombat.get(attackerId);
    if (!attacker || !cs || attacker.hp <= 0) return;

    const cls = CLASSES[attacker.classId];
    const skill = cls.skills.find((s) => s.slot === slot);
    if (!skill) return;

    const now = Date.now();
    if ((cs.skillCooldowns[slot] || 0) > now) return;
    cs.skillCooldowns[slot] = now + skill.cooldownMs;
    attacker.x = x;
    attacker.z = z;
    attacker.yaw = yaw;

    if (skill.kind === 'buff') {
      attacker.auraUntil = now + 18000;
      attacker.auraColor = skill.color;
      this.pendingEffects.push({
        id: this.nextId('fx'),
        type: 'skill_aura',
        x: attacker.x,
        z: attacker.z,
        color: skill.color,
        radius: 3.2
      });
      if (attacker.classId === 'shaman') {
        this.cb.onHealGrant(attacker.id, Math.round(attacker.maxHp * 0.2), 60, attacker.name);
      }
      return;
    }

    if (skill.kind === 'heal') {
      this.pendingEffects.push({
        id: this.nextId('fx'),
        type: 'skill_heal',
        x: attacker.x,
        z: attacker.z,
        color: skill.color,
        radius: skill.range
      });
      for (const ally of this.players.values()) {
        if (ally.hp <= 0) continue;
        const d = Math.hypot(ally.x - attacker.x, ally.z - attacker.z);
        if (d <= skill.range && (this.pvpMode === 'peace' || ally.empire === attacker.empire || ally.id === attacker.id)) {
          this.cb.onHealGrant(ally.id, Math.round(ally.maxHp * 0.42), Math.round(ally.maxSp * 0.25), attacker.name);
        }
      }
      return;
    }

    const auraMult = attacker.auraUntil > now ? 1.35 : 1.0;
    const rawDmg = cs.atk * auraMult * skill.multiplier;

    if (skill.kind === 'aoe') {
      this.pendingEffects.push({
        id: this.nextId('fx'),
        type: skill.slot === 2 && attacker.classId === 'shaman' ? 'skill_roar' : 'skill_spin',
        x: attacker.x,
        z: attacker.z,
        color: skill.color,
        radius: skill.range
      });
      this.applyDamageInArea(attacker, cs, targetId, attacker.x, attacker.z, skill.range, rawDmg, true);
      return;
    }

    if (skill.kind === 'cone') {
      const hitX = attacker.x + Math.sin(yaw) * 1.8;
      const hitZ = attacker.z + Math.cos(yaw) * 1.8;
      this.pendingEffects.push({
        id: this.nextId('fx'),
        type: 'skill_spin',
        x: hitX,
        z: hitZ,
        color: skill.color,
        radius: skill.range * 0.75
      });
      this.applyDamageInArea(attacker, cs, targetId, hitX, hitZ, skill.range, rawDmg, true);
      return;
    }

    // Ranged orb / dash skill
    let tx = attacker.x + Math.sin(yaw) * Math.min(8, skill.range);
    let tz = attacker.z + Math.cos(yaw) * Math.min(8, skill.range);
    if (targetId) {
      const m = this.mobs.find((mob) => mob.id === targetId && mob.hp > 0);
      const tp = this.players.get(targetId);
      if (m && Math.hypot(m.x - attacker.x, m.z - attacker.z) <= skill.range + 2) {
        tx = m.x;
        tz = m.z;
      } else if (tp && tp.hp > 0 && Math.hypot(tp.x - attacker.x, tp.z - attacker.z) <= skill.range + 2) {
        tx = tp.x;
        tz = tp.z;
      }
    }
    this.pendingEffects.push({
      id: this.nextId('fx'),
      type: 'skill_orb',
      x: attacker.x,
      z: attacker.z,
      targetX: tx,
      targetZ: tz,
      color: skill.color,
      radius: 4.0
    });
    this.applyDamageInArea(attacker, cs, targetId, tx, tz, 4.4, rawDmg, true);
  }

  private canAttackPlayer(attacker: NetPlayerState, victim: NetPlayerState): boolean {
    if (attacker.id === victim.id || victim.hp <= 0) return false;
    // Central safe plaza in village
    if (this.mapId === 'jinno_village' && Math.hypot(victim.x, victim.z) < 13) return false;
    if (this.pvpMode === 'peace') return false;
    if (this.pvpMode === 'empire') return attacker.empire !== victim.empire;
    return true;
  }

  private applyDamageInArea(
    attacker: NetPlayerState,
    cs: SimPlayerCombatStats,
    targetId: string | null,
    cx: number,
    cz: number,
    radius: number,
    baseDamage: number,
    multiTarget: boolean
  ): void {
    let hitCount = 0;

    // 1. Check Mobs (prioritize targetId if close)
    const orderedMobs = [...this.mobs].sort((a, b) => {
      if (a.id === targetId) return -1;
      if (b.id === targetId) return 1;
      return Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz);
    });

    for (const mob of orderedMobs) {
      if (mob.hp <= 0) continue;
      const d = Math.hypot(mob.x - cx, mob.z - cz);
      const effectiveR = radius + (mob.isMetin ? 1.5 : 0.9);
      if (d > effectiveR) continue;

      const isCrit = Math.random() < cs.critChance;
      const variance = 0.9 + Math.random() * 0.22;
      const dmg = Math.max(8, Math.round(baseDamage * variance * (isCrit ? 1.75 : 1)));
      mob.hp = Math.max(0, mob.hp - dmg);
      if (!mob.isMetin) {
        mob.targetId = attacker.id;
      }

      this.pendingEffects.push({
        id: this.nextId('fx'),
        type: 'hit',
        x: mob.x,
        z: mob.z,
        color: isCrit ? '#facc15' : '#ffffff',
        damage: dmg,
        isCrit,
        targetId: mob.id
      });

      // Metin defender waves
      if (mob.isMetin && mob.hp > 0) {
        const ratio = mob.hp / mob.maxHp;
        if (ratio <= 0.75 && !mob.spawnedWave75) {
          mob.spawnedWave75 = true;
          this.spawnMetinDefenders(mob, attacker.id, 2);
        }
        if (ratio <= 0.5 && !mob.spawnedWave50) {
          mob.spawnedWave50 = true;
          this.spawnMetinDefenders(mob, attacker.id, 2);
        }
        if (ratio <= 0.25 && !mob.spawnedWave25) {
          mob.spawnedWave25 = true;
          this.spawnMetinDefenders(mob, attacker.id, 3);
        }
      }

      if (mob.hp === 0) {
        this.handleMobKilled(mob, attacker);
      }

      hitCount++;
      if (!multiTarget && hitCount >= 2) break;
    }

    // 2. Check PvP Players
    if (this.pvpMode !== 'peace') {
      for (const victim of this.players.values()) {
        if (!this.canAttackPlayer(attacker, victim)) continue;
        const d = Math.hypot(victim.x - cx, victim.z - cz);
        if (d > radius + 0.9) continue;

        const vcs = this.playerCombat.get(victim.id);
        const def = vcs ? vcs.def : 20;
        const isCrit = Math.random() < cs.critChance;
        const raw = Math.max(10, Math.round((baseDamage - def * 0.45) * (isCrit ? 1.6 : 1) * (0.9 + Math.random() * 0.2)));
        const dx = victim.x - attacker.x;
        const dz = victim.z - attacker.z;
        const len = Math.hypot(dx, dz) || 1;
        this.cb.onDamageTaken(victim.id, raw, attacker.name, isCrit, (dx / len) * 1.4, (dz / len) * 1.4);

        this.pendingEffects.push({
          id: this.nextId('fx'),
          type: 'hit',
          x: victim.x,
          z: victim.z,
          color: isCrit ? '#facc15' : '#f87171',
          damage: raw,
          isCrit,
          targetId: victim.id
        });
        if (victim.hp - raw <= 0) {
          this.cb.onReward(attacker.id, { exp: 90, yang: 150, killInc: true });
          this.cb.onSystemChat(`⚔️ ${attacker.name}, PvP düellosunda ${victim.name} oyuncusunu mağlup etti!`);
        }
        hitCount++;
        if (!multiTarget) break;
      }
    }
  }

  private spawnMetinDefenders(metin: InternalMob, targetId: string, count: number): void {
    const guardKind: MobKind =
      metin.kind === 'metin_battle' ? 'hungry_wolf' : metin.kind === 'metin_darkness' ? 'savage_archer' : 'black_orc';
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + Math.random();
      const m = this.spawnMob(guardKind, metin.x + Math.cos(ang) * 3.5, metin.z + Math.sin(ang) * 3.5);
      m.targetId = targetId;
    }
  }

  private handleMobKilled(mob: InternalMob, killer: NetPlayerState): void {
    mob.anim = 'dead';
    mob.targetId = null;
    mob.respawnAt = Date.now() + (mob.isBoss || mob.isMetin ? 22000 : 10000);

    const yang = mob.yangMin + Math.floor(Math.random() * (mob.yangMax - mob.yangMin + 1));
    this.cb.onReward(killer.id, {
      exp: mob.exp,
      yang,
      killInc: true,
      metinInc: mob.isMetin
    });

    // Drop Yang pile on ground
    this.drops.push({
      id: this.nextId('drop'),
      kind: 'yang',
      label: `${Math.max(40, Math.round(yang * 0.6))} Yang`,
      amount: Math.max(40, Math.round(yang * 0.6)),
      x: mob.x + (Math.random() - 0.5) * 2.2,
      z: mob.z + (Math.random() - 0.5) * 2.2,
      createdAt: Date.now()
    });

    // Potion drop chance
    if (Math.random() < (mob.isMetin || mob.isBoss ? 0.9 : 0.35)) {
      const isRed = Math.random() < 0.65;
      this.drops.push({
        id: this.nextId('drop'),
        kind: isRed ? 'potion_red' : 'potion_blue',
        label: isRed ? 'Kırmızı İksir (B)' : 'Mavi İksir (B)',
        amount: mob.isMetin ? 3 : 1,
        x: mob.x + (Math.random() - 0.5) * 2.4,
        z: mob.z + (Math.random() - 0.5) * 2.4,
        createdAt: Date.now()
      });
    }

    // Rare Gear drop!
    const gearChance = mob.isMetin || mob.isBoss ? 0.72 : 0.14;
    if (Math.random() < gearChance) {
      const keys = Object.keys(GEAR_CATALOG);
      const itemKey = keys[Math.floor(Math.random() * keys.length)];
      const gear = GEAR_CATALOG[itemKey];
      const plus = mob.isMetin || mob.isBoss ? Math.floor(Math.random() * 4) + 2 : Math.floor(Math.random() * 3);
      this.drops.push({
        id: this.nextId('drop'),
        kind: 'gear',
        label: `${gear.name} +${plus}`,
        amount: 1,
        x: mob.x + (Math.random() - 0.5) * 2.4,
        z: mob.z + (Math.random() - 0.5) * 2.4,
        itemId: gear.itemId,
        plus,
        createdAt: Date.now()
      });
    }

    if (mob.isMetin) {
      this.pendingEffects.push({
        id: this.nextId('fx'),
        type: 'metin_break',
        x: mob.x,
        z: mob.z,
        color: '#facc15',
        radius: 6
      });
      this.cb.onSystemChat(`💎 ${killer.name}, ${mob.name} taşını yok etti!`);
    } else if (mob.isBoss) {
      this.cb.onSystemChat(`👑 ${killer.name}, ${mob.name} bossunu devirdi!`);
    }
  }

  handlePickup(playerId: string, specificDropId?: string): void {
    const p = this.players.get(playerId);
    if (!p || p.hp <= 0) return;

    for (let i = this.drops.length - 1; i >= 0; i--) {
      const drop = this.drops[i];
      if (specificDropId && drop.id !== specificDropId) continue;
      if (Math.hypot(drop.x - p.x, drop.z - p.z) > 5.5) continue;

      this.drops.splice(i, 1);
      if (drop.kind === 'yang') {
        this.cb.onReward(playerId, { exp: 0, yang: drop.amount });
      } else if (drop.kind === 'potion_red') {
        this.cb.onReward(playerId, { exp: 0, yang: 0, redPotions: drop.amount });
      } else if (drop.kind === 'potion_blue') {
        this.cb.onReward(playerId, { exp: 0, yang: 0, bluePotions: drop.amount });
      } else if (drop.kind === 'gear' && drop.itemId) {
        this.cb.onReward(playerId, {
          exp: 0,
          yang: 0,
          itemId: drop.itemId,
          itemPlus: drop.plus || 0
        });
      }
      if (specificDropId) break;
    }
  }

  step(dtSec: number): void {
    this.tick++;
    const now = Date.now();

    // Clean expired drops (> 60s)
    if (this.drops.length > 0) {
      this.drops = this.drops.filter((d) => now - d.createdAt < 60000);
    }

    // Remove transient defenders if dead and past respawn, respawn native mobs
    for (let i = this.mobs.length - 1; i >= 0; i--) {
      const mob = this.mobs[i];
      if (mob.hp <= 0) {
        if (mob.respawnAt > 0 && now >= mob.respawnAt) {
          // Respawn
          mob.hp = mob.maxHp;
          mob.x = mob.homeX;
          mob.z = mob.homeZ;
          mob.anim = 'idle';
          mob.targetId = null;
          mob.respawnAt = 0;
          mob.spawnedWave75 = false;
          mob.spawnedWave50 = false;
          mob.spawnedWave25 = false;
        }
        continue;
      }

      if (mob.isMetin) continue;

      // Validate target
      let target = mob.targetId ? this.players.get(mob.targetId) : undefined;
      if (!target || target.hp <= 0 || Math.hypot(target.x - mob.homeX, target.z - mob.homeZ) > 34) {
        mob.targetId = null;
        target = undefined;
      }

      // Aggro check
      if (!target) {
        let bestDist = mob.aggroRange;
        for (const p of this.players.values()) {
          if (p.hp <= 0) continue;
          // Village central safe zone protects players from aggro
          if (this.mapId === 'jinno_village' && Math.hypot(p.x, p.z) < 13) continue;
          const d = Math.hypot(p.x - mob.x, p.z - mob.z);
          if (d < bestDist) {
            bestDist = d;
            target = p;
          }
        }
        if (target) {
          mob.targetId = target.id;
        }
      }

      if (target) {
        const dx = target.x - mob.x;
        const dz = target.z - mob.z;
        const dist = Math.hypot(dx, dz);
        mob.yaw = Math.atan2(dx, dz);

        const attackDist = mob.kind === 'savage_archer' ? 7.5 : 2.5;
        if (dist > attackDist) {
          const stepDist = Math.min(dist - attackDist + 0.1, mob.speed * dtSec);
          mob.x += (dx / (dist || 1)) * stepDist;
          mob.z += (dz / (dist || 1)) * stepDist;
          mob.anim = 'move';
        } else {
          mob.anim = 'attack';
          if (now - mob.lastHitAt >= 1350) {
            mob.lastHitAt = now;
            const tcs = this.playerCombat.get(target.id);
            const def = tcs ? tcs.def : 18;
            const dmg = Math.max(4, Math.round(mob.atk - def * 0.35 + (Math.random() - 0.5) * 6));
            this.cb.onDamageTaken(target.id, dmg, mob.name, false, (dx / (dist || 1)) * 0.6, (dz / (dist || 1)) * 0.6);
            this.pendingEffects.push({
              id: this.nextId('fx'),
              type: 'hit',
              x: target.x,
              z: target.z,
              color: '#ef4444',
              damage: dmg,
              isCrit: false,
              targetId: target.id
            });
          }
        }
      } else {
        // Gentle idle wander near home
        const homeDist = Math.hypot(mob.homeX - mob.x, mob.homeZ - mob.z);
        if (homeDist > 5) {
          const dx = mob.homeX - mob.x;
          const dz = mob.homeZ - mob.z;
          mob.yaw = Math.atan2(dx, dz);
          mob.x += (dx / homeDist) * mob.speed * 0.6 * dtSec;
          mob.z += (dz / homeDist) * mob.speed * 0.6 * dtSec;
          mob.anim = 'move';
        } else {
          if (now > mob.wanderUntil) {
            mob.wanderUntil = now + 2000 + Math.random() * 3500;
            mob.wanderAngle = Math.random() * Math.PI * 2;
            mob.anim = Math.random() < 0.45 ? 'move' : 'idle';
          }
          if (mob.anim === 'move') {
            mob.yaw = mob.wanderAngle;
            mob.x += Math.sin(mob.wanderAngle) * mob.speed * 0.35 * dtSec;
            mob.z += Math.cos(mob.wanderAngle) * mob.speed * 0.35 * dtSec;
          }
        }
      }
    }
  }

  consumeSnapshot(): RoomSnapshot {
    const effects = this.pendingEffects;
    this.pendingEffects = [];
    return {
      tick: this.tick,
      mapId: this.mapId,
      pvpMode: this.pvpMode,
      players: Array.from(this.players.values()).map((p) => ({ ...p })),
      mobs: this.mobs.map((m) => ({
        id: m.id,
        kind: m.kind,
        name: m.name,
        level: m.level,
        x: Math.round(m.x * 100) / 100,
        z: Math.round(m.z * 100) / 100,
        homeX: m.homeX,
        homeZ: m.homeZ,
        yaw: Math.round(m.yaw * 100) / 100,
        hp: m.hp,
        maxHp: m.maxHp,
        isMetin: m.isMetin,
        isBoss: m.isBoss,
        anim: m.anim,
        targetId: m.targetId
      })),
      drops: this.drops.map((d) => ({ ...d })),
      effects
    };
  }
}
