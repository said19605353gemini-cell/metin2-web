import { ClassId, EmpireId, InventoryItem, MapId, MobKind, RoomPvpMode } from '../types';

export interface ClassMeta {
  id: ClassId;
  name: string;
  title: string;
  color: string;
  accentHex: number;
  baseHp: number;
  baseSp: number;
  baseAtk: number;
  baseDef: number;
  moveSpeed: number;
  attackRange: number;
  skills: SkillMeta[];
}

export interface SkillMeta {
  slot: 1 | 2 | 3 | 4;
  name: string;
  desc: string;
  spCost: number;
  cooldownMs: number;
  kind: 'buff' | 'aoe' | 'cone' | 'ranged' | 'heal';
  multiplier: number;
  range: number;
  color: string;
}

export const CLASSES: Record<ClassId, ClassMeta> = {
  warrior: {
    id: 'warrior',
    name: 'Savaşçı',
    title: 'Bedensel / Kılıç Ustası',
    color: '#ef4444',
    accentHex: 0xef4444,
    baseHp: 900,
    baseSp: 280,
    baseAtk: 58,
    baseDef: 24,
    moveSpeed: 9.2,
    attackRange: 3.4,
    skills: [
      {
        slot: 1,
        name: 'Hava Kılıcı',
        desc: '18 sn boyunca saldırı gücünü %40 artırır ve kılıcı alevlendirir.',
        spCost: 35,
        cooldownMs: 14000,
        kind: 'buff',
        multiplier: 1.4,
        range: 0,
        color: '#f59e0b'
      },
      {
        slot: 2,
        name: 'Kılıç Çevirme',
        desc: 'Etrafındaki tüm düşmanlara dönerek alan hasarı verir.',
        spCost: 45,
        cooldownMs: 7000,
        kind: 'aoe',
        multiplier: 2.1,
        range: 5.5,
        color: '#ef4444'
      },
      {
        slot: 3,
        name: 'Üç Yönlü Kesme',
        desc: 'Öndeki hedefe 3 katlı seri kılıç darbesi indirir.',
        spCost: 40,
        cooldownMs: 6000,
        kind: 'cone',
        multiplier: 2.35,
        range: 4.5,
        color: '#fb7185'
      },
      {
        slot: 4,
        name: 'Hamle',
        desc: 'Hedefe hızla atılıp sarsıcı şok dalgası vurur.',
        spCost: 30,
        cooldownMs: 5500,
        kind: 'ranged',
        multiplier: 1.85,
        range: 9.0,
        color: '#f97316'
      }
    ]
  },
  assassin: {
    id: 'assassin',
    name: 'Ninja',
    title: 'Bıçakçı / Gölge Suikastçısı',
    color: '#22c55e',
    accentHex: 0x22c55e,
    baseHp: 760,
    baseSp: 320,
    baseAtk: 64,
    baseDef: 19,
    moveSpeed: 10.6,
    attackRange: 3.1,
    skills: [
      {
        slot: 1,
        name: 'Suikast',
        desc: 'Gölgeden yüksek kritik şanslı ölümcül darbe vurur.',
        spCost: 40,
        cooldownMs: 6500,
        kind: 'cone',
        multiplier: 2.65,
        range: 4.2,
        color: '#22c55e'
      },
      {
        slot: 2,
        name: 'Bıçak Çevirme',
        desc: 'Çevredeki düşmanlara seri hançer kasırgası savurur.',
        spCost: 42,
        cooldownMs: 6500,
        kind: 'aoe',
        multiplier: 2.05,
        range: 5.2,
        color: '#10b981'
      },
      {
        slot: 3,
        name: 'Zehirli Bulut',
        desc: 'Uzak noktaya zehirli sis atarak alan hasarı verir.',
        spCost: 38,
        cooldownMs: 7500,
        kind: 'ranged',
        multiplier: 1.95,
        range: 12.0,
        color: '#84cc16'
      },
      {
        slot: 4,
        name: 'Hızlı Adım',
        desc: '15 sn çeviklik ve kritik oranını güçlendirir.',
        spCost: 30,
        cooldownMs: 13000,
        kind: 'buff',
        multiplier: 1.35,
        range: 0,
        color: '#4ade80'
      }
    ]
  },
  sura: {
    id: 'sura',
    name: 'Sura',
    title: 'Karabüyü / Büyülü Silah',
    color: '#a855f7',
    accentHex: 0xa855f7,
    baseHp: 820,
    baseSp: 420,
    baseAtk: 60,
    baseDef: 22,
    moveSpeed: 9.4,
    attackRange: 3.4,
    skills: [
      {
        slot: 1,
        name: 'Büyülü Keskinlik',
        desc: '18 sn karanlık kılıç büyüsü ile saldırı gücünü artırır.',
        spCost: 42,
        cooldownMs: 14000,
        kind: 'buff',
        multiplier: 1.45,
        range: 0,
        color: '#c084fc'
      },
      {
        slot: 2,
        name: 'Ateş Hayaleti',
        desc: 'Etrafında mor-alev patlaması oluşturup alan hasarı verir.',
        spCost: 48,
        cooldownMs: 7000,
        kind: 'aoe',
        multiplier: 2.2,
        range: 5.8,
        color: '#a855f7'
      },
      {
        slot: 3,
        name: 'Karanlık Küre',
        desc: 'Uzak hedefe yıkıcı karanlık enerji küresi fırlatır.',
        spCost: 52,
        cooldownMs: 6500,
        kind: 'ranged',
        multiplier: 2.5,
        range: 13.5,
        color: '#7e22ce'
      },
      {
        slot: 4,
        name: 'Parmak Darbesi',
        desc: 'Önündeki rakibe delici gölge darbesi indirir.',
        spCost: 35,
        cooldownMs: 5500,
        kind: 'cone',
        multiplier: 2.25,
        range: 4.5,
        color: '#e879f9'
      }
    ]
  },
  shaman: {
    id: 'shaman',
    name: 'Şaman',
    title: 'Ejderha Gücü / İyileştirme',
    color: '#38bdf8',
    accentHex: 0x38bdf8,
    baseHp: 780,
    baseSp: 480,
    baseAtk: 56,
    baseDef: 20,
    moveSpeed: 9.5,
    attackRange: 6.5,
    skills: [
      {
        slot: 1,
        name: 'Ejderha Yardımı',
        desc: '18 sn ejderha kutsaması ile gücü artırır ve can yeniler.',
        spCost: 45,
        cooldownMs: 14000,
        kind: 'buff',
        multiplier: 1.38,
        range: 0,
        color: '#fbbf24'
      },
      {
        slot: 2,
        name: 'Ejderha Kükremesi',
        desc: 'Geniş alanda ejderha ateşi halkası patlatır.',
        spCost: 55,
        cooldownMs: 7500,
        kind: 'aoe',
        multiplier: 2.3,
        range: 6.5,
        color: '#f59e0b'
      },
      {
        slot: 3,
        name: 'Uçan Tılsım',
        desc: 'Uzak hedefe kutsal tılsım ışını gönderir.',
        spCost: 35,
        cooldownMs: 4500,
        kind: 'ranged',
        multiplier: 2.05,
        range: 14.5,
        color: '#38bdf8'
      },
      {
        slot: 4,
        name: 'İyileştirme',
        desc: 'Kendini ve yakındaki dost oyuncuları iyileştirir.',
        spCost: 50,
        cooldownMs: 8500,
        kind: 'heal',
        multiplier: 1.5,
        range: 9.0,
        color: '#34d399'
      }
    ]
  }
};

