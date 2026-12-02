export type ClassId = 'warrior' | 'assassin' | 'sura' | 'shaman';
export type EmpireId = 'shinsoo' | 'chunjo' | 'jinno';
export type MapId = 'jinno_village' | 'valley' | 'arena';
export type RoomPvpMode = 'peace' | 'empire' | 'free';
export type AnimState =
  | 'idle'
  | 'run'
  | 'combo1'
  | 'combo2'
  | 'combo3'
  | 'combo4'
  | 'skill1'
  | 'skill2'
  | 'skill3'
  | 'skill4'
  | 'dead';

export interface PlayerStats {
  vit: number;
  int: number;
  str: number;
  dex: number;
  statPoints: number;
}

export interface InventoryItem {
  uid: string;
  itemId: string;
  name: string;
  slotType: 'weapon' | 'armor' | 'helmet';
  plus: number;
  atkBonus: number;
  defBonus: number;
  hpBonus: number;
  equipped: boolean;
}

export interface PlayerProfile {
  username: string;
  key: string;
  passHash?: string;
  classId: ClassId;
  empire: EmpireId;
  level: number;
  exp: number;
  nextExp: number;
  yang: number;
  stats: PlayerStats;
  redPotions: number;
  bluePotions: number;
  inventory: InventoryItem[];
  kills: number;
  metinsBroken: number;
  playSeconds: number;
  createdAt: number;
  updatedAt: number;
}

export interface PublicRoomInfo {
  code: string;
  name: string;
  hostId: string;
  hostName: string;
  mapId: MapId;
  pvpMode: RoomPvpMode;
  players: number;
  maxPlayers: number;
  hasPassword: boolean;
  ownerHash: string;
  updatedAt: number;
  source?: 'firebase' | 'local';
}

export interface GlobalChatEntry {
  id: string;
  author: string;
  empire: EmpireId;
  classId: ClassId;
  level: number;
  text: string;
  ts: number;
}

export interface NetPlayerState {
  id: string;
  name: string;
  classId: ClassId;
  empire: EmpireId;
  x: number;
  z: number;
  yaw: number;
  anim: AnimState;
  animSeq: number;
  hp: number;
  maxHp: number;
  sp: number;
  maxSp: number;
  level: number;
  weaponPlus: number;
  armorPlus: number;
  auraUntil: number;
  auraColor: string | null;
  pingMs: number;
  isHost: boolean;
}

export type MobKind =
  | 'wild_dog'
  | 'hungry_wolf'
  | 'alpha_wolf'
  | 'savage_archer'
  | 'black_orc'
  | 'orc_chief'
  | 'metin_battle'
  | 'metin_darkness'
  | 'metin_jealousy';

export interface NetMobState {
  id: string;
  kind: MobKind;
  name: string;
  level: number;
  x: number;
  z: number;
  homeX: number;
  homeZ: number;
  yaw: number;
  hp: number;
  maxHp: number;
  isMetin: boolean;
  isBoss: boolean;
  anim: 'idle' | 'move' | 'attack' | 'dead';
  targetId: string | null;
}

export interface NetDropItem {
  id: string;
  kind: 'yang' | 'potion_red' | 'potion_blue' | 'gear';
  label: string;
  amount: number;
  x: number;
  z: number;
  itemId?: string;
  plus?: number;
  createdAt: number;
}

export interface NetEffectEvent {
  id: string;
  type:
    | 'slash'
    | 'skill_aura'
    | 'skill_spin'
    | 'skill_orb'
    | 'skill_roar'
    | 'skill_heal'
    | 'metin_break'
    | 'level_up'
    | 'hit';
  x: number;
  z: number;
  color: string;
  radius?: number;
  targetX?: number;
  targetZ?: number;
  damage?: number;
  isCrit?: boolean;
  targetId?: string;
}

export interface RoomSnapshot {
  tick: number;
  mapId: MapId;
  pvpMode: RoomPvpMode;
  players: NetPlayerState[];
  mobs: NetMobState[];
  drops: NetDropItem[];
  effects: NetEffectEvent[];
}

export interface JoinProfilePayload {
  name: string;
  classId: ClassId;
  empire: EmpireId;
  level: number;
  maxHp: number;
  maxSp: number;
  weaponPlus: number;
  armorPlus: number;
  atk: number;
  def: number;
  critChance: number;
}

export type NetPacket =
  | { type: 'join'; profile: JoinProfilePayload; password?: string }
  | {
      type: 'welcome';
      playerId: string;
      roomName: string;
      mapId: MapId;
      pvpMode: RoomPvpMode;
      hostId: string;
      snapshot: RoomSnapshot;
    }
  | { type: 'auth_error'; reason: string }
  | {
      type: 'move_state';
      x: number;
      z: number;
      yaw: number;
      anim: AnimState;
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
  | { type: 'attack_req'; targetId: string | null; yaw: number; x: number; z: number }
  | { type: 'skill_req'; slot: 1 | 2 | 3 | 4; targetId: string | null; yaw: number; x: number; z: number }
  | { type: 'pickup_req'; dropId?: string }
  | { type: 'respawn_req' }
  | { type: 'snapshot'; data: RoomSnapshot }
  | {
      type: 'reward';
      targetPlayerId: string;
      exp: number;
      yang: number;
      redPotions?: number;
      bluePotions?: number;
      itemId?: string;
      itemPlus?: number;
      killInc?: boolean;
      metinInc?: boolean;
    }
  | {
      type: 'damage_taken';
      targetPlayerId: string;
      damage: number;
      attackerName: string;
      isCrit?: boolean;
      knockX?: number;
      knockZ?: number;
    }
  | { type: 'heal_grant'; targetPlayerId: string; hp: number; sp: number; fromName: string }
  | { type: 'chat'; author: string; empire: EmpireId; text: string; kind?: 'room' | 'system' }
  | { type: 'admin_cmd'; cmd: 'kick' | 'pvp_mode' | 'spawn_metin' | 'heal_all' | 'change_map'; targetId?: string; value?: string }
  | { type: 'host_migrate'; newHostId: string; roomCode: string; roomName: string; mapId: MapId; pvpMode: RoomPvpMode }
  | { type: 'ping'; ts: number; lastRtt?: number }
  | { type: 'pong'; ts: number };