export const EMPIRES: Record<EmpireId, { id: EmpireId; name: string; tag: string; color: string; spawnX: number; spawnZ: number }> = {
  shinsoo: { id: 'shinsoo', name: 'Shinsoo (Kırmızı)', tag: 'Kırmızı', color: '#ef4444', spawnX: -18, spawnZ: 18 },
  chunjo: { id: 'chunjo', name: 'Chunjo (Sarı)', tag: 'Sarı', color: '#eab308', spawnX: 0, spawnZ: 22 },
  jinno: { id: 'jinno', name: 'Jinno (Mavi)', tag: 'Mavi', color: '#3b82f6', spawnX: 18, spawnZ: 18 }
};

export const MAPS: Record<
  MapId,
  { id: MapId; name: string; subtitle: string; groundTexture: string; stoneTexture: string; skyColor: number; fogColor: number; size: number }
> = {
  jinno_village: {
    id: 'jinno_village',
    name: '1. Köy (Pyungmoo)',
    subtitle: 'Oyuncu Meydanı, Düello ve Sohbet (Hayvan/Metin Yok)',
    groundTexture: './assets/terrain/grass.png',
    stoneTexture: './assets/terrain/tile.png',
    skyColor: 0x1d2b3a,
    fogColor: 0x203142,
    size: 150
  },
  valley: {
    id: 'valley',
    name: 'Seungryong Vadisi',
    subtitle: 'Orklar, Karanlık Metin taşları ve yüksek EXP',
    groundTexture: './assets/terrain/field.png',
    stoneTexture: './assets/terrain/stone.png',
    skyColor: 0x161d24,
    fogColor: 0x1b242c,
    size: 150
  },
  arena: {
    id: 'arena',
    name: 'Krallık Düello Arenası',
    subtitle: 'PvP arenası ve Kıskançlık Metini boss alanı',
    groundTexture: './assets/terrain/sand.png',
    stoneTexture: './assets/terrain/stone.png',
    skyColor: 0x24161a,
    fogColor: 0x2a1a1f,
    size: 130
  }
};

export const PVP_MODES: Record<RoomPvpMode, { id: RoomPvpMode; label: string }> = {
  peace: { id: 'peace', label: 'Barış (PvM)' },
  empire: { id: 'empire', label: 'Krallık Savaşı' },
  free: { id: 'free', label: 'Serbest (PvP)' }
};

export interface MobTemplate {
  kind: MobKind;
  name: string;
  level: number;
  maxHp: number;
  atk: number;
  exp: number;
  yangMin: number;
  yangMax: number;
  speed: number;
  aggroRange: number;
  isMetin: boolean;
  isBoss: boolean;
  color: number;
  scale: number;
}

export const MOB_TEMPLATES: Record<MobKind, MobTemplate> = {
  wild_dog: {
    kind: 'wild_dog',
    name: 'Yabani Köpek',
    level: 1,
    maxHp: 220,
    atk: 14,
    exp: 42,
    yangMin: 35,
    yangMax: 90,
    speed: 4.5,
    aggroRange: 10,
    isMetin: false,
    isBoss: false,
    color: 0xa16207,
    scale: 1.0
  },
  hungry_wolf: {
    kind: 'hungry_wolf',
    name: 'Aç Kurt',
    level: 4,
    maxHp: 340,
    atk: 22,
    exp: 68,
    yangMin: 60,
    yangMax: 140,
    speed: 5.1,
    aggroRange: 11,
    isMetin: false,
    isBoss: false,
    color: 0x64748b,
    scale: 1.1
  },
  alpha_wolf: {
    kind: 'alpha_wolf',
    name: 'Mavi Alfa Kurt',
    level: 8,
    maxHp: 520,
    atk: 34,
    exp: 115,
    yangMin: 110,
    yangMax: 240,
    speed: 5.6,
    aggroRange: 12,
    isMetin: false,
    isBoss: false,
    color: 0x3b82f6,
    scale: 1.25
  },
  savage_archer: {
    kind: 'savage_archer',
    name: 'Vahşi Okçu',
    level: 14,
    maxHp: 780,
    atk: 46,
    exp: 185,
    yangMin: 180,
    yangMax: 360,
    speed: 4.8,
    aggroRange: 14,
    isMetin: false,
    isBoss: false,
    color: 0xbe123c,
    scale: 1.15
  },
  black_orc: {
    kind: 'black_orc',
    name: 'Siyah Ork',
    level: 22,
    maxHp: 1350,
    atk: 66,
    exp: 310,
    yangMin: 300,
    yangMax: 620,
    speed: 4.7,
    aggroRange: 13,
    isMetin: false,
    isBoss: false,
    color: 0x15803d,
    scale: 1.55
  },
  orc_chief: {
    kind: 'orc_chief',
    name: 'Ork Reisi (BOSS)',
    level: 35,
    maxHp: 3800,
    atk: 110,
    exp: 950,
    yangMin: 1200,
    yangMax: 2500,
    speed: 5.0,
    aggroRange: 16,
    isMetin: false,
    isBoss: true,
    color: 0x991b1b,
    scale: 2.1
  },
  metin_battle: {
    kind: 'metin_battle',
    name: 'Savaş Metini (Lv.15)',
    level: 15,
    maxHp: 2200,
    atk: 0,
    exp: 460,
    yangMin: 550,
    yangMax: 1100,
    speed: 0,
    aggroRange: 0,
    isMetin: true,
    isBoss: false,
    color: 0xdc2626,
    scale: 1.6
  },
  metin_darkness: {
    kind: 'metin_darkness',
    name: 'Karanlık Metin (Lv.30)',
    level: 30,
    maxHp: 4200,
    atk: 0,
    exp: 880,
    yangMin: 1000,
    yangMax: 2100,
    speed: 0,
    aggroRange: 0,
    isMetin: true,
    isBoss: true,
    color: 0x7e22ce,
    scale: 1.9
  },
  metin_jealousy: {
    kind: 'metin_jealousy',
    name: 'Kıskançlık Metini (Lv.45)',
    level: 45,
    maxHp: 6400,
    atk: 0,
    exp: 1450,
    yangMin: 1800,
    yangMax: 3500,
    speed: 0,
    aggroRange: 0,
    isMetin: true,
    isBoss: true,
    color: 0xeab308,
    scale: 2.1
  }
};

export interface GearCatalogEntry {
  itemId: string;
  name: string;
  slotType: 'weapon' | 'armor' | 'helmet';
  atkBonus: number;
  defBonus: number;
  hpBonus: number;
}

export const GEAR_CATALOG: Record<string, GearCatalogEntry> = {
  sword_basic: { itemId: 'sword_basic', name: 'Geniş Kılıç', slotType: 'weapon', atkBonus: 18, defBonus: 0, hpBonus: 0 },
  sword_fullmoon: { itemId: 'sword_fullmoon', name: 'Dolunay Kılıcı', slotType: 'weapon', atkBonus: 36, defBonus: 0, hpBonus: 50 },
  sword_rib: { itemId: 'sword_rib', name: 'Kırmızı Demir Pala', slotType: 'weapon', atkBonus: 48, defBonus: 2, hpBonus: 80 },
  sword_fairy: { itemId: 'sword_fairy', name: 'Su Perisi Kılıcı', slotType: 'weapon', atkBonus: 62, defBonus: 4, hpBonus: 120 },
  armor_monk: { itemId: 'armor_monk', name: 'Keşiş Plaka Zırh', slotType: 'armor', atkBonus: 0, defBonus: 14, hpBonus: 110 },
  armor_dragon: { itemId: 'armor_dragon', name: 'Ejderha Tanrısı Zırhı', slotType: 'armor', atkBonus: 4, defBonus: 26, hpBonus: 240 },
  armor_steel: { itemId: 'armor_steel', name: 'Siyah Çelik Zırh', slotType: 'armor', atkBonus: 8, defBonus: 42, hpBonus: 420 },
  helmet_iron: { itemId: 'helmet_iron', name: 'Demir Kask', slotType: 'helmet', atkBonus: 0, defBonus: 10, hpBonus: 70 },
  helmet_ghost: { itemId: 'helmet_ghost', name: 'Hayalet Maske Başlık', slotType: 'helmet', atkBonus: 4, defBonus: 18, hpBonus: 160 }
};

export function createStarterInventory(): InventoryItem[] {
  return [
    {
      uid: 'starter_wpn',
      itemId: 'sword_basic',
      name: GEAR_CATALOG.sword_basic.name,
      slotType: 'weapon',
      plus: 2,
      atkBonus: GEAR_CATALOG.sword_basic.atkBonus,
      defBonus: 0,
      hpBonus: 0,
      equipped: true
    },
    {
      uid: 'starter_arm',
      itemId: 'armor_monk',
      name: GEAR_CATALOG.armor_monk.name,
      slotType: 'armor',
      plus: 1,
      atkBonus: 0,
      defBonus: GEAR_CATALOG.armor_monk.defBonus,
      hpBonus: GEAR_CATALOG.armor_monk.hpBonus,
      equipped: true
    }
  ];
}

export function calcItemEffectiveBonuses(item: InventoryItem): { atk: number; def: number; hp: number } {
  const mult = 1 + item.plus * 0.16;
  return {
    atk: Math.round(item.atkBonus * mult),
    def: Math.round(item.defBonus * mult),
    hp: Math.round(item.hpBonus * mult)
  };
}

export function calcNextExp(level: number): number {
  return Math.round(120 * Math.pow(level, 1.55));
}

export function computeDerivedStats(profile: {
  classId: ClassId;
  level: number;
  stats: { vit: number; int: number; str: number; dex: number };
  inventory: InventoryItem[];
}): { maxHp: number; maxSp: number; atk: number; def: number; critChance: number; weaponPlus: number; armorPlus: number } {
  const meta = CLASSES[profile.classId];
  let eqAtk = 0;
  let eqDef = 0;
  let eqHp = 0;
  let weaponPlus = 0;
  let armorPlus = 0;

  for (const item of profile.inventory) {
    if (!item.equipped) continue;
    const b = calcItemEffectiveBonuses(item);
    eqAtk += b.atk;
    eqDef += b.def;
    eqHp += b.hp;
    if (item.slotType === 'weapon') weaponPlus = item.plus;
    if (item.slotType === 'armor') armorPlus = item.plus;
  }

  const maxHp = meta.baseHp + (profile.level - 1) * 95 + profile.stats.vit * 24 + eqHp;
  const maxSp = meta.baseSp + (profile.level - 1) * 28 + profile.stats.int * 18;
  const atk = meta.baseAtk + (profile.level - 1) * 7 + profile.stats.str * 3 + (profile.classId === 'shaman' || profile.classId === 'sura' ? profile.stats.int * 2 : 0) + eqAtk;
  const def = meta.baseDef + (profile.level - 1) * 3 + Math.floor(profile.stats.vit * 1.1) + eqDef;
  const critChance = Math.min(0.45, 0.08 + profile.stats.dex * 0.008);

  return { maxHp, maxSp, atk, def, critChance, weaponPlus, armorPlus };
}
