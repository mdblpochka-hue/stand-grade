import express from 'express'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { STANDOFFCRAFT_META, STANDOFFCRAFT_SKINS } from './server-data/standoffcraft.js'
import { buildCs2Cases } from './src/cs2/cases.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// Локально читаем .env (на Render переменные приходят из Environment).
// Формат простой KEY=VALUE, без внешних зависимостей.
function loadDotEnv() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, '.env'), 'utf8')
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eq = trimmed.indexOf('=')
      if (eq === -1) continue
      const key = trimmed.slice(0, eq).trim()
      if (!key || key in process.env) continue
      let value = trimmed.slice(eq + 1).trim()
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1)
      }
      process.env[key] = value
    }
  } catch {
    /* .env отсутствует — это нормально */
  }
}

loadDotEnv()

const PORT = Number(process.env.PORT || 3001)
// На хостинге путь к данным задаётся через DATA_DIR (например, диск Render).
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, 'data')
const DB_PATH = path.join(DATA_DIR, 'store.json')
const CS2_DB_PATH = path.join(DATA_DIR, 'store-cs2.json')
const CS2_CATALOG_PATH = path.join(__dirname, 'public', 'cs2', 'catalog.json')
const SECRET_PATH = path.join(DATA_DIR, 'session.secret')

// Необязательная внешняя БД. На бесплатном Render файловая система
// эфемерная, поэтому для сохранения данных между деплоями нужен Postgres
// (например, бесплатный Neon/Supabase). Без DATABASE_URL работает JSON-файл.
const DATABASE_URL = String(process.env.DATABASE_URL || '').trim()
const dbPool = DATABASE_URL
  ? new pg.Pool({
      connectionString: DATABASE_URL,
      ssl: /localhost|127\.0\.0\.1/i.test(DATABASE_URL) ? false : { rejectUnauthorized: false },
      max: 4,
    })
  : null

// Папка данных может отсутствовать на чистом хостинге — создаём заранее.
fs.mkdirSync(DATA_DIR, { recursive: true })

// Пароли демо-аккаунтов можно переопределить переменными окружения.
const PLAYER_PASSWORD = process.env.PLAYER_PASSWORD || 'player'
const OWNER_PASSWORD = process.env.OWNER_PASSWORD || 'owner12'
const OWNER_PASSWORD_RESET = String(process.env.OWNER_PASSWORD_RESET || '').trim()
const OWNER_START_BALANCE = Number(process.env.OWNER_START_BALANCE || 500000)
// Скрытый admin удалён. Вернуть его можно флагом ENABLE_ADMIN_ACCOUNT=true,
// но только с явно заданным длинным паролем (без пароля по умолчанию).
const ENABLE_ADMIN_ACCOUNT = /^(1|true|yes)$/i.test(
  String(process.env.ENABLE_ADMIN_ACCOUNT || ''),
)
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || '').trim()
const ADMIN_ACCOUNT_ENABLED = ENABLE_ADMIN_ACCOUNT && ADMIN_PASSWORD.length >= 8
const ADMIN_START_BALANCE = Number(process.env.ADMIN_START_BALANCE || 100000)
// Регистрация: стартовый баланс и лимит аккаунтов на одного человека.
const REGISTER_START_BALANCE = Number(process.env.REGISTER_START_BALANCE || 100)
const CS2_START_BALANCE = Number(process.env.CS2_START_BALANCE || 10000)
const CS2_OWNER_START_BALANCE = Number(process.env.CS2_OWNER_START_BALANCE || 1000000)
const CS2_ADMIN_START_BALANCE = Number(process.env.CS2_ADMIN_START_BALANCE || 250000)
const CS2_GLYPH_BANK_START = Math.max(
  0,
  Number(process.env.CS2_GLYPH_BANK_START) || 1000000,
)
const MAX_ACCOUNTS_PER_PERSON = Number(process.env.MAX_ACCOUNTS_PER_PERSON || 2)
const DEVICE_COOKIE = 'sg_device'
const DEVICE_COOKIE_MAX_AGE = 365 * 24 * 60 * 60
const UPGRADE_EDGE = 0.9
const UPGRADE_MIN_CHANCE = 1
const UPGRADE_MAX_PRICE_RATIO = 100
const COMPENSATION_MIN = 0.05
const COMPENSATION_MAX = 0.1
const UPGRADE_MAX_ITEMS = 7
const PROMO_MAX_AMOUNT = 1000000
const PROMO_MAX_USES = 100000
const PROMO_MAX_GUARANTEED_UPGRADES = 100
const GUARANTEED_UPGRADE_CAP = 1000
const PROMO_MAX_PERCENT = 100
const DAILY_LIMIT = 15000
const MAX_DEPOSIT = 10000000
const FREE_CASE_COOLDOWN_MS = 24 * 60 * 60 * 1000
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
// Пароли: scrypt с индивидуальной солью. Старые хэши (без passwordParams)
// проверяются на параметрах по умолчанию и прозрачно перехешируются при входе.
const SCRYPT_LEGACY_PARAMS = { N: 16384, r: 8, p: 1 }
const SCRYPT_PARAMS = { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }
const LOGIN_LOG_LIMIT = 20
const GLOBAL_LOGIN_LOG_LIMIT = 200
const KNOWN_IP_LIMIT = 20
// CORS по умолчанию только same-origin. Для отдельного фронтенда:
// ALLOWED_ORIGINS=https://example.com,https://www.example.com
const ALLOWED_ORIGINS = new Set(
  String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((value) => value.trim().replace(/\/$/, ''))
    .filter(Boolean),
)
// HTTPS: в production за прокси (Render) принудительно; можно переопределить FORCE_HTTPS=true|false.
const FORCE_HTTPS = process.env.FORCE_HTTPS
  ? /^(1|true|yes)$/i.test(String(process.env.FORCE_HTTPS))
  : process.env.NODE_ENV === 'production'
const PRESENCE_TTL_MS = 60 * 1000
const HISTORY_LIMIT = 80
const MAX_OPEN_COUNT = 10
const PITY_MAX_DRY = 100
const PITY_STEP = 0.01
const CRAFT_MIN_ITEMS = 3
const CRAFT_MAX_ITEMS = 10
const CRAFT_PROFIT_CHANCE = 1 / 3
const BATTLE_ROUND_OPTIONS = [1, 3, 5]
const UPGRADE_BATTLE_PLAYERS = [2, 3, 4]
// Шанс успешного апгрейда (по умолчанию 80%); можно переопределить для тестов/тюнинга.
const UPGRADE_BATTLE_CHANCE = Math.max(
  1,
  Math.min(100, Number(process.env.UPGRADE_BATTLE_CHANCE) || 80),
)
// Апгрейды идут до первого провала; лимит — только страховка от бесконечного цикла.
const UPGRADE_BATTLE_MAX_ATTEMPTS = 100
const UPGRADE_BATTLE_VALUE_MULTIPLIER = 1.05
// Глифы: 5 перекрутов дропа и апгрейды x2/x3/x5/x10.
const GLYPH_REROLLS = 5
const GLYPH_UPGRADE_MULTIPLIERS = [2, 3, 5, 10]
const GLYPH_OPEN_COUNTS = [1, 2, 3, 5, 10]
const GLYPH_TARGET_RTP = Math.min(
  0.99,
  Math.max(0.1, Number(process.env.GLYPH_TARGET_RTP) || 0.85),
)
const GLYPH_MIN_RATIO = 0.15
const GLYPH_MAX_RATIO = 20
const GLYPH_BANK_START = Math.max(
  0,
  Number(process.env.GLYPH_BANK_START) || 10000,
)
const GLYPH_UPGRADE_EDGE = 0.9
// Заявки: голда сверх дневного лимита и история заявок.
const MAX_GOLD_REQUEST = Math.max(1000, Number(process.env.MAX_GOLD_REQUEST) || 100000)
const APPLICATION_HISTORY_LIMIT = 500
// Anti-DDoS: корреляция действий аккаунта с нескольких IP и блокировка IP.
const SECURITY_WINDOW_MS =
  Math.max(1, Number(process.env.SECURITY_WINDOW_MINUTES) || 10) * 60 * 1000
const SECURITY_ACCOUNT_IP_LIMIT = Math.max(
  3,
  Number(process.env.SECURITY_ACCOUNT_IP_LIMIT) || 4,
)
const SECURITY_IP_VIOLATION_LIMIT = Math.max(
  10,
  Number(process.env.SECURITY_IP_VIOLATION_LIMIT) || 25,
)
const SECURITY_IP_BLOCK_MS =
  Math.max(1, Number(process.env.SECURITY_IP_BLOCK_MINUTES) || 30) * 60 * 1000
const SECURITY_VIOLATION_WINDOW_MS = 5 * 60 * 1000
const SECURITY_SENSITIVE_PATHS = new Set([
  '/api/open-case',
  '/api/open-glyph',
  '/api/glyph/reroll',
  '/api/glyph/collect',
  '/api/glyph/sell',
  '/api/glyph/upgrade',
  '/api/upgrade',
  '/api/upgrade-many',
  '/api/craft',
  '/api/case-battle',
  '/api/buy-skin',
  '/api/sell-skin',
  '/api/sell-many',
  '/api/deposit',
  '/api/promos',
  '/api/promos/activate',
  '/api/applications',
  '/api/account/password',
  '/api/winter-event/spin',
  '/api/winter-event/claim',
])
const RESERVED_USERNAMES = new Set(['player', 'admin', 'owner'])
// Демо-аккаунт player выключен по умолчанию. Включается только явно.
const ENABLE_PLAYER_DEMO = /^(1|true|yes)$/i.test(
  String(process.env.ENABLE_PLAYER_DEMO || ''),
)
// Rate limit: не больше N операций в минуту с одного IP.
const RATE_LIMIT_API_PER_MIN = Math.max(30, Number(process.env.RATE_LIMIT_API_PER_MIN) || 180)
const RATE_LIMIT_AUTH_PER_MIN = Math.max(3, Number(process.env.RATE_LIMIT_AUTH_PER_MIN) || 10)
const RATE_LIMIT_REGISTER_PER_MIN = Math.max(
  2,
  Number(process.env.RATE_LIMIT_REGISTER_PER_MIN) || 5,
)
const RATE_LIMIT_ACTION_PER_MIN = Math.max(
  10,
  Number(process.env.RATE_LIMIT_ACTION_PER_MIN) || 60,
)
const BATTLE_NAMES = [
  'xKira',
  'NoScope',
  'M9Dream',
  'Ghostik',
  'AWPulse',
  'Rusty',
  'S1mpleFan',
  'ToxicWave',
  'NekoAim',
  'Vortex',
  'LilBomzh',
  'Frosty',
]
const STAND_RARITY_ORDER = ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Arcane', 'Nameless']
const CS2_RARITY_ORDER = [
  'Consumer Grade',
  'Industrial Grade',
  'Mil-Spec Grade',
  'Restricted',
  'Classified',
  'Covert',
  'Extraordinary',
  'Contraband',
]
let RARITY_ORDER = STAND_RARITY_ORDER

fs.mkdirSync(DATA_DIR, { recursive: true })

/* ------------------------------------------------------------------ */
/*  Skin catalog                                                       */
/* ------------------------------------------------------------------ */

/*
 * Старый демо-каталог оставлен только для совместимости с уже выданными
 * предметами. В кейсах, магазине и апгрейде используется реальный каталог
 * StandoffCraft (см. server-data/standoffcraft.js).
 */
const LEGACY_SKINS = [
  // Common
  { id: 'g22-pixel-camo', name: 'G22 Pixel Camouflage', weapon: 'G22', rarity: 'Common', price: 0.2 },
  { id: 'p350-savannah', name: 'P350 Savannah', weapon: 'P350', rarity: 'Common', price: 0.3 },
  { id: 'ump45-pixel', name: 'UMP45 Pixel', weapon: 'UMP45', rarity: 'Common', price: 0.45 },
  { id: 'mp7-offroad', name: 'MP7 Offroad', weapon: 'MP7', rarity: 'Common', price: 0.7 },

  // Uncommon
  { id: 'famas-beagle', name: 'FAMAS Beagle', weapon: 'FAMAS', rarity: 'Uncommon', price: 1.5 },
  { id: 'usp-line', name: 'USP Line', weapon: 'USP', rarity: 'Uncommon', price: 3 },
  { id: 'akr-tiger', name: 'AKR Tiger', weapon: 'AKR', rarity: 'Uncommon', price: 3.8 },
  { id: 'm4-predator', name: 'M4 Predator', weapon: 'M4', rarity: 'Uncommon', price: 5 },
  {
    id: 'deagle-captain-morgan',
    name: 'Desert Eagle Captain Morgan',
    weapon: 'Desert Eagle',
    rarity: 'Uncommon',
    price: 6,
  },

  // Rare
  { id: 'p90-radiation', name: 'P90 Radiation', weapon: 'P90', rarity: 'Rare', price: 15 },
  { id: 'ump45-cyberpunk', name: 'UMP45 Cyberpunk', weapon: 'UMP45', rarity: 'Rare', price: 18 },
  { id: 'mp7-arcade', name: 'MP7 Arcade', weapon: 'MP7', rarity: 'Rare', price: 25 },
  { id: 'm4-pro', name: 'M4 Pro', weapon: 'M4', rarity: 'Rare', price: 40 },
  { id: 'awm-phoenix', name: 'AWM Phoenix', weapon: 'AWM', rarity: 'Rare', price: 55 },

  // Epic
  { id: 'usp-stone-cold', name: 'USP Stone Cold', weapon: 'USP', rarity: 'Epic', price: 70 },
  { id: 'akr12-railgun', name: 'AKR12 Railgun', weapon: 'AKR12', rarity: 'Epic', price: 95 },
  { id: 'm4a1-bubblegum', name: 'M4A1 Bubblegum', weapon: 'M4A1', rarity: 'Epic', price: 140 },
  { id: 'p90-ghoul', name: 'P90 Ghoul', weapon: 'P90', rarity: 'Epic', price: 210 },
  {
    id: 'deagle-dragon-glass',
    name: 'Desert Eagle Dragon Glass',
    weapon: 'Desert Eagle',
    rarity: 'Epic',
    price: 290,
  },
  { id: 'm4-grand-prix', name: 'M4 Grand Prix', weapon: 'M4', rarity: 'Epic', price: 350 },
  { id: 'g22-frost-wyrm', name: 'G22 Frost Wyrm', weapon: 'G22', rarity: 'Epic', price: 400 },

  // Legendary
  { id: 'akr-necromancer', name: 'AKR Necromancer', weapon: 'AKR', rarity: 'Legendary', price: 520 },
  { id: 'awm-sport', name: 'AWM Sport', weapon: 'AWM', rarity: 'Legendary', price: 750 },
  { id: 'm4-samurai', name: 'M4 Samurai', weapon: 'M4', rarity: 'Legendary', price: 1050 },
  { id: 'akr-carbon', name: 'AKR Carbon', weapon: 'AKR', rarity: 'Legendary', price: 1250 },
  { id: 'scorpion-starfall', name: 'Scorpion Starfall', weapon: 'Scorpion', rarity: 'Legendary', price: 1450 },
  { id: 'ump45-beast', name: 'UMP45 Beast', weapon: 'UMP45', rarity: 'Legendary', price: 1600 },
  { id: 'g22-nest', name: 'G22 Nest', weapon: 'G22', rarity: 'Legendary', price: 2000 },
  { id: 'flip-dragon-glass', name: 'Flip Dragon Glass', weapon: 'Flip', rarity: 'Legendary', price: 2000 },
  { id: 'kunai-poison', name: 'Kunai Poison', weapon: 'Kunai', rarity: 'Legendary', price: 2650 },
  { id: 'akr-dragon', name: 'AKR Dragon', weapon: 'AKR', rarity: 'Legendary', price: 2800 },
  { id: 'mantis-poison', name: 'Mantis Poison', weapon: 'Mantis', rarity: 'Legendary', price: 2850 },

  // Arcane
  { id: 'm4-necromancer', name: 'M4 Necromancer', weapon: 'M4', rarity: 'Arcane', price: 3400 },
  { id: 'gloves-mortal-vane', name: 'Gloves Mortal Vane', weapon: 'Gloves', rarity: 'Arcane', price: 3500 },
  { id: 'awm-genesis', name: 'AWM Genesis', weapon: 'AWM', rarity: 'Arcane', price: 4000 },
  { id: 'gloves-champion', name: 'Gloves Champion', weapon: 'Gloves', rarity: 'Arcane', price: 5000 },
  {
    id: 'butterfly-dragon-glass',
    name: 'Butterfly Dragon Glass',
    weapon: 'Butterfly Knife',
    rarity: 'Arcane',
    price: 6100,
  },
  {
    id: 'karambit-dragon-glass',
    name: 'Karambit Dragon Glass',
    weapon: 'Karambit',
    rarity: 'Arcane',
    price: 7800,
  },
  {
    id: 'm9-bayonet-dragon-glass',
    name: 'M9 Bayonet Dragon Glass',
    weapon: 'M9 Bayonet',
    rarity: 'Arcane',
    price: 9000,
  },
  {
    id: 'm9-bayonet-blue-blood',
    name: 'M9 Bayonet Blue Blood',
    weapon: 'M9 Bayonet',
    rarity: 'Arcane',
    price: 13500,
  },

  // Nameless
  {
    id: 'akr-treasure-hunter',
    name: 'AKR Treasure Hunter',
    weapon: 'AKR',
    rarity: 'Nameless',
    price: 21000,
  },
  {
    id: 'awm-treasure-hunter',
    name: 'AWM Treasure Hunter',
    weapon: 'AWM',
    rarity: 'Nameless',
    price: 112000,
  },
  {
    id: 'm4a1-year-of-the-tiger',
    name: 'M4A1 Year Of The Tiger StatTrack',
    weapon: 'M4A1',
    rarity: 'Nameless',
    price: 132000,
    statTrak: true,
  },
  { id: 'sting-mimicry', name: 'Sting Mimicry', weapon: 'Sting', rarity: 'Nameless', price: 132000 },
  { id: 'karambit-gold', name: 'Karambit Gold', weapon: 'Karambit', rarity: 'Nameless', price: 142000 },

  // Furious / Empire / Frosty Chaos и другие коллекции Standoff 2
  { id: 'g22-pattern', name: 'G22 Pattern', weapon: 'G22', rarity: 'Common', price: 0.25 },
  { id: 'p90-fissure', name: 'P90 Fissure', weapon: 'P90', rarity: 'Common', price: 0.4 },
  { id: 'deagle-winner', name: 'Desert Eagle Winner', weapon: 'Desert Eagle', rarity: 'Uncommon', price: 2.4 },
  { id: 'akr12-mechanic', name: 'AKR12 Mechanic', weapon: 'AKR12', rarity: 'Uncommon', price: 4.4 },
  { id: 'm16-facet', name: 'M16 Facet', weapon: 'M16', rarity: 'Uncommon', price: 5.8 },
  { id: 'ump45-shark', name: 'UMP45 Shark', weapon: 'UMP45', rarity: 'Rare', price: 22 },
  { id: 'deagle-red-dragon', name: 'Desert Eagle Red Dragon', weapon: 'Desert Eagle', rarity: 'Rare', price: 36 },
  { id: 'awm-scratch', name: 'AWM Scratch', weapon: 'AWM', rarity: 'Rare', price: 52 },
  { id: 'p350-oni', name: 'P350 Oni', weapon: 'P350', rarity: 'Rare', price: 28 },
  { id: 'm40-quake', name: 'M40 Quake', weapon: 'M40', rarity: 'Epic', price: 88 },
  { id: 'akr-sport', name: 'AKR Sport', weapon: 'AKR', rarity: 'Epic', price: 165 },
  { id: 'm4a1-kitsune', name: 'M4A1 Kitsune', weapon: 'M4A1', rarity: 'Epic', price: 320 },
  { id: 'usp-chameleon', name: 'USP Chameleon', weapon: 'USP', rarity: 'Epic', price: 390 },
  { id: 'ump45-winged', name: 'UMP45 Winged', weapon: 'UMP45', rarity: 'Legendary', price: 620 },
  { id: 'awm-gear', name: 'AWM Gear', weapon: 'AWM', rarity: 'Legendary', price: 940 },
  { id: 'sm1014-necromancer', name: 'SM1014 Necromancer', weapon: 'SM1014', rarity: 'Legendary', price: 1180 },
  { id: 'scorpion-holiday-frost', name: 'Scorpion Holiday Frost', weapon: 'Scorpion', rarity: 'Legendary', price: 1550 },
  { id: 'm60-steam-beast', name: 'M60 Steam Beast', weapon: 'M60', rarity: 'Legendary', price: 1750 },
  { id: 'deagle-orochi', name: 'Desert Eagle Orochi', weapon: 'Desert Eagle', rarity: 'Legendary', price: 2450 },
  { id: 'p350-forest-spirit', name: 'P350 Forest Spirit', weapon: 'P350', rarity: 'Arcane', price: 3300 },
  { id: 'famas-fury', name: 'FAMAS Fury', weapon: 'FAMAS', rarity: 'Arcane', price: 4400 },
  { id: 'awm-boom', name: 'AWM BOOM', weapon: 'AWM', rarity: 'Arcane', price: 5400 },
  { id: 'gloves-burning-fists', name: 'Gloves Burning Fists', weapon: 'Gloves', rarity: 'Arcane', price: 6600 },
  { id: 'gloves-punk', name: 'Gloves Punk', weapon: 'Gloves', rarity: 'Arcane', price: 8200 },
  { id: 'karambit-snow-camo', name: 'Karambit Snow Camo', weapon: 'Karambit', rarity: 'Arcane', price: 4300 },
  { id: 'dual-daggers-frost-nova', name: 'Dual Daggers Frost Nova', weapon: 'Dual Daggers', rarity: 'Arcane', price: 4800 },
  { id: 'm9-dark-shiver', name: 'M9 Bayonet Dark Shiver', weapon: 'M9 Bayonet', rarity: 'Arcane', price: 5600 },
  { id: 'butterfly-saphira', name: 'Butterfly Saphira', weapon: 'Butterfly Knife', rarity: 'Arcane', price: 7200 },
  { id: 'butterfly-twilight', name: 'Butterfly Twilight', weapon: 'Butterfly Knife', rarity: 'Nameless', price: 26000 },
  { id: 'dual-daggers-harmony', name: 'Dual Daggers Harmony', weapon: 'Dual Daggers', rarity: 'Nameless', price: 30000 },
  { id: 'm9-treasure-hunter', name: 'M9 Bayonet Treasure Hunter', weapon: 'M9 Bayonet', rarity: 'Nameless', price: 38000 },
]

const REAL_SKINS = STANDOFFCRAFT_SKINS
const STAND_SKINS = REAL_SKINS
let SKINS = STAND_SKINS

function normalizeSkinName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-zа-я0-9]+/gi, ' ')
    .trim()
}

const STAND_SKIN_BY_ID = new Map([...LEGACY_SKINS, ...REAL_SKINS].map((skin) => [skin.id, skin]))
let SKIN_BY_ID = STAND_SKIN_BY_ID
const REAL_BY_NAME = new Map(REAL_SKINS.map((skin) => [normalizeSkinName(skin.name), skin]))

// Старые предметы с тем же названием автоматически становятся реальными
// скинами Standoff 2 (с актуальной ценой и иконкой).
const LEGACY_SKIN_MAP = new Map()
for (const legacy of LEGACY_SKINS) {
  const match = REAL_BY_NAME.get(normalizeSkinName(legacy.name))
  if (match) LEGACY_SKIN_MAP.set(legacy.id, match.id)
}

// Старые id из ранних версий демо — переносим инвентарь без потери предметов.
const LEGACY_ID_MAP = {
  'awm-sport-v2': 'awm-sport',
  'usp-genesis': 'usp-stone-cold',
  'deagle-morgan': 'deagle-captain-morgan',
  'akr-worm': 'akr-dragon',
  'p90-samurai': 'p90-ghoul',
  'p350-forest-spirit': 'p350-savannah',
  'fnfal-acid-carbon': 'famas-beagle',
  'm4-tiger': 'm4-predator',
  'g22-desert-camo': 'g22-pixel-camo',
  'p90-jungle': 'p90-radiation',
  'mp7-thorn': 'mp7-offroad',
  'butterfly-legacy': 'butterfly-dragon-glass',
  'gloves-punk': 'gloves-mortal-vane',
  'deagle-orochi': 'deagle-dragon-glass',
}

function resolveSkinId(skinId) {
  const direct = LEGACY_SKIN_MAP.get(skinId) || skinId
  if (SKIN_BY_ID.has(direct)) return direct
  const migrated = LEGACY_ID_MAP[skinId] || LEGACY_ID_MAP[direct]
  const mapped = migrated ? LEGACY_SKIN_MAP.get(migrated) || migrated : null
  return mapped && SKIN_BY_ID.has(mapped) ? mapped : null
}

console.log(
  `StandoffCraft catalog: ${STANDOFFCRAFT_META.catalogSize} items (${STANDOFFCRAFT_META.fetchedAt})`,
)

/* ------------------------------------------------------------------ */
/*  Case configuration & probabilities                                 */
/* ------------------------------------------------------------------ */

function makePool(weights, { maxPrice = Infinity } = {}) {
  const pool = []
  for (const rarity of RARITY_ORDER) {
    const tierWeight = Number(weights[rarity] || 0)
    if (tierWeight <= 0) continue
    const tierSkins = SKINS.filter((skin) => skin.rarity === rarity && skin.price <= maxPrice)
    if (!tierSkins.length) continue
    const factors = tierSkins.map((skin) => 1 / Math.sqrt(Math.max(0.1, skin.price)))
    const factorSum = factors.reduce((sum, value) => sum + value, 0)
    tierSkins.forEach((skin, index) => {
      const weight = Math.max(1, Math.round((tierWeight * factors[index]) / factorSum))
      pool.push([skin.id, weight])
    })
  }
  return pool
}

/* ------------------------------------------------------------------ */
/*  Cases                                                              */
/* ------------------------------------------------------------------ */

/*
 * Прежние тематические кейсы AceDrop. Цены кейсов и их названия остались
 * как были; содержимое строится из реального каталога StandoffCraft по
 * взвешенному распределению вокруг цены кейса.
 */
const RATIO_CENTER = 0.8
const RATIO_SIGMA_LOW = 0.24
const RATIO_SIGMA_HIGH = 0.2

// Рабочие кейсы используют более широкое распределение: в дроп попадает
// заметно больше разных скинов, а не только два предмета вокруг номинала.
const SPREAD_SIGMA_LOW = 0.5
const SPREAD_SIGMA_HIGH = 0.47
// Небольшая равномерная добавка даёт шанс даже далёким предметам каталога.
const SPREAD_FLAT = 0.15
const GOOD_DROP_RATE = 0.001
const GOOD_DROP_DECAY = 2
const MIN_RATIO = 1 / 12
/* Большая шкала нужна, чтобы «пылинки» веса у далёких скинов не превращались
 * в единицу: при грубой шкале десятки дорогих предметов получали вес 1 и
 * раздували RTP дешёвых кейсов выше 100 %. При 1e9 такие хвосты честно
 * округляются до нуля и в пул не попадают, а шансы остаются непрерывными. */
const WEIGHT_SCALE = 1e9

function ratioEntries(casePrice, { center, sigmaLow, sigmaHigh, flat = 0, round = false }) {
  const near = []
  const good = []
  let nearMass = 0
  let goodShape = 0

  for (const skin of SKINS) {
    const ratio = skin.price / casePrice
    if (!Number.isFinite(ratio) || ratio < MIN_RATIO) continue

    if (ratio >= 3) {
      // Форма хвоста: чем дороже предмет относительно кейса, тем реже он выпадает.
      const shape = 1 / Math.pow(ratio, GOOD_DROP_DECAY)
      good.push([skin, shape])
      goodShape += shape
      continue
    }

    const spread = Math.log(Math.max(ratio, 1e-6)) - Math.log(center)
    const sigma = spread < 0 ? sigmaLow : sigmaHigh
    const bell = Math.exp(-(spread * spread) / (2 * sigma * sigma))
    near.push([skin, bell])
    nearMass += bell
  }

  const averageBell = near.length ? nearMass / near.length : 0
  const entries = near.map(([skin, bell]) => [skin, bell + averageBell * flat])
  const nearTotal = entries.reduce((sum, [, weight]) => sum + weight, 0)

  // Нормируем хорошие дропы так, чтобы их суммарный шанс был одинаковым (~0.1 %) в любом кейсе.
  if (good.length > 0 && goodShape > 0 && nearTotal > 0) {
    const scale = (GOOD_DROP_RATE / (1 - GOOD_DROP_RATE)) * (nearTotal / goodShape)
    for (const [skin, shape] of good) entries.push([skin, shape * scale])
  }

  if (!round) return entries
  return entries
    .map(([skin, weight]) => [skin.id, Math.round(weight * WEIGHT_SCALE)])
    .filter(([, weight]) => weight >= 1)
}

function expectedRatio(casePrice, params) {
  const entries = ratioEntries(casePrice, params)
  let total = 0
  let value = 0
  for (const [skin, weight] of entries) {
    total += weight
    value += skin.price * weight
  }
  return total > 0 ? value / total / casePrice : 0
}

function tuneSpreadCenter(casePrice, target) {
  let lo = 0.2
  let hi = 2
  for (let index = 0; index < 48; index += 1) {
    const mid = (lo + hi) / 2
    const ratio = expectedRatio(casePrice, {
      center: mid,
      sigmaLow: SPREAD_SIGMA_LOW,
      sigmaHigh: SPREAD_SIGMA_HIGH,
      flat: SPREAD_FLAT,
    })
    if (ratio < target) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

function makeRatioPool(casePrice) {
  // Сначала считаем прежний RTP кейса, затем подбираем центр широкого
  // распределения так, чтобы экономика кейса не изменилась.
  const target = expectedRatio(casePrice, {
    center: RATIO_CENTER,
    sigmaLow: RATIO_SIGMA_LOW,
    sigmaHigh: RATIO_SIGMA_HIGH,
  })
  const center = tuneSpreadCenter(casePrice, target)
  return ratioEntries(casePrice, {
    center,
    sigmaLow: SPREAD_SIGMA_LOW,
    sigmaHigh: SPREAD_SIGMA_HIGH,
    flat: SPREAD_FLAT,
    round: true,
  })
}

/*
 * Глифы: реже окупаются, но в среднем возвращают больше кейсов.
 * Основная масса дропа — ниже стоимости печати, прибыльные предметы
 * собраны в отдельные полосы (1–3x и тяжёлый хвост 3x+). RTP каждого
 * глифа подгоняется бинарным поиском до GLYPH_TARGET_RTP.
 */
const GLYPH_LOSS_CENTER = 0.58
const GLYPH_LOSS_SIGMA = 0.38
const GLYPH_MID_CENTER = 1.5
const GLYPH_MID_SIGMA = 0.42
const GLYPH_TAIL_DECAY = 1.1
const GLYPH_MID_AMP = 0.04
const GLYPH_TAIL_AMP = 0.02
const GLYPH_POOL_TARGET_RTP = 0.82
const GLYPH_POOL_MIN_RATIO = 1 / 20

function makeGlyphPool(price, skins = SKINS, targetRtp = GLYPH_POOL_TARGET_RTP) {
  const loss = []
  const mid = []
  const tail = []
  let lossMass = 0
  let midMass = 0
  let tailShape = 0

  for (const skin of skins) {
    const ratio = skin.price / price
    if (!Number.isFinite(ratio) || ratio < GLYPH_POOL_MIN_RATIO) continue
    if (ratio < 1) {
      const spread = Math.log(ratio) - Math.log(GLYPH_LOSS_CENTER)
      const bell = Math.exp(
        -(spread * spread) / (2 * GLYPH_LOSS_SIGMA * GLYPH_LOSS_SIGMA),
      )
      loss.push([skin, bell])
      lossMass += bell
    } else if (ratio < 3) {
      const spread = Math.log(ratio) - Math.log(GLYPH_MID_CENTER)
      const bell = Math.exp(
        -(spread * spread) / (2 * GLYPH_MID_SIGMA * GLYPH_MID_SIGMA),
      )
      mid.push([skin, bell])
      midMass += bell
    } else {
      const shape = 1 / Math.pow(ratio, GLYPH_TAIL_DECAY)
      tail.push([skin, shape])
      tailShape += shape
    }
  }

  const lossAvg = lossMass / (loss.length || 1)
  const entries = []
  for (const [skin, bell] of loss) entries.push([skin, bell + lossAvg * 0.015, false])
  const midScale = midMass > 0 ? (GLYPH_MID_AMP * lossMass) / midMass : 0
  for (const [skin, bell] of mid) entries.push([skin, bell * midScale, true])
  const tailScale = tailShape > 0 ? (GLYPH_TAIL_AMP * lossMass) / tailShape : 0
  for (const [skin, shape] of tail) entries.push([skin, shape * tailScale, true])

  const metrics = (boost) => {
    let total = 0
    let ev = 0
    for (const [skin, weight, profit] of entries) {
      const finalWeight = profit ? weight * boost : weight
      total += finalWeight
      ev += skin.price * finalWeight
    }
    return total > 0 ? ev / total / price : 0
  }
  let lo = 0.00001
  let hi = 1000
  for (let index = 0; index < 60; index += 1) {
    const guess = (lo + hi) / 2
    if (metrics(guess) < targetRtp) lo = guess
    else hi = guess
  }
  const boost = (lo + hi) / 2

  return entries
    .map(([skin, weight, profit]) => [
      skin.id,
      Math.round(weight * (profit ? boost : 1) * WEIGHT_SCALE),
    ])
    .filter(([, weight]) => weight >= 1)
}

const CASE_DEFS = [
  {
    id: 'free',
    name: 'Бесплатный кейс',
    subtitle: 'Раз в 24 часа',
    kicker: 'FREE DAILY',
    price: 0,
    accent: '#71ff9f',
    featuredSkinId: 'm4a1-bubblegum',
    weights: { Common: 8200, Uncommon: 1400, Rare: 320, Epic: 75, Legendary: 5 },
  },
  {
    id: 'bomzh',
    name: 'Кейс Бомжа',
    subtitle: 'Стартовый бюджет',
    kicker: 'START DROP',
    price: 19,
    accent: '#e8ff7a',
    featuredSkinId: 'awm-phoenix',
    weights: { Common: 7000, Uncommon: 2000, Rare: 750, Epic: 220, Legendary: 30 },
  },
  {
    id: 'neonstart',
    name: 'Неоновый старт',
    subtitle: 'Разгон после бомжа',
    kicker: 'NEON START',
    price: 49,
    accent: '#9dff5e',
    featuredSkinId: 'm4-grand-prix',
    weights: { Common: 5900, Uncommon: 2300, Rare: 1300, Epic: 420, Legendary: 80 },
  },
  {
    id: 'pixel',
    name: 'Пиксельная Буря',
    subtitle: 'Новый пиксельный тир',
    kicker: 'PIXEL STORM',
    price: 99,
    accent: '#7de3ff',
    featuredSkinId: 'g22-frost-wyrm',
    weights: { Common: 5100, Uncommon: 2500, Rare: 1300, Epic: 900, Legendary: 200 },
  },
  {
    id: 'samurai',
    name: 'Путь Самурая',
    subtitle: 'Средний тир',
    kicker: 'SAMURAI PATH',
    price: 149,
    accent: '#43ffd0',
    featuredSkinId: 'm4-samurai',
    weights: { Common: 4300, Uncommon: 2600, Rare: 2100, Epic: 600, Legendary: 400 },
  },
  {
    id: 'arcade',
    name: 'Аркадный Рейд',
    subtitle: 'Неоновые автоматы',
    kicker: 'ARCADE RAID',
    price: 249,
    accent: '#ff8de1',
    featuredSkinId: 'mp7-arcade',
    weights: { Common: 3500, Uncommon: 2500, Rare: 2400, Epic: 1000, Legendary: 600 },
  },
  {
    id: 'cyber',
    name: 'Кибер Рейд',
    subtitle: 'Средний плюс',
    kicker: 'CYBER RAID',
    price: 299,
    accent: '#43ffd0',
    featuredSkinId: 'deagle-dragon-glass',
    weights: {
      Common: 2900,
      Uncommon: 2400,
      Rare: 2500,
      Epic: 1550,
      Legendary: 550,
      Arcane: 100,
    },
  },
  {
    id: 'dragon',
    name: 'Драконий Клинок',
    subtitle: 'Охота за M9',
    kicker: 'DRAGON BLADE',
    price: 599,
    accent: '#22ffc8',
    featuredSkinId: 'm9-bayonet-dragon-glass',
    weights: {
      Common: 2100,
      Uncommon: 2100,
      Rare: 2600,
      Epic: 2100,
      Legendary: 800,
      Arcane: 300,
    },
  },
  {
    id: 'crystal',
    name: 'Кристальный Дракон',
    subtitle: 'Синий кристалл',
    kicker: 'CRYSTAL DRAGON',
    price: 899,
    accent: '#85e9ff',
    featuredSkinId: 'm9-bayonet-blue-blood',
    weights: {
      Common: 1500,
      Uncommon: 1800,
      Rare: 2500,
      Epic: 2200,
      Legendary: 1500,
      Arcane: 500,
    },
  },
  {
    id: 'knife',
    name: 'Ножевой Куш',
    subtitle: 'Охота за ножами',
    kicker: 'KNIFE RUSH',
    price: 999,
    accent: '#35ff87',
    featuredSkinId: 'karambit-dragon-glass',
    weights: {
      Common: 1050,
      Uncommon: 1500,
      Rare: 2600,
      Epic: 2700,
      Legendary: 1900,
      Arcane: 240,
      Nameless: 10,
    },
  },
  {
    id: 'royal',
    name: 'Королевский Флеш',
    subtitle: 'Высокий тир',
    kicker: 'ROYAL FLUSH',
    price: 1499,
    accent: '#d4ff4d',
    featuredSkinId: 'butterfly-dragon-glass',
    weights: {
      Common: 600,
      Uncommon: 1000,
      Rare: 2100,
      Epic: 2840,
      Legendary: 2450,
      Arcane: 1000,
      Nameless: 10,
    },
  },
  {
    id: 'golden',
    name: 'Золотой Стандарт',
    subtitle: 'Золотая коллекция',
    kicker: 'GOLD STANDARD',
    price: 2499,
    accent: '#ffd76a',
    featuredSkinId: 'gloves-champion',
    weights: {
      Common: 250,
      Uncommon: 600,
      Rare: 1600,
      Epic: 2900,
      Legendary: 3200,
      Arcane: 1400,
      Nameless: 50,
    },
  },
  {
    id: 'crackers',
    name: 'Газява и хрумка',
    subtitle: 'Максимальный тир',
    kicker: 'MAX LOOT',
    price: 3000,
    accent: '#ccff33',
    featuredSkinId: 'karambit-gold',
    weights: {
      Common: 150,
      Uncommon: 420,
      Rare: 1450,
      Epic: 2680,
      Legendary: 3250,
      Arcane: 2000,
      Nameless: 50,
    },
  },
  {
    id: 'legend',
    name: 'Легенда STAND',
    subtitle: 'Топ-кейс арены',
    kicker: 'STAND LEGEND',
    price: 4999,
    accent: '#ccff33',
    featuredSkinId: 'akr-treasure-hunter',
    weights: {
      Common: 40,
      Uncommon: 200,
      Rare: 830,
      Epic: 2000,
      Legendary: 3450,
      Arcane: 3400,
      Nameless: 80,
    },
  },
  {
    id: 'nameless',
    name: 'Безликий',
    subtitle: 'Кейс Nameless-предметов',
    kicker: 'NAMELESS',
    price: 9999,
    accent: '#f3fff6',
    featuredSkinId: 'sting-mimicry',
    weights: {
      Uncommon: 60,
      Rare: 460,
      Epic: 1640,
      Legendary: 3000,
      Arcane: 5000,
      Nameless: 300,
    },
  },
  {
    id: 'frost',
    name: 'Ледяная Печать',
    subtitle: 'Холодный средний тир',
    kicker: 'FROST SEAL',
    price: 199,
    accent: '#9fe8ff',
    featuredSkinId: 'm9-bayonet-blue-blood',
  },
  {
    id: 'aurora',
    name: 'Северное Сияние',
    subtitle: 'Аврора и неон',
    kicker: 'AURORA',
    price: 399,
    accent: '#7affd4',
    featuredSkinId: 'm9-bayonet-dragon-glass',
  },
  {
    id: 'inferno',
    name: 'Пекло',
    subtitle: 'Огненный апгрейд',
    kicker: 'INFERNO',
    price: 749,
    accent: '#ff8a5c',
    featuredSkinId: 'karambit-dragon-glass',
  },
  {
    id: 'void',
    name: 'Пустота',
    subtitle: 'Тёмная материя',
    kicker: 'VOID',
    price: 1999,
    accent: '#b58bff',
    featuredSkinId: 'butterfly-dragon-glass',
  },
  {
    id: 'solar',
    name: 'Солнечный Удар',
    subtitle: 'Золотой максимум',
    kicker: 'SOLAR STRIKE',
    price: 3999,
    accent: '#ffcf4d',
    featuredSkinId: 'karambit-gold',
  },
]

CASE_DEFS.sort((a, b) => a.price - b.price)

const STAND_CASES = CASE_DEFS.map((definition) => {
  const { weights, ...rest } = definition
  const pool = rest.price > 0 ? makeRatioPool(rest.price) : makePool(weights, { maxPrice: 5000 })
  const mappedFeatured = LEGACY_SKIN_MAP.get(rest.featuredSkinId) || rest.featuredSkinId
  const featuredSkinId = pool.some(([skinId]) => skinId === mappedFeatured)
    ? mappedFeatured
    : [...pool].sort((a, b) => b[1] - a[1])[0]?.[0] || null
  return { ...rest, featuredSkinId, pool }
})
const STAND_CASE_BY_ID = new Map(STAND_CASES.map((item) => [item.id, item]))
let CASES = STAND_CASES
let CASE_BY_ID = STAND_CASE_BY_ID

const KNIFE_PATTERN = /(karambit|bayonet|butterfly|flip|kunai|sting|mantis|dual daggers)/i
function standIsRareSkin(skin) {
  if (!skin) return false
  return skin.rarity === 'Arcane' || skin.rarity === 'Nameless' || KNIFE_PATTERN.test(skin.weapon)
}
function cs2IsRareSkin(skin) {
  if (!skin) return false
  return (
    skin.category === 'Knives' ||
    skin.category === 'Gloves' ||
    ['Classified', 'Covert', 'Extraordinary', 'Contraband'].includes(skin.rarity)
  )
}
let isRareSkin = standIsRareSkin

const rarePoolCache = new Map()
const normalPoolCache = new Map()

function getRarePool(config) {
  if (!rarePoolCache.has(config.id)) {
    rarePoolCache.set(
      config.id,
      config.pool.filter(([skinId]) => isRareSkin(SKIN_BY_ID.get(skinId))),
    )
  }
  return rarePoolCache.get(config.id)
}

function getNormalPool(config) {
  if (!normalPoolCache.has(config.id)) {
    normalPoolCache.set(
      config.id,
      config.pool.filter(([skinId]) => !isRareSkin(SKIN_BY_ID.get(skinId))),
    )
  }
  return normalPoolCache.get(config.id)
}

const CONTAINER_RARITIES = new Set([
  'Case',
  'Crate',
  'Box',
  'StickerPack',
  'CharmPack',
  'GraffitiPack',
  'Pass',
  'Fragment',
  'Gift',
])
function caseBreakdownRarity(rarity) {
  return CONTAINER_RARITIES.has(rarity) ? 'Containers' : rarity
}

function buildCasePayload(
  config,
  {
    skinById = SKIN_BY_ID,
    rarityOrder = RARITY_ORDER,
    isRare = isRareSkin,
    showcaseLimit = 80,
    commonLimit = 60,
    expensiveLimit = 10,
  } = {},
) {
  const totalWeight = config.pool.reduce((sum, [, weight]) => sum + weight, 0)
  const fullContents = config.pool
    .map(([skinId, weight]) => {
      const skin = skinById.get(skinId)
      if (!skin) return null
      return {
        ...skin,
        weight,
        chance: (weight / totalWeight) * 100,
        rare: isRare(skin),
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.price - a.price)

  /*
   * В расширенном каталоге пул кейса может содержать больше тысячи предметов.
   * Для интерфейса отправляем компактную витрину: самые частые предметы,
   * несколько самых дорогих и featured-скин. Сам пул на сервере не меняется,
   * поэтому реальные шансы и RTP остаются прежними.
   */
  const showcase = new Map()
  const byChance = [...fullContents].sort((a, b) => b.chance - a.chance)
  for (const item of byChance.slice(0, commonLimit)) showcase.set(item.id, item)
  for (const item of fullContents.slice(0, expensiveLimit)) showcase.set(item.id, item)
  if (config.featuredSkinId) {
    const featured = fullContents.find((item) => item.id === config.featuredSkinId)
    if (featured) showcase.set(featured.id, featured)
  }
  const contents = [...showcase.values()]
    .sort((a, b) => b.price - a.price)
    .slice(0, showcaseLimit)

  const breakdownOrder = [
    ...rarityOrder,
    ...new Set(fullContents.map((item) => caseBreakdownRarity(item.rarity))),
  ].filter((rarity, index, list) => list.indexOf(rarity) === index)
  const rarityBreakdown = breakdownOrder.map((rarity) => {
    const chance = fullContents
      .filter((item) => caseBreakdownRarity(item.rarity) === rarity)
      .reduce((sum, item) => sum + item.chance, 0)
    return { rarity, chance }
  }).filter((row) => row.chance > 0)

  const rareChance = fullContents
    .filter((item) => item.rare)
    .reduce((sum, item) => sum + item.chance, 0)

  return {
    ...config,
    pool: undefined,
    contents,
    totalItems: fullContents.length,
    rarityBreakdown,
    totalWeight,
    topPrize: fullContents[0],
    naturalRareChance: rareChance,
  }
}

const STAND_CASE_PAYLOADS = STAND_CASES.map(buildCasePayload)
let CASE_PAYLOADS = STAND_CASE_PAYLOADS

/* ------------------------------------------------------------------ */
/*  Glyph decks (card packs)                                          */
/* ------------------------------------------------------------------ */

const GLYPH_DECKS = [
  {
    id: 'spark',
    name: 'Искра',
    subtitle: 'Печать первого шанса',
    kicker: 'SPARK SEAL',
    price: 29,
    accent: '#8dff6a',
    featuredSkinId: 'g22-frost-wyrm',
  },
  {
    id: 'ash',
    name: 'Пепел',
    subtitle: 'Тлеющий тир',
    kicker: 'ASH SEAL',
    price: 79,
    accent: '#b8b8b8',
    featuredSkinId: 'deagle-dragon-glass',
  },
  {
    id: 'azure',
    name: 'Лазурь',
    subtitle: 'Синий диапазон',
    kicker: 'AZURE SEAL',
    price: 199,
    accent: '#58cfff',
    featuredSkinId: 'm9-bayonet-blue-blood',
  },
  {
    id: 'mirage',
    name: 'Мираж',
    subtitle: 'Иллюзия редкого дропа',
    kicker: 'MIRAGE SEAL',
    price: 499,
    accent: '#c08bff',
    featuredSkinId: 'karambit-dragon-glass',
  },
  {
    id: 'eclipse',
    name: 'Затмение',
    subtitle: 'Тёмная сторона удачи',
    kicker: 'ECLIPSE SEAL',
    price: 999,
    accent: '#ffcf4d',
    featuredSkinId: 'butterfly-dragon-glass',
  },
  {
    id: 'aurora',
    name: 'Аврора',
    subtitle: 'Печать северного света',
    kicker: 'AURORA SEAL',
    price: 2499,
    accent: '#5effc9',
    featuredSkinId: 'gloves-champion',
  },
  {
    id: 'singularity',
    name: 'Сингулярность',
    subtitle: 'Предел вероятности',
    kicker: 'SINGULARITY',
    price: 4999,
    accent: '#ff7ad9',
    featuredSkinId: 'karambit-gold',
  },
  {
    id: 'abyss',
    name: 'Бездна',
    subtitle: 'Последняя печать',
    kicker: 'ABYSS SEAL',
    price: 9999,
    accent: '#f3fff6',
    featuredSkinId: 'sting-mimicry',
  },
]

const STAND_GLYPHS = GLYPH_DECKS.map((deck) => {
  const pool = makeGlyphPool(deck.price)
  const payload = buildCasePayload({ ...deck, pool })
  const maxFeaturedPrice = deck.price * 20
  const candidates = pool
    .map(([skinId]) => SKIN_BY_ID.get(skinId))
    .filter(
      (skin) =>
        skin &&
        skin.price >= deck.price * 1.5 &&
        skin.price <= maxFeaturedPrice,
    )
    .sort((a, b) => b.price - a.price)
  const featuredSkin =
    candidates[0] ||
    payload.contents.find((skin) => skin.price <= maxFeaturedPrice) ||
    payload.contents[0] ||
    null
  return {
    ...deck,
    pool,
    payload: { ...payload, featuredSkin, contents: payload.contents.slice(0, 18) },
  }
})
const STAND_GLYPH_BY_ID = new Map(STAND_GLYPHS.map((deck) => [deck.id, deck]))
const STAND_GLYPH_PAYLOADS = STAND_GLYPHS.map((deck) => deck.payload)
let GLYPHS = STAND_GLYPHS
let GLYPH_BY_ID = STAND_GLYPH_BY_ID
let GLYPH_PAYLOADS = STAND_GLYPH_PAYLOADS

/* ------------------------------------------------------------------ */
/*  CS2 game data (separate catalog, cases, glyph decks)               */
/* ------------------------------------------------------------------ */

function loadCs2Skins() {
  try {
    const payload = JSON.parse(fs.readFileSync(CS2_CATALOG_PATH, 'utf8'))
    const items = Array.isArray(payload) ? payload : payload?.items
    if (!Array.isArray(items) || !items.length) throw new Error('empty catalog')
    return items.map((item) => ({
      id: item.id,
      name: item.name,
      baseName: item.name,
      weapon: item.weapon || '',
      rarity: item.rarity || 'Consumer Grade',
      price: Math.max(1, Math.round(Number(item.priceCoins) || 0)),
      priceCoins: Math.max(1, Math.round(Number(item.priceCoins) || 0)),
      image: item.image || '',
      isStatTrak: Boolean(item.stattrak),
      isSouvenir: Boolean(item.souvenir),
      collection: 'CS2',
      category: item.category || '',
      wear: item.wear || '',
      rarityColor: item.rarityColor || '#b0c3d9',
    }))
  } catch (error) {
    console.warn(`CS2 catalog unavailable: ${error.message}`)
    return []
  }
}

const CS2_SKINS = loadCs2Skins()
const CS2_SKIN_BY_ID = new Map(CS2_SKINS.map((skin) => [skin.id, skin]))
const CS2_CASE_KICKERS = {
  farm: 'FARM DROP',
  knife: 'KNIFE CASE',
  glove: 'GLOVE CASE',
  weapon: 'WEAPON CASE',
  rarity: 'RARITY CASE',
  premium: 'PREMIUM CASE',
  free: 'FREE DAILY',
}
const CS2_SKINS_BY_PRICE = [...CS2_SKINS].sort(
  (a, b) => a.price - b.price || String(a.id).localeCompare(String(b.id)),
)
const CS2_CONTEXT = {
  skins: CS2_SKINS,
  skinById: CS2_SKIN_BY_ID,
  rarityOrder: CS2_RARITY_ORDER,
  isRare: cs2IsRareSkin,
  showcaseLimit: 56,
  commonLimit: 42,
  expensiveLimit: 8,
}

const CS2_CASES = CS2_SKINS.length
  ? buildCs2Cases(CS2_SKINS).map((caseData) => ({
      id: caseData.id,
      name: caseData.name,
      subtitle: caseData.subtitle,
      kicker: CS2_CASE_KICKERS[caseData.category] || 'ACEDROP CS2',
      price: Math.max(0, Math.round(Number(caseData.priceCoins) || 0)),
      bonusCoins: Math.max(0, Math.round(Number(caseData.bonusCoins) || 0)),
      accent: caseData.accent || '#35ff87',
      featuredSkinId: caseData.featured?.id || null,
      pool: caseData.pool.map((entry) => [
        entry.skin.id,
        Math.max(1, Math.round(entry.chance * 1_000_000)),
      ]),
    }))
  : []
const CS2_CASE_BY_ID = new Map(CS2_CASES.map((item) => [item.id, item]))
const CS2_CASE_PAYLOADS = CS2_CASES.map((config) =>
  buildCasePayload(config, CS2_CONTEXT),
)

function buildCs2GlyphDeck(deck) {
  const pool = makeGlyphPool(
    deck.price,
    CS2_SKINS,
    Number.isFinite(Number(deck.targetRtp)) ? Number(deck.targetRtp) : undefined,
  )
  const payload = buildCasePayload(
    { ...deck, featuredSkinId: null, pool },
    CS2_CONTEXT,
  )
  const maxFeaturedPrice = deck.price * 20
  const candidates = pool
    .map(([skinId]) => CS2_SKIN_BY_ID.get(skinId))
    .filter(
      (skin) =>
        skin &&
        skin.price >= deck.price * 1.5 &&
        skin.price <= maxFeaturedPrice,
    )
    .sort((a, b) => b.price - a.price)
  const featuredSkin =
    candidates[0] ||
    payload.contents.find((skin) => skin.price <= maxFeaturedPrice) ||
    payload.contents[0] ||
    null
  return {
    ...deck,
    pool,
    payload: { ...payload, featuredSkin, contents: payload.contents.slice(0, 18) },
  }
}

const CS2_GLYPH_DECKS = [
  { id: 'spark', name: 'Искра', subtitle: 'Печать первого шанса', kicker: 'SPARK SEAL', price: 100, accent: '#8dff6a' },
  { id: 'ash', name: 'Пепел', subtitle: 'Тлеющий тир', kicker: 'ASH SEAL', price: 300, accent: '#b8b8b8' },
  { id: 'azure', name: 'Лазурь', subtitle: 'Синий диапазон', kicker: 'AZURE SEAL', price: 700, accent: '#58cfff' },
  { id: 'mirage', name: 'Мираж', subtitle: 'Иллюзия редкого дропа', kicker: 'MIRAGE SEAL', price: 1500, accent: '#c08bff' },
  { id: 'eclipse', name: 'Затмение', subtitle: 'Тёмная сторона удачи', kicker: 'ECLIPSE SEAL', price: 3000, accent: '#ffcf4d' },
  { id: 'aurora', name: 'Аврора', subtitle: 'Печать северного света', kicker: 'AURORA SEAL', price: 6000, accent: '#5effc9' },
  { id: 'singularity', name: 'Сингулярность', subtitle: 'Предел вероятности', kicker: 'SINGULARITY', price: 12000, accent: '#ff7ad9' },
  { id: 'abyss', name: 'Бездна', subtitle: 'Последняя печать', kicker: 'ABYSS SEAL', price: 25000, accent: '#f3fff6' },
  { id: 'obsidian', name: 'Обсидиан', subtitle: 'Печать хайроллера', kicker: 'OBSIDIAN SEAL', price: 50000, targetRtp: 0.7, accent: '#ff5c87' },
  { id: 'crown', name: 'Корона', subtitle: 'Королевская печать', kicker: 'CROWN SEAL', price: 100000, targetRtp: 0.7, accent: '#ffcf4d' },
  { id: 'infinity', name: 'Бесконечность', subtitle: 'Предел хайроллера', kicker: 'INFINITY SEAL', price: 200000, targetRtp: 0.6, accent: '#b58bff' },
]
const CS2_GLYPHS = CS2_SKINS.length ? CS2_GLYPH_DECKS.map(buildCs2GlyphDeck) : []
const CS2_GLYPH_BY_ID = new Map(CS2_GLYPHS.map((deck) => [deck.id, deck]))
const CS2_GLYPH_PAYLOADS = CS2_GLYPHS.map((deck) => deck.payload)

function weightedPickFrom(pool) {
  const total = pool.reduce((sum, [, weight]) => sum + weight, 0)
  let cursor = crypto.randomInt(0, total)
  for (const [skinId, weight] of pool) {
    if (cursor < weight) return SKIN_BY_ID.get(skinId)
    cursor -= weight
  }
  return SKIN_BY_ID.get(pool[pool.length - 1][0])
}

function weightedPick(config) {
  return weightedPickFrom(config.pool)
}

/*
 * Лента кейса — только визуал: победитель уже выбран pickCaseSkinWithPity().
 * В ленту попадает весь каталог кейса (чтобы пролетало много разных скинов),
 * остальные слоты добиваются по весам кейса, поэтому визуальные шансы
 * остаются близкими к реальным. Последние слоты оставлены под победителя.
 */
const CASE_REEL_SINGLE = 120
const CASE_REEL_MULTI = 90

function buildCaseReel(config, winner, count) {
  const targetLength = count > 1 ? CASE_REEL_MULTI : CASE_REEL_SINGLE
  const fillerCount = targetLength - 1
  const deck = config.pool
    .map(([skinId]) => SKIN_BY_ID.get(skinId))
    .filter(Boolean)
    .slice(0, fillerCount)

  let lastId = deck.length ? deck[deck.length - 1].id : null
  while (deck.length < fillerCount) {
    let pick = weightedPick(config)
    let guard = 0
    while (pick.id === lastId && guard < 4) {
      pick = weightedPick(config)
      guard += 1
    }
    deck.push(pick)
    lastId = pick.id
  }

  // Перемешиваем, чтобы редкие скины не шли подряд.
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1)
    const swap = deck[i]
    deck[i] = deck[j]
    deck[j] = swap
  }

  const winnerIndex = Math.max(0, deck.length - 7)
  deck.splice(winnerIndex, 0, { ...winner, winner: true })
  return deck.map((skin) => ({ ...skin, reelId: crypto.randomUUID() }))
}

/*
 * «Гарант» (pity): каждый кейс помнит серию открытий без Arcane/ножа.
 * Шанс редкого дропа = естественный шанс + 1% за каждое «сухое» открытие,
 * то есть +30% к 30-му открытию и 100% на 100-м. Редкий дроп сбрасывает серию.
 */
function pickCaseSkinWithPity(user, config) {
  const rarePool = getRarePool(config)
  const normalPool = getNormalPool(config)
  if (config.price <= 0 || !rarePool.length || !normalPool.length) {
    return { skin: weightedPick(config), pity: null }
  }

  const dryBefore = Math.max(0, Math.trunc(Number(user.pity?.[config.id]) || 0))
  const totalWeight = config.pool.reduce((sum, [, weight]) => sum + weight, 0)
  const rareWeight = rarePool.reduce((sum, [, weight]) => sum + weight, 0)
  const naturalChance = totalWeight > 0 ? rareWeight / totalWeight : 0
  const pityBonus = Math.min(1, dryBefore * PITY_STEP)
  const chance = Math.min(1, naturalChance + pityBonus)
  const triggered = crypto.randomInt(0, 1000000) < Math.round(chance * 1000000)
  const skin = triggered ? weightedPickFrom(rarePool) : weightedPickFrom(normalPool)

  const dryAfter = triggered ? 0 : Math.min(PITY_MAX_DRY, dryBefore + 1)
  if (!user.pity || typeof user.pity !== 'object') user.pity = {}
  if (dryAfter > 0) user.pity[config.id] = dryAfter
  else delete user.pity[config.id]

  return {
    skin,
    pity: {
      dryBefore,
      dryAfter,
      chance: chance * 100,
      naturalChance: naturalChance * 100,
      triggered,
    },
  }
}

/* ------------------------------------------------------------------ */
/*  Persistence, users and sessions                                   */
/* ------------------------------------------------------------------ */

function roundGold(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100
}

function hasValidScryptParams(params) {
  if (!params || typeof params !== 'object') return false
  const N = Number(params.N)
  const r = Number(params.r)
  const p = Number(params.p)
  return (
    Number.isInteger(N) &&
    N >= 2 ** 12 &&
    N <= 2 ** 20 &&
    (N & (N - 1)) === 0 &&
    Number.isInteger(r) &&
    r >= 1 &&
    r <= 32 &&
    Number.isInteger(p) &&
    p >= 1 &&
    p <= 16
  )
}

function currentScryptParams() {
  return { N: SCRYPT_PARAMS.N, r: SCRYPT_PARAMS.r, p: SCRYPT_PARAMS.p }
}

function scryptOptions(params = SCRYPT_PARAMS) {
  const N = Number(params?.N) || SCRYPT_LEGACY_PARAMS.N
  const r = Number(params?.r) || SCRYPT_LEGACY_PARAMS.r
  const p = Number(params?.p) || SCRYPT_LEGACY_PARAMS.p
  return { N, r, p, maxmem: Math.max(64 * 1024 * 1024, 256 * N * r) }
}

function hashPassword(password, salt, params = SCRYPT_PARAMS) {
  return crypto
    .scryptSync(String(password), String(salt), 64, scryptOptions(params))
    .toString('hex')
}

function userScryptParams(user) {
  return hasValidScryptParams(user?.passwordParams)
    ? user.passwordParams
    : SCRYPT_LEGACY_PARAMS
}

function verifyPassword(user, password) {
  if (!user?.salt || !user?.passwordHash) return { ok: false, needsRehash: false }
  const params = userScryptParams(user)
  let expected
  try {
    expected = Buffer.from(hashPassword(password, user.salt, params), 'hex')
  } catch {
    return { ok: false, needsRehash: false }
  }
  const actual = Buffer.from(String(user.passwordHash || ''), 'hex')
  const ok =
    expected.length > 0 &&
    expected.length === actual.length &&
    crypto.timingSafeEqual(expected, actual)
  const needsRehash =
    ok &&
    (Number(params.N) !== SCRYPT_PARAMS.N ||
      Number(params.r) !== SCRYPT_PARAMS.r ||
      Number(params.p) !== SCRYPT_PARAMS.p)
  return { ok, needsRehash }
}

// Холостая проверка для несуществующих логинов: время ответа не зависит от того,
// есть ли такой пользователь (защита от перебора/раскрытия списка аккаунтов).
const DUMMY_PASSWORD_SALT = crypto.randomBytes(16).toString('hex')
function burnPasswordCheck(password) {
  try {
    hashPassword(String(password || ''), DUMMY_PASSWORD_SALT, SCRYPT_PARAMS)
  } catch {
    /* ignore */
  }
}

function setUserPassword(user, password) {
  const salt = crypto.randomBytes(16).toString('hex')
  user.salt = salt
  user.passwordHash = hashPassword(password, salt, SCRYPT_PARAMS)
  user.passwordParams = currentScryptParams()
  user.passwordChangedAt = new Date().toISOString()
  user.tokenVersion = Math.max(0, Math.trunc(Number(user.tokenVersion) || 0)) + 1
}

// One-time reset of the owner password from env. The value itself is never stored,
// only a short hash marker, so leaving the env in place does not reset it again.
function applyOwnerPasswordReset() {
  if (!OWNER_PASSWORD_RESET) return
  if (OWNER_PASSWORD_RESET.length < 8) {
    console.warn('OWNER_PASSWORD_RESET is shorter than 8 characters — reset skipped')
    return
  }
  const marker = crypto
    .createHash('sha256')
    .update(OWNER_PASSWORD_RESET)
    .digest('hex')
    .slice(0, 16)
  if (state.ownerPasswordResetHash === marker) return

  const owner = state.users?.owner
  if (!owner) return

  setUserPassword(owner, OWNER_PASSWORD_RESET)
  state.ownerPasswordResetHash = marker
  console.log('Owner password reset applied from OWNER_PASSWORD_RESET')
}

function emptyHistory() {
  return { cases: [], upgrades: [], crafts: [], battles: [] }
}

function makeSeedUser(username, password, role, balance) {
  const salt = crypto.randomBytes(16).toString('hex')
  return {
    id: username,
    username,
    role,
    tokenVersion: 0,
    salt,
    passwordHash: hashPassword(password, salt, SCRYPT_PARAMS),
    passwordParams: currentScryptParams(),
    passwordChangedAt: new Date().toISOString(),
    loginLog: [],
    knownIpHashes: [],
    balance,
    inventory: [],
    pity: {},
    lastFreeCaseAt: null,
    history: emptyHistory(),
    activatedPromos: [],
    promoSeenAt: null,
    depositBoost: null,
    glyphDrop: null,
    guaranteedUpgrades: 0,
    freeCaseCredits: {},
    createdAt: new Date().toISOString(),
  }
}

function makePromo(
  code,
  { amount = 0, percent = 0, upgrades = 0, caseId = '', maxUses, createdBy = 'system', type = 'gold' } = {},
) {
  const promoType = ['deposit_percent', 'guaranteed_upgrades', 'case'].includes(type)
    ? type
    : 'gold'
  return {
    id: crypto.randomUUID(),
    code,
    type: promoType,
    amount: promoType === 'gold' ? roundGold(amount) : 0,
    percent: promoType === 'deposit_percent' ? Math.max(1, Math.min(100, Math.trunc(percent))) : 0,
    upgrades:
      promoType === 'guaranteed_upgrades'
        ? Math.max(1, Math.min(PROMO_MAX_GUARANTEED_UPGRADES, Math.trunc(upgrades)))
        : 0,
    caseId: promoType === 'case' ? String(caseId || '') : '',
    maxUses: Math.max(1, Math.trunc(maxUses)),
    usedBy: [],
    createdBy,
    createdAt: new Date().toISOString(),
  }
}

function defaultPromos() {
  return [makePromo('WINTER2026', { amount: 250, maxUses: 500, createdBy: 'winter-event' })]
}

function defaultState() {
  const users = {
    owner: makeSeedUser('owner', OWNER_PASSWORD, 'owner', OWNER_START_BALANCE),
  }
  if (ENABLE_PLAYER_DEMO) {
    users.player = makeSeedUser('player', PLAYER_PASSWORD, 'player', 100)
  }
  if (ADMIN_ACCOUNT_ENABLED) {
    users.admin = makeSeedUser('admin', ADMIN_PASSWORD, 'admin', ADMIN_START_BALANCE)
  }
  return {
    version: 3,
    dayKey: null,
    dailyDistributed: 0,
    glyphBank: GLYPH_BANK_START,
    users,
    promos: defaultPromos(),
    applications: [],
    loginLog: [],
    registrationIps: {},
    registrationDevices: {},
  }
}

function makeCs2UserFrom(baseUser) {
  const roleStart =
    baseUser.role === 'owner'
      ? CS2_OWNER_START_BALANCE
      : baseUser.role === 'admin'
        ? CS2_ADMIN_START_BALANCE
        : CS2_START_BALANCE
  return {
    id: baseUser.id,
    username: baseUser.username,
    role: baseUser.role,
    tokenVersion: Math.max(0, Math.trunc(Number(baseUser.tokenVersion) || 0)),
    salt: baseUser.salt,
    passwordHash: baseUser.passwordHash,
    passwordParams: hasValidScryptParams(baseUser.passwordParams)
      ? { ...baseUser.passwordParams }
      : undefined,
    passwordChangedAt: baseUser.passwordChangedAt,
    loginLog: [],
    knownIpHashes: Array.isArray(baseUser.knownIpHashes) ? [...baseUser.knownIpHashes] : [],
    balance: Math.max(0, Math.round(roleStart)),
    inventory: [],
    pity: {},
    lastFreeCaseAt: null,
    history: emptyHistory(),
    activatedPromos: [],
    promoSeenAt: null,
    depositBoost: null,
    glyphDrop: null,
    guaranteedUpgrades: 0,
    freeCaseCredits: {},
    createdAt: baseUser.createdAt || new Date().toISOString(),
  }
}

function defaultCs2Promos() {
  return [
    makePromo('CS2WELCOME', { amount: 500, maxUses: 5000, createdBy: 'cs2-drop' }),
  ]
}

function defaultCs2State() {
  const users = {}
  if (typeof standState !== 'undefined' && standState?.users) {
    for (const baseUser of Object.values(standState.users)) {
      users[baseUser.id] = makeCs2UserFrom(baseUser)
    }
  }
  return {
    version: 3,
    dayKey: null,
    dailyDistributed: 0,
    glyphBank: CS2_GLYPH_BANK_START,
    users,
    promos: defaultCs2Promos(),
    applications: [],
    loginLog: [],
    registrationIps: {},
    registrationDevices: {},
  }
}

function normalizeCs2State(parsed) {
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return defaultCs2State()
    }
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.users) return defaultCs2State()
  Object.values(parsed.users).forEach((user) => migrateUser(user, CS2_SKIN_BY_ID))
  if (!Array.isArray(parsed.promos)) parsed.promos = defaultCs2Promos()
  if (!Array.isArray(parsed.applications)) parsed.applications = []
  parsed.applications = parsed.applications
    .filter((application) => application && typeof application === 'object' && application.id && application.type)
    .slice(0, APPLICATION_HISTORY_LIMIT)
  parsed.loginLog = sanitizeLoginLog(parsed.loginLog, GLOBAL_LOGIN_LOG_LIMIT)
  if (!parsed.registrationIps || typeof parsed.registrationIps !== 'object') parsed.registrationIps = {}
  if (!parsed.registrationDevices || typeof parsed.registrationDevices !== 'object') {
    parsed.registrationDevices = {}
  }
  parsed.dailyDistributed = Number(parsed.dailyDistributed) || 0
  parsed.glyphBank = Number.isFinite(Number(parsed.glyphBank))
    ? Math.max(0, Number(parsed.glyphBank))
    : CS2_GLYPH_BANK_START
  parsed.version = 3
  return parsed
}

const CS2_AUTH_FIELDS = [
  'username',
  'role',
  'salt',
  'passwordHash',
  'passwordParams',
  'tokenVersion',
  'disabled',
  'disabledReason',
  'banned',
  'banReason',
  'bannedAt',
  'passwordChangedAt',
  'loginLog',
  'knownIpHashes',
  'createdAt',
]

function cloneAuthField(value) {
  if (Array.isArray(value)) {
    return value.map((item) => (item && typeof item === 'object' ? { ...item } : item))
  }
  if (value && typeof value === 'object') return { ...value }
  return value
}

function syncCs2Accounts() {
  if (!standState?.users) return
  for (const baseUser of Object.values(standState.users)) {
    let target = cs2State.users[baseUser.id]
    if (!target) {
      target = makeCs2UserFrom(baseUser)
      cs2State.users[baseUser.id] = target
    }
    for (const field of CS2_AUTH_FIELDS) {
      if (baseUser[field] === undefined) delete target[field]
      else target[field] = cloneAuthField(baseUser[field])
    }
  }
}

function syncCs2AuthBack() {
  if (!cs2State?.users || !standState?.users) return
  for (const target of Object.values(cs2State.users)) {
    const baseUser = standState.users[target.id]
    if (!baseUser) continue
    for (const field of CS2_AUTH_FIELDS) {
      if (field === 'createdAt') continue
      if (target[field] === undefined) delete baseUser[field]
      else baseUser[field] = cloneAuthField(target[field])
    }
  }
}

function migrateUser(user, skinById = SKIN_BY_ID) {
  if (!(skinById instanceof Map)) skinById = SKIN_BY_ID
  user.tokenVersion = Math.max(0, Math.trunc(Number(user.tokenVersion) || 0))
  if (hasValidScryptParams(user.passwordParams)) {
    user.passwordParams = {
      N: Number(user.passwordParams.N),
      r: Number(user.passwordParams.r),
      p: Number(user.passwordParams.p),
    }
  } else {
    // Старый хэш без параметров — проверится на legacy-параметрах и обновится при входе.
    delete user.passwordParams
  }
  user.loginLog = sanitizeLoginLog(user.loginLog, LOGIN_LOG_LIMIT)
  user.knownIpHashes = Array.isArray(user.knownIpHashes)
    ? [...new Set(user.knownIpHashes.filter((value) => typeof value === 'string' && value.length >= 8))]
        .slice(0, KNOWN_IP_LIMIT)
    : []
  if (!('glyphDrop' in user)) user.glyphDrop = null
  if (user.glyphDrop) {
    const session = user.glyphDrop
    if (!Array.isArray(session.drops)) {
      if (session.currentDrop) {
        session.drops = [
          {
            id: session.id || crypto.randomUUID(),
            currentDrop: session.currentDrop,
            attemptsLeft: Math.max(0, Math.trunc(Number(session.attemptsLeft) || 0)),
            rollId: session.rollId || crypto.randomUUID(),
          },
        ]
        session.count = 1
        session.spent = Math.max(0, Number(session.spent) || 0)
        delete session.currentDrop
        delete session.attemptsLeft
        delete session.rollId
      } else {
        user.glyphDrop = null
      }
    }
    if (user.glyphDrop) {
      user.glyphDrop.count = Math.max(1, Math.trunc(Number(user.glyphDrop.count) || 1))
      user.glyphDrop.spent = Math.max(0, Number(user.glyphDrop.spent) || 0)
      user.glyphDrop.drops = user.glyphDrop.drops.filter(
        (drop) => drop && drop.currentDrop && drop.id,
      )
      if (
        !user.glyphDrop.drops.length ||
        !user.glyphDrop.drops.some((drop) => !drop.failed)
      ) {
        user.glyphDrop = null
      }
    }
    if (user.glyphDrop) {
      const previousAttempts = user.glyphDrop.drops
        .map((drop) => Number(drop.attemptsLeft))
        .filter(Number.isFinite)
      const storedAttempts = Number(user.glyphDrop.attemptsLeft)
      const attempts = Number.isFinite(storedAttempts)
        ? storedAttempts
        : previousAttempts.length
          ? Math.max(...previousAttempts)
          : GLYPH_REROLLS
      user.glyphDrop.attemptsLeft = Math.max(
        0,
        Math.min(GLYPH_REROLLS, Math.trunc(attempts)),
      )
      // Совместимость со старыми сессиями: раньше один сгоревший апгрейд
      // обнулял все перекруты. Даём владельцу такой сессии один перекрут,
      // чтобы он мог продолжить с оставшимися картами.
      if (
        user.glyphDrop.attemptsLeft <= 0 &&
        user.glyphDrop.drops.some((drop) => drop.failed) &&
        user.glyphDrop.drops.some((drop) => !drop.failed)
      ) {
        user.glyphDrop.attemptsLeft = 1
      }
      user.glyphDrop.drops.forEach((drop) => {
        delete drop.attemptsLeft
      })
    }
  }
  delete user.reactor
  if (!Array.isArray(user.inventory)) user.inventory = []
  user.inventory = user.inventory
    .map((entry) => {
      if (!entry || !entry.skinId) return null
      if (skinById.has(entry.skinId)) return entry
      const skinId = skinById === STAND_SKIN_BY_ID ? resolveSkinId(entry.skinId) : null
      return skinId ? { ...entry, skinId } : null
    })
    .filter(Boolean)
  if (!user.history || typeof user.history !== 'object') user.history = emptyHistory()
  if (!Array.isArray(user.history.cases)) user.history.cases = []
  if (!Array.isArray(user.history.upgrades)) user.history.upgrades = []
  if (!Array.isArray(user.history.crafts)) user.history.crafts = []
  if (!Array.isArray(user.history.battles)) user.history.battles = []
  if (!user.pity || typeof user.pity !== 'object') user.pity = {}
  if (!user.lastFreeCaseAt) user.lastFreeCaseAt = null
  if (!Array.isArray(user.activatedPromos)) user.activatedPromos = []
  if (!user.promoSeenAt) user.promoSeenAt = null
  if (
    !user.freeCaseCredits ||
    typeof user.freeCaseCredits !== 'object' ||
    Array.isArray(user.freeCaseCredits)
  ) {
    user.freeCaseCredits = {}
  } else {
    user.freeCaseCredits = Object.fromEntries(
      Object.entries(user.freeCaseCredits)
        .map(([caseId, value]) => [caseId, Math.max(0, Math.trunc(Number(value) || 0))])
        .filter(([, value]) => value > 0),
    )
  }
  if (!user.depositBoost || typeof user.depositBoost !== 'object') user.depositBoost = null
  user.guaranteedUpgrades = Math.max(
    0,
    Math.min(GUARANTEED_UPGRADE_CAP, Math.trunc(Number(user.guaranteedUpgrades) || 0)),
  )
  user.history.cases = user.history.cases.map((entry) => {
    if (!entry?.skin?.id) return entry
    if (skinById.has(entry.skin.id)) return { ...entry, skin: skinById.get(entry.skin.id) }
    const skinId = skinById === STAND_SKIN_BY_ID ? resolveSkinId(entry.skin.id) : null
    return skinId ? { ...entry, skin: skinById.get(skinId) } : entry
  })
  return user
}

function normalizeState(parsed) {
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return defaultState()
    }
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.users) return defaultState()
  if (!parsed.users.player && ENABLE_PLAYER_DEMO) {
    parsed.users.player = makeSeedUser('player', PLAYER_PASSWORD, 'player', 100)
  }
  if (parsed.users.player) {
    if (ENABLE_PLAYER_DEMO) {
      parsed.users.player.disabled = false
      delete parsed.users.player.disabledReason
    } else {
      parsed.users.player.disabled = true
      parsed.users.player.disabledReason = 'Демо-доступ отключён'
    }
  }
  if (!parsed.users.owner) parsed.users.owner = makeSeedUser('owner', OWNER_PASSWORD, 'owner', OWNER_START_BALANCE)
  if (!parsed.users.admin && ADMIN_ACCOUNT_ENABLED) {
    parsed.users.admin = makeSeedUser('admin', ADMIN_PASSWORD, 'admin', ADMIN_START_BALANCE)
  }
  // Скрытый admin удалён: при выключенном флаге или без надёжного пароля
  // стираем аккаунт и из старой базы.
  if (!ADMIN_ACCOUNT_ENABLED) delete parsed.users.admin
  Object.values(parsed.users).forEach((user) => migrateUser(user))
  if (!Array.isArray(parsed.promos)) parsed.promos = defaultPromos()
  if (!Array.isArray(parsed.applications)) parsed.applications = []
  parsed.applications = parsed.applications
    .filter((application) => application && typeof application === 'object' && application.id && application.type)
    .slice(0, APPLICATION_HISTORY_LIMIT)
  parsed.loginLog = sanitizeLoginLog(parsed.loginLog, GLOBAL_LOGIN_LOG_LIMIT)
  if (!parsed.registrationIps || typeof parsed.registrationIps !== 'object') parsed.registrationIps = {}
  if (!parsed.registrationDevices || typeof parsed.registrationDevices !== 'object') {
    parsed.registrationDevices = {}
  }
  parsed.dailyDistributed = Number(parsed.dailyDistributed) || 0
  parsed.glyphBank = Number.isFinite(Number(parsed.glyphBank))
    ? Math.max(0, Number(parsed.glyphBank))
    : GLYPH_BANK_START
  parsed.version = 3
  return parsed
}

function loadState() {
  try {
    return normalizeState(JSON.parse(fs.readFileSync(DB_PATH, 'utf8')))
  } catch {
    return defaultState()
  }
}

function loadCs2LocalState() {
  try {
    return normalizeCs2State(JSON.parse(fs.readFileSync(CS2_DB_PATH, 'utf8')))
  } catch {
    return null
  }
}

const REMOTE_TABLE = 'stand_grade_state'
// id = 1 — AceDrop Standoff 2, id = 2 — AceDrop CS2. Одна таблица без второго DDL.
const REMOTE_ROW_STAND = 1
const REMOTE_ROW_CS2 = 2

async function loadRemoteState(table = REMOTE_TABLE, rowId = REMOTE_ROW_STAND) {
  if (!dbPool) return null
  await dbPool.query(`
    CREATE TABLE IF NOT EXISTS ${table} (
      id SMALLINT PRIMARY KEY,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `)
  const result = await dbPool.query(`SELECT data FROM ${table} WHERE id = $1`, [rowId])
  return result.rows[0]?.data || null
}

async function saveRemoteState(table, snapshot, rowId = REMOTE_ROW_STAND) {
  if (!dbPool) return
  await dbPool.query(
    `INSERT INTO ${table} (id, data, updated_at)
     VALUES ($1, $2::jsonb, now())
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
    [rowId, snapshot],
  )
}

let standState = defaultState()
let cs2State = null
let state = standState
let activeGame = 'stand'

if (dbPool) {
  const remoteStand = await loadRemoteState(REMOTE_TABLE)
  standState = remoteStand?.users ? normalizeState(remoteStand) : loadState()
  let remoteCs2 = null
  try {
    remoteCs2 = await loadRemoteState(REMOTE_TABLE, REMOTE_ROW_CS2)
  } catch (error) {
    console.warn(`CS2 state load failed, using defaults: ${error.message}`)
  }
  cs2State = remoteCs2?.users
    ? normalizeCs2State(remoteCs2)
    : normalizeCs2State(loadCs2LocalState())
  if (!remoteStand?.users) {
    await saveRemoteState(REMOTE_TABLE, JSON.stringify(standState))
  }
  if (!remoteCs2?.users) {
    try {
      await saveRemoteState(REMOTE_TABLE, JSON.stringify(cs2State), REMOTE_ROW_CS2)
    } catch (error) {
      console.warn(`CS2 state save failed: ${error.message}`)
    }
  }
  console.log('Persistence: PostgreSQL (DATABASE_URL)')
} else {
  standState = loadState()
  cs2State = normalizeCs2State(loadCs2LocalState())
  console.log('Persistence: local JSON (ephemeral on Render free plan)')
}

state = standState
syncCs2Accounts()

let saveQueue = Promise.resolve()
const saveTimers = { stand: null, cs2: null }

function persistLocal(game, snapshot) {
  try {
    fs.writeFileSync(game === 'cs2' ? CS2_DB_PATH : DB_PATH, snapshot)
  } catch (error) {
    console.error('Local state save failed:', error.message)
  }
}

function scheduleRemoteSave(game) {
  if (!dbPool) return
  if (saveTimers[game]) clearTimeout(saveTimers[game])
  saveTimers[game] = setTimeout(() => {
    saveTimers[game] = null
    const snapshot = JSON.stringify(game === 'cs2' ? cs2State : standState)
    const rowId = game === 'cs2' ? REMOTE_ROW_CS2 : REMOTE_ROW_STAND
    saveQueue = saveQueue
      .then(() => saveRemoteState(REMOTE_TABLE, snapshot, rowId))
      .catch((error) => console.error('PostgreSQL save failed:', error.message))
  }, 250)
}

function saveState() {
  const game = activeGame
  if (game === 'cs2') syncCs2AuthBack()
  persistLocal(game, JSON.stringify(state))
  if (game === 'cs2') persistLocal('stand', JSON.stringify(standState))
  scheduleRemoteSave(game)
  if (game === 'cs2') scheduleRemoteSave('stand')
}

async function flushState() {
  for (const game of ['stand', 'cs2']) {
    if (saveTimers[game]) {
      clearTimeout(saveTimers[game])
      saveTimers[game] = null
      const snapshot = JSON.stringify(game === 'cs2' ? cs2State : standState)
      const rowId = game === 'cs2' ? REMOTE_ROW_CS2 : REMOTE_ROW_STAND
      saveQueue = saveQueue.then(() => saveRemoteState(REMOTE_TABLE, snapshot, rowId))
    }
  }
  await saveQueue.catch(() => {})
  if (dbPool) await dbPool.end().catch(() => {})
}

function useGame(game) {
  if (game === 'cs2') {
    syncCs2Accounts()
    activeGame = 'cs2'
    state = cs2State
    SKINS = CS2_SKINS
    SKIN_BY_ID = CS2_SKIN_BY_ID
    SKINS_BY_PRICE = CS2_SKINS_BY_PRICE
    CASES = CS2_CASES
    CASE_BY_ID = CS2_CASE_BY_ID
    CASE_PAYLOADS = CS2_CASE_PAYLOADS
    GLYPHS = CS2_GLYPHS
    GLYPH_BY_ID = CS2_GLYPH_BY_ID
    GLYPH_PAYLOADS = CS2_GLYPH_PAYLOADS
    RARITY_ORDER = CS2_RARITY_ORDER
    isRareSkin = cs2IsRareSkin
    liveFeed = cs2LiveFeed
  } else {
    activeGame = 'stand'
    state = standState
    SKINS = STAND_SKINS
    SKIN_BY_ID = STAND_SKIN_BY_ID
    SKINS_BY_PRICE = STAND_SKINS_BY_PRICE
    CASES = STAND_CASES
    CASE_BY_ID = STAND_CASE_BY_ID
    CASE_PAYLOADS = STAND_CASE_PAYLOADS
    GLYPHS = STAND_GLYPHS
    GLYPH_BY_ID = STAND_GLYPH_BY_ID
    GLYPH_PAYLOADS = STAND_GLYPH_PAYLOADS
    RARITY_ORDER = STAND_RARITY_ORDER
    isRareSkin = standIsRareSkin
    liveFeed = standLiveFeed
  }
  rarePoolCache.clear()
  normalPoolCache.clear()
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    flushState().finally(() => process.exit(0))
  })
}

function loadSessionSecret() {
  try {
    const existing = fs.readFileSync(SECRET_PATH, 'utf8').trim()
    if (existing.length >= 32) return existing
  } catch {
    /* create below */
  }
  const secret = crypto.randomBytes(48).toString('hex')
  fs.writeFileSync(SECRET_PATH, secret)
  return secret
}

const SESSION_SECRET = process.env.SESSION_SECRET || loadSessionSecret()

function signToken(userId, version = 0) {
  const payload = Buffer.from(
    JSON.stringify({
      uid: userId,
      ver: Math.max(0, Math.trunc(Number(version) || 0)),
      exp: Date.now() + SESSION_TTL_MS,
    }),
  ).toString('base64url')
  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url')
  return `${payload}.${signature}`
}

function verifyToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null
  const [payload, signature] = token.split('.')
  const expected = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url')
  const actualBuffer = Buffer.from(signature || '')
  const expectedBuffer = Buffer.from(expected)
  if (actualBuffer.length !== expectedBuffer.length) return null
  if (!crypto.timingSafeEqual(actualBuffer, expectedBuffer)) return null
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    if (!parsed?.uid || !parsed?.exp || parsed.exp < Date.now()) return null
    return parsed
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ */
/*  Anti-DDoS / suspicious activity                                   */
/* ------------------------------------------------------------------ */

const accountIpActivity = new Map()
const ipViolations = new Map()
const blockedIps = new Map()

function maskIp(ip) {
  if (!ip) return 'unknown'
  if (ip.includes('.')) {
    const parts = ip.split('.')
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.x`
  }
  return `${String(ip).slice(0, 12)}…`
}

function recordIpViolation(req, reason = 'rate_limit') {
  const ip = rateLimitKey(req)
  if (!ip || ip === 'unknown') return
  const now = Date.now()
  let entry = ipViolations.get(ip)
  if (!entry || now - entry.firstAt > SECURITY_VIOLATION_WINDOW_MS) {
    entry = { count: 0, firstAt: now, lastAt: now, reasons: new Set() }
    ipViolations.set(ip, entry)
  }
  entry.count += 1
  entry.lastAt = now
  entry.reasons.add(reason)

  if (entry.count >= SECURITY_IP_VIOLATION_LIMIT) {
    blockedIps.set(ip, now + SECURITY_IP_BLOCK_MS)
    ipViolations.delete(ip)
    console.warn(
      `[security] IP blocked for ${Math.round(SECURITY_IP_BLOCK_MS / 60000)} min: ${maskIp(ip)}`,
    )
    if (blockedIps.size > 5000) {
      for (const [key, until] of blockedIps) {
        if (until <= now) blockedIps.delete(key)
      }
    }
  }

  if (ipViolations.size > 20000) {
    for (const [key, value] of ipViolations) {
      if (now - value.lastAt > SECURITY_VIOLATION_WINDOW_MS) ipViolations.delete(key)
    }
    while (ipViolations.size > 20000) {
      const oldest = ipViolations.keys().next().value
      if (oldest === undefined) break
      ipViolations.delete(oldest)
    }
  }
}

function isIpBlocked(ip) {
  const until = blockedIps.get(ip)
  if (!until) return 0
  if (until <= Date.now()) {
    blockedIps.delete(ip)
    return 0
  }
  return until
}

function clearIpViolations(req) {
  const ip = rateLimitKey(req)
  if (ip) ipViolations.delete(ip)
}

function banAccount(user, reason, ips = []) {
  if (!user || user.banned || user.role === 'owner') return
  user.banned = true
  user.bannedAt = new Date().toISOString()
  user.banReason = reason
  user.bannedIps = [...new Set(ips)].slice(0, 10)
  accountIpActivity.delete(user.id)
  saveState()
  console.warn(`[security] account banned: ${user.username} — ${reason}`)
}

function trackAccountAction(user, req) {
  if (!user || user.role === 'owner') return false
  if (user.banned) return true

  const pathOnly = String(req.originalUrl || '').split('?')[0]
  if (req.method !== 'POST' || !SECURITY_SENSITIVE_PATHS.has(pathOnly)) return false

  const ip = rateLimitKey(req)
  if (!ip) return false
  const now = Date.now()
  let activity = accountIpActivity.get(user.id)
  if (!activity) {
    activity = new Map()
    accountIpActivity.set(user.id, activity)
  }
  for (const [key, at] of activity) {
    if (now - at > SECURITY_WINDOW_MS) activity.delete(key)
  }
  activity.set(ip, now)

  if (activity.size >= SECURITY_ACCOUNT_IP_LIMIT) {
    banAccount(
      user,
      `Действия с ${activity.size} IP за ${Math.round(SECURITY_WINDOW_MS / 60000)} мин`,
      [...activity.keys()],
    )
    return true
  }
  return false
}

function publicSecurity() {
  const now = Date.now()
  const banned = Object.values(state.users)
    .filter((user) => user.banned)
    .slice(0, 100)
    .map((user) => ({
      id: user.id,
      username: user.username,
      role: user.role,
      bannedAt: user.bannedAt || null,
      banReason: user.banReason || '',
      bannedIps: (user.bannedIps || []).slice(0, 10),
    }))

  const activeBlocked = [...blockedIps.entries()].filter(([, until]) => until > now)
  const blockedIpsList = activeBlocked
    .slice(0, 20)
    .map(([ip, until]) => ({ ip, until: new Date(until).toISOString() }))

  // Журнал входов: объединяем личные журналы пользователей и глобальный
  // (в CS2-состоянии глобальный журнал может быть пуст — личные синхронизируются).
  const mergedLogins = []
  for (const user of Object.values(state.users || {})) {
    if (!Array.isArray(user.loginLog)) continue
    for (const entry of user.loginLog) {
      mergedLogins.push({ ...entry, username: entry.username || user.username })
    }
  }
  for (const entry of Array.isArray(state.loginLog) ? state.loginLog : []) {
    mergedLogins.push(entry)
  }
  const seenLoginIds = new Set()
  const loginLog = sanitizeLoginLog(
    mergedLogins
      .filter((entry) => {
        if (!entry || !entry.id || seenLoginIds.has(entry.id)) return false
        seenLoginIds.add(entry.id)
        return true
      })
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
      .slice(0, 40),
    40,
  )

  return {
    banned,
    blockedCount: activeBlocked.length,
    blockedIps: blockedIpsList,
    loginLog,
    limits: {
      accountIpLimit: SECURITY_ACCOUNT_IP_LIMIT,
      windowMinutes: Math.round(SECURITY_WINDOW_MS / 60000),
      ipViolationLimit: SECURITY_IP_VIOLATION_LIMIT,
      ipBlockMinutes: Math.round(SECURITY_IP_BLOCK_MS / 60000),
    },
  }
}

function auth(req, res, next) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  const payload = verifyToken(token)
  const user = payload ? state.users[payload.uid] : null
  if (!user) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Требуется авторизация' } })
  }
  if (Number(payload.ver || 0) !== (Number(user.tokenVersion) || 0)) {
    return res.status(401).json({
      error: {
        code: 'TOKEN_REVOKED',
        message: 'Сессия устарела после смены пароля. Войдите снова.',
      },
    })
  }
  if (user.disabled) {
    return res.status(403).json({
      error: {
        code: 'ACCOUNT_DISABLED',
        message: user.disabledReason || 'Аккаунт отключён',
      },
    })
  }
  if (user.banned) {
    return res.status(403).json({
      error: {
        code: 'ACCOUNT_BANNED',
        message: `Аккаунт заблокирован${user.banReason ? `: ${user.banReason}` : ''}`,
      },
    })
  }
  if (trackAccountAction(user, req)) {
    return res.status(403).json({
      error: {
        code: 'ACCOUNT_BANNED',
        message: 'Аккаунт заблокирован за подозрительную активность с нескольких IP',
      },
    })
  }
  req.user = user
  req.userId = user.id
  next()
}

function getDayInfo(now = new Date()) {
  const reset = new Date(now)
  reset.setHours(24, 0, 0, 0)
  const key = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate(),
  ).padStart(2, '0')}`
  return { key, resetsAt: reset.toISOString() }
}

function ensureDay() {
  const today = getDayInfo()
  let changed = false
  if (state.dayKey !== today.key) {
    state.dayKey = today.key
    state.dailyDistributed = 0
    changed = true
  }
  if (changed) saveState()
  return today
}

const WINTER_WHEEL_DEFS = [
  { id: 'snow', name: 'Снежинка', cost: 5, color: '#7bdcff' },
  { id: 'ice', name: 'Льдинка', cost: 10, color: '#35ff87' },
  { id: 'blizzard', name: 'Метель', cost: 20, color: '#ffcf4d' },
  { id: 'aurora', name: 'Сияние', cost: 40, color: '#c08bff' },
  { id: 'jackpot', name: 'Джекпот', cost: 80, color: '#ff5d7a' },
  { id: 'elite-300', name: 'Элита', cost: 300, color: '#ffd36b', elite: true },
  { id: 'elite-1000', name: 'Легенда', cost: 1000, color: '#ffb347', elite: true },
  { id: 'elite-4000', name: 'Мифик', cost: 4000, color: '#ff7a59', elite: true },
  { id: 'elite-10000', name: 'Абсолют', cost: 10000, color: '#ff4d9d', elite: true },
  {
    id: 'super-100000',
    name: 'Супер',
    cost: 100000,
    color: '#ffd700',
    elite: true,
    super: true,
  },
]
const WINTER_SNOWFLAKE_VALUE_STEP = 15
const WINTER_WHEEL_TARGET_RTP = 0.7
const WINTER_WHEEL_WEIGHT_SCALE = 10000
const WINTER_WHEEL_BANDS = [0.15, 0.25, 0.4, 0.6, 0.9, 1.4, 2.3, 4.5]
const WINTER_ELITE_WHEEL_BANDS = [0.55, 0.75, 1, 1.35, 1.85, 2.7, 4.5, 9]
const WINTER_SUPER_WHEEL_BANDS = [0.7, 0.85, 1, 1.2, 1.5, 2, 3, 5]
const WINTER_WHEEL_PALETTE = [
  '#7bdcff',
  '#35ff87',
  '#bfe9ff',
  '#ffe29a',
  '#9fdcff',
  '#ffcf4d',
  '#c08bff',
  '#ff8b6b',
]
const WINTER_ELITE_PALETTE = [
  '#ffe29a',
  '#ffcf4d',
  '#ffb347',
  '#ff9f43',
  '#ffab5e',
  '#ff8b6b',
  '#ff7a8a',
  '#ff5d9e',
]
const WINTER_SUPER_PALETTE = [
  '#fff3b0',
  '#ffe066',
  '#ffd166',
  '#ffb347',
  '#ff8c42',
  '#ff5d7a',
  '#ff4d9d',
  '#c77dff',
]
const WINTER_WHEEL_EXCLUDED_ITEMS = new Set([
  '',
  'Sticker',
  'Charm',
  'Box',
  'Crate',
  'Case',
  'Weapon Case',
  'Sticker Pack',
  'Charm Pack',
  'Graffiti Pack',
  'GOLD PASS',
])
const winterWheelCache = { key: '', data: null }

function formatWheelShort(value) {
  const num = Number(value) || 0
  if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`
  if (num >= 10000) return `${Math.round(num / 1000)}k`
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`
  return `${Math.round(num)}`
}

function makeWinterWheelWeights(prices, targetValue) {
  const count = prices.length
  if (!count) return []
  const scale = WINTER_WHEEL_WEIGHT_SCALE
  if (count === 1) return [scale]
  if (prices[0] >= targetValue) {
    return prices.map((_, index) =>
      index === 0 ? Math.max(1, scale - (count - 1)) : 1,
    )
  }

  const evAt = (ratio) => {
    let weight = 1
    let weightSum = 0
    let valueSum = 0
    for (let index = 0; index < count; index += 1) {
      if (index > 0) weight /= ratio
      weightSum += weight
      valueSum += prices[index] * weight
    }
    return valueSum / weightSum
  }

  let ratio = 1
  if (evAt(1) > targetValue) {
    let low = 1
    let high = 2
    while (evAt(high) > targetValue && high < 1e9) high *= 2
    for (let step = 0; step < 80; step += 1) {
      const mid = (low + high) / 2
      if (evAt(mid) > targetValue) low = mid
      else high = mid
    }
    ratio = (low + high) / 2
  }

  const raw = []
  let weight = 1
  let rawSum = 0
  for (let index = 0; index < count; index += 1) {
    if (index > 0) weight /= ratio
    raw.push(weight)
    rawSum += weight
  }
  return raw.map((value) =>
    Math.max(1, Math.round((value / rawSum) * scale)),
  )
}

function buildWinterRoulette() {
  const key = activeGame
  if (winterWheelCache.key === key && winterWheelCache.data) return winterWheelCache.data
  const catalog = [...SKINS]
    .filter(
      (skin) =>
        Number(skin.price) > 0 &&
        !WINTER_WHEEL_EXCLUDED_ITEMS.has(String(skin.weapon || '')),
    )
    .sort((a, b) => a.price - b.price || String(a.id).localeCompare(String(b.id)))
  const used = new Set()

  const pickNearest = (targetPrice, usedSet) => {
    if (!catalog.length) return null
    let low = 0
    let high = catalog.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (catalog[mid].price < targetPrice) low = mid + 1
      else high = mid
    }
    let left = low - 1
    let right = low
    while (true) {
      while (left >= 0 && usedSet.has(catalog[left].id)) left -= 1
      while (right < catalog.length && usedSet.has(catalog[right].id)) right += 1
      if (left < 0 && right >= catalog.length) return null
      if (left < 0) return catalog[right]
      if (right >= catalog.length) return catalog[left]
      const leftDistance = Math.abs(catalog[left].price - targetPrice)
      const rightDistance = Math.abs(catalog[right].price - targetPrice)
      return leftDistance <= rightDistance ? catalog[left] : catalog[right]
    }
  }

  const built = new Map()
  const orderedDefs = [...WINTER_WHEEL_DEFS].sort((a, b) => b.cost - a.cost)
  for (const def of orderedDefs) {
    const budget = Math.max(1, def.cost * WINTER_SNOWFLAKE_VALUE_STEP)
    const bands = def.super
      ? WINTER_SUPER_WHEEL_BANDS
      : def.elite
        ? WINTER_ELITE_WHEEL_BANDS
        : WINTER_WHEEL_BANDS
    const usedSet = def.super ? new Set() : used
    const picked = []
    for (const ratio of bands) {
      const skin = pickNearest(budget * ratio, usedSet)
      if (!skin || usedSet.has(skin.id)) continue
      usedSet.add(skin.id)
      picked.push(skin)
    }
    picked.sort((a, b) => a.price - b.price)
    const prices = picked.map((skin) => Number(skin.price) || 0)
    const weights = makeWinterWheelWeights(
      prices,
      budget * WINTER_WHEEL_TARGET_RTP,
    )
    const palette = def.super
      ? WINTER_SUPER_PALETTE
      : def.elite
        ? WINTER_ELITE_PALETTE
        : WINTER_WHEEL_PALETTE
    const prizes = picked.map((skin, index) => ({
      id: `${def.id}-${index}`,
      type: 'skin',
      skinId: skin.id,
      name: skin.name,
      rarity: skin.rarity,
      price: skin.price,
      short: formatWheelShort(skin.price),
      color: palette[index % palette.length],
      weight: weights[index] || 1,
    }))
    built.set(def.id, {
      id: def.id,
      name: def.name,
      cost: def.cost,
      color: def.color,
      elite: Boolean(def.elite),
      super: Boolean(def.super),
      prizes,
    })
  }

  const baseDefs = WINTER_WHEEL_DEFS.filter((def) => !def.elite)
  const baseIndex = new Map(baseDefs.map((def, index) => [def.id, index]))
  const wheels = WINTER_WHEEL_DEFS.map((def) => ({
    ...built.get(def.id),
    description: def.super
      ? 'супер-колесо · только топ-скины'
      : def.elite
        ? 'элитное колесо · топ-скины'
        : `${(baseIndex.get(def.id) ?? 0) + 1} из ${baseDefs.length} · призы-скины`,
  }))

  const data = { wheels }
  winterWheelCache.key = key
  winterWheelCache.data = data
  return data
}

function winterEventInfo(now = new Date()) {
  const month = now.getMonth()
  const date = now.getDate()
  const active = month === 10 || month === 11 || (month === 0 && date <= 15)
  const endYear = month === 0 ? now.getFullYear() : now.getFullYear() + 1
  const endsAt = new Date(`${endYear}-01-15T23:59:59+03:00`).toISOString()
  const winterCase =
    activeGame === 'stand'
      ? CASE_BY_ID.get('frost') || CASES.find((item) => item.price > 0)
      : (() => {
          const paid = CASES.filter((item) => item.price > 0)
          return paid[Math.min(4, paid.length - 1)] || CASES[0]
        })()
  return {
    id: 'winter-event',
    name: 'Снежный ивент',
    active,
    depositBonusPercent: active ? 10 : 0,
    endsAt,
    season: endYear,
    description: 'Снежная коллекция, +10% к пополнению, снежинки за кейсы и зимние награды.',
    rewards: [
      {
        id: 'snow-gold-small',
        threshold: 10,
        type: 'gold',
        amount: 500,
        title: 'Снежный бонус',
        description: 'Пополнение баланса',
      },
      {
        id: 'snow-case',
        threshold: 50,
        type: 'case',
        caseId: winterCase?.id || '',
        caseName: winterCase?.name || 'Зимний кейс',
        title: winterCase?.name ? `Кейс «${winterCase.name}»` : 'Бесплатный кейс',
        description: 'Бесплатное открытие кейса',
      },
      {
        id: 'snow-gold-big',
        threshold: 100,
        type: 'gold',
        amount: 5000,
        title: 'Большой снежный бонус',
        description: 'Крупное пополнение баланса',
      },
    ],
    roulette: buildWinterRoulette(),
  }
}

const WINTER_SNOWFLAKE_RATES = {
  Common: 1,
  Uncommon: 1,
  Rare: 2,
  Epic: 4,
  Legendary: 7,
  Arcane: 10,
  Nameless: 10,
  'Consumer Grade': 1,
  'Industrial Grade': 1,
  'Mil-Spec Grade': 2,
  Restricted: 3,
  Classified: 4,
  Covert: 7,
  Extraordinary: 10,
  Contraband: 10,
}

function winterSnowflakesForRarity(rarity) {
  return WINTER_SNOWFLAKE_RATES[rarity] || 1
}

function winterSnowflakesForValue(value) {
  const price = Math.max(0, Number(value) || 0)
  return Math.floor(price / WINTER_SNOWFLAKE_VALUE_STEP)
}

function winterSnowflakesForDrop(skin) {
  return winterSnowflakesForRarity(skin?.rarity) + winterSnowflakesForValue(skin?.price)
}

function ensureWinterEvent(user) {
  const { season } = winterEventInfo()
  if (
    !user.winterEvent ||
    typeof user.winterEvent !== 'object' ||
    Array.isArray(user.winterEvent) ||
    user.winterEvent.season !== season
  ) {
    user.winterEvent = { season, snowflakes: 0, totalEarned: 0, claimed: [] }
  }
  user.winterEvent.snowflakes = Math.max(
    0,
    Math.trunc(Number(user.winterEvent.snowflakes) || 0),
  )
  user.winterEvent.totalEarned = Math.max(
    user.winterEvent.snowflakes,
    Math.trunc(Number(user.winterEvent.totalEarned) || 0),
  )
  user.winterEvent.claimed = Array.isArray(user.winterEvent.claimed)
    ? [...new Set(user.winterEvent.claimed.map(String))]
    : []
  return user.winterEvent
}

function awardWinterSnowflakes(user, amount) {
  if (!winterEventInfo().active) return 0
  const gain = Math.max(0, Math.trunc(Number(amount) || 0))
  if (!gain) return 0
  const progress = ensureWinterEvent(user)
  progress.snowflakes += gain
  progress.totalEarned += gain
  return gain
}

function publicPromos(user) {
  const seenAt = user.promoSeenAt ? new Date(user.promoSeenAt).getTime() : 0
  // Чит-коды на гарантированные апгрейды не светим в общем списке —
  // их видит только владелец, остальные могут активировать по коду.
  const list = [...state.promos]
    .filter(
      (promo) =>
        promo.type !== 'guaranteed_upgrades' || user.role === 'owner',
    )
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((promo) => {
      const usedCount = Array.isArray(promo.usedBy) ? promo.usedBy.length : 0
      const remaining = Math.max(0, promo.maxUses - usedCount)
      const caseConfig = promo.type === 'case' ? CASE_BY_ID.get(promo.caseId) : null
      return {
        id: promo.id,
        code: promo.code,
        type: promo.type || 'gold',
        amount: promo.type === 'gold' ? promo.amount : 0,
        percent: promo.type === 'deposit_percent' ? promo.percent : 0,
        upgrades: promo.type === 'guaranteed_upgrades' ? promo.upgrades : 0,
        caseId: promo.type === 'case' ? promo.caseId : '',
        caseName: caseConfig?.name || (promo.type === 'case' ? 'Кейс' : ''),
        maxUses: promo.maxUses,
        usedCount,
        remaining,
        createdBy: promo.createdBy,
        createdAt: promo.createdAt,
        activated: Array.isArray(user.activatedPromos) && user.activatedPromos.includes(promo.id),
        exhausted: remaining <= 0,
      }
    })
  return {
    list,
    unseenCount: list.filter((promo) => new Date(promo.createdAt).getTime() > seenAt).length,
    canCreate: user.role === 'owner',
    canRequest: user.role === 'admin',
    isOwner: user.role === 'owner',
  }
}

function publicApplication(application) {
  return {
    id: application.id,
    type: application.type,
    username: application.username,
    status: application.status,
    createdAt: application.createdAt,
    reviewedAt: application.reviewedAt || null,
    reviewedBy: application.reviewedBy || null,
    message: application.message || '',
    amount: application.amount || 0,
    promo: application.promo ? { ...application.promo } : null,
    result: application.result || null,
    reviewNote: application.reviewNote || '',
  }
}

function publicApplications(user) {
  const mine = state.applications
    .filter((application) => application.userId === user.id)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map(publicApplication)

  const isOwner = user.role === 'owner'
  const pending = isOwner
    ? state.applications
        .filter((application) => application.status === 'pending')
        .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
        .map(publicApplication)
    : []
  const history = isOwner
    ? state.applications
        .filter((application) => application.status !== 'pending')
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, 100)
        .map(publicApplication)
    : []

  const hasPending = (type) =>
    mine.some((application) => application.type === type && application.status === 'pending')
  const daily = buildDaily()

  return {
    mine,
    pending,
    history,
    pendingCount: pending.length,
    dailyRemaining: daily.remaining,
    maxGoldRequest: MAX_GOLD_REQUEST,
    security: isOwner ? publicSecurity() : null,
    can: {
      admin: user.role === 'player' && !hasPending('admin'),
      gold: user.role === 'player' && daily.remaining <= 0 && !hasPending('gold'),
      promo: user.role === 'admin' && !hasPending('promo'),
    },
  }
}

function pushApplication(application) {
  state.applications.unshift(application)
  if (state.applications.length > APPLICATION_HISTORY_LIMIT) {
    state.applications.length = APPLICATION_HISTORY_LIMIT
  }
}

function parsePromoRequest(body = {}) {
  const type =
    body?.type === 'deposit_percent'
      ? 'deposit_percent'
      : body?.type === 'guaranteed_upgrades'
        ? 'guaranteed_upgrades'
        : body?.type === 'case'
          ? 'case'
          : 'gold'
  let amount = 0
  let percent = 0
  let upgrades = 0
  let caseId = ''

  if (type === 'gold') {
    amount = Math.floor(Number(body?.amount))
    if (!Number.isFinite(amount) || amount <= 0 || amount > PROMO_MAX_AMOUNT) {
      return {
        ok: false,
        code: 'BAD_AMOUNT',
        message: `Награда должна быть от 1 до ${formatGold(PROMO_MAX_AMOUNT)}`,
      }
    }
  } else if (type === 'deposit_percent') {
    percent = Math.trunc(Number(body?.percent))
    if (!Number.isFinite(percent) || percent < 1 || percent > PROMO_MAX_PERCENT) {
      return {
        ok: false,
        code: 'BAD_PERCENT',
        message: `Процент должен быть от 1 до ${PROMO_MAX_PERCENT}`,
      }
    }
  } else if (type === 'guaranteed_upgrades') {
    upgrades = Math.trunc(Number(body?.upgrades))
    if (!Number.isFinite(upgrades) || upgrades < 1 || upgrades > PROMO_MAX_GUARANTEED_UPGRADES) {
      return {
        ok: false,
        code: 'BAD_UPGRADES',
        message: `Гарантированных апгрейдов: от 1 до ${PROMO_MAX_GUARANTEED_UPGRADES}`,
      }
    }
  } else {
    caseId = String(body?.caseId || '').trim()
    if (!caseId || !CASE_BY_ID.has(caseId)) {
      return {
        ok: false,
        code: 'BAD_CASE',
        message: 'Выберите кейс для промокода',
      }
    }
  }

  const maxUses = Math.trunc(Number(body?.maxUses) || 100)
  if (maxUses < 1 || maxUses > PROMO_MAX_USES) {
    return {
      ok: false,
      code: 'BAD_USES',
      message: `Количество активаций: от 1 до ${PROMO_MAX_USES}`,
    }
  }

  const code = String(body?.code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 24)

  return { ok: true, type, amount, percent, upgrades, caseId, maxUses, code }
}

function createPromoFromRequest(input = {}, createdBy) {
  let code = input.code
  if (!code) {
    const prefix =
      input.type === 'deposit_percent'
        ? 'BOOST'
        : input.type === 'guaranteed_upgrades'
          ? 'CHEAT'
          : input.type === 'case'
            ? 'CASE'
            : 'WINTER'
    code = `${prefix}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`
  }
  if (state.promos.some((promo) => promo.code === code)) {
    return { ok: false, code: 'DUPLICATE_CODE', message: 'Такой промокод уже существует' }
  }

  const promo = makePromo(code, {
    type: input.type,
    amount: input.amount,
    percent: input.percent,
    upgrades: input.upgrades,
    caseId: input.caseId,
    maxUses: input.maxUses,
    createdBy,
  })
  state.promos.unshift(promo)
  return { ok: true, promo }
}

function hydrateInventoryItem(entry) {
  const skin = SKIN_BY_ID.get(entry.skinId)
  if (!skin) return null
  return {
    ...skin,
    instanceId: entry.instanceId,
    obtainedAt: entry.obtainedAt,
  }
}

function publicInventory(user) {
  return [...(user.inventory || [])]
    .map(hydrateInventoryItem)
    .filter(Boolean)
    .sort((a, b) => new Date(b.obtainedAt) - new Date(a.obtainedAt))
}

function publicPity(user) {
  const source = user.pity && typeof user.pity === 'object' ? user.pity : {}
  const result = {}
  for (const [caseId, value] of Object.entries(source)) {
    const dry = Math.max(0, Math.min(PITY_MAX_DRY, Math.trunc(Number(value) || 0)))
    if (!dry) continue
    result[caseId] = {
      dry,
      bonusChance: Math.min(100, dry * PITY_STEP * 100),
      guaranteedAt: PITY_MAX_DRY,
    }
  }
  return result
}

function makeValuePool(targetValue) {
  const target = Math.max(1, Number(targetValue) || 1)
  const min = Math.max(1, target * 0.35)
  const max = Math.max(min + 1, target * 2.4)
  let candidates = SKINS.filter((skin) => skin.price >= min && skin.price <= max)
  if (!candidates.length) {
    candidates = [...SKINS]
      .sort((a, b) => Math.abs(a.price - target) - Math.abs(b.price - target))
      .slice(0, 40)
  }
  const entries = candidates.map((skin) => {
    const spread = (skin.price - target) / Math.max(target * 0.55, 1)
    const weight = Math.exp(-(spread * spread)) + 0.015
    return [skin.id, Math.max(1, Math.round(weight * 1e6))]
  })
  return entries.length ? entries : [...SKINS].slice(0, 20).map((skin) => [skin.id, 1])
}

const STAND_SKINS_BY_PRICE = [...STAND_SKINS].sort(
  (a, b) => a.price - b.price || String(a.id).localeCompare(String(b.id)),
)
let SKINS_BY_PRICE = STAND_SKINS_BY_PRICE

function pickNearestSkinByPrice(targetValue) {
  const target = Math.max(1, Number(targetValue) || 1)
  let lo = 0
  let hi = SKINS_BY_PRICE.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (SKINS_BY_PRICE[mid].price < target) lo = mid + 1
    else hi = mid - 1
  }
  const candidates = []
  if (lo < SKINS_BY_PRICE.length) candidates.push(SKINS_BY_PRICE[lo])
  if (lo > 0) candidates.push(SKINS_BY_PRICE[lo - 1])
  if (!candidates.length) return SKINS_BY_PRICE[SKINS_BY_PRICE.length - 1] || null
  candidates.sort(
    (a, b) => Math.abs(a.price - target) - Math.abs(b.price - target) || a.price - b.price,
  )
  return candidates[0]
}

function glyphUpgradeChance(basePrice, targetPrice) {
  const base = Math.max(0, Number(basePrice) || 0)
  const target = Math.max(1, Number(targetPrice) || 1)
  const chance = (base / target) * 100 * GLYPH_UPGRADE_EDGE
  return Math.round(Math.min(95, Math.max(0.01, chance)) * 100) / 100
}

function upgradeChancesFor(skin) {
  const price = Math.max(0, Number(skin?.price) || 0)
  return Object.fromEntries(
    GLYPH_UPGRADE_MULTIPLIERS.map((multiplier) => {
      const target = pickNearestSkinByPrice(price * multiplier)
      return [multiplier, glyphUpgradeChance(price, target?.price ?? price)]
    }),
  )
}

function glyphDropWeight(ratio) {
  const main = Math.exp(
    -0.5 * Math.pow((Math.log(ratio) - Math.log(0.55)) / 0.38, 2),
  )
  const near = 0.6 * Math.exp(
    -0.5 * Math.pow((Math.log(ratio) - Math.log(0.95)) / 0.16, 2),
  )
  const tail =
    ratio >= 1.2 ? 0.12 * Math.exp(-(ratio - 1.2) / 1.8) : 0
  return main + near + tail
}

function buildGlyphDropPool(cost, bank, targetRtp = GLYPH_TARGET_RTP) {
  const entries = []
  for (const skin of SKINS) {
    const ratio = skin.price / cost
    if (ratio < GLYPH_MIN_RATIO || ratio > GLYPH_MAX_RATIO) continue
    // Анти-минус: дорогой дроп не может выпасть, если банк не покроет
    // превышение его цены над ставкой.
    if (skin.price - cost > bank) continue
    const base = glyphDropWeight(ratio)
    if (base <= 0) continue
    entries.push({ skin, base, profit: skin.price > cost })
  }
  if (!entries.length) return []

  const expectedRatio = (boost) => {
    let total = 0
    let value = 0
    for (const entry of entries) {
      const weight = entry.base * (entry.profit ? boost : 1)
      total += weight
      value += weight * (entry.skin.price / cost)
    }
    return total > 0 ? value / total : 0
  }

  let lo = 0.0001
  let hi = 10000
  for (let index = 0; index < 60; index += 1) {
    const mid = (lo + hi) / 2
    if (expectedRatio(mid) < targetRtp) lo = mid
    else hi = mid
  }
  const boost = (lo + hi) / 2
  return entries.map((entry) => [
    entry.skin,
    entry.base * (entry.profit ? boost : 1),
  ])
}

function rollGlyphDrop(deck) {
  const cost = Math.max(1, Number(deck.price) || 1)
  const bank = Math.max(0, Number(state.glyphBank) || 0)
  const targetRtp = Number.isFinite(Number(deck.targetRtp))
    ? Number(deck.targetRtp)
    : GLYPH_TARGET_RTP
  const pool = buildGlyphDropPool(cost, bank, targetRtp)
  let skin = null

  if (pool.length) {
    const weighted = pool.map(([item, weight]) => [
      item,
      Math.max(1, Math.round(weight * 1e6)),
    ])
    const total = weighted.reduce((sum, [, weight]) => sum + weight, 0)
    let cursor = crypto.randomInt(0, total)
    for (const [item, weight] of weighted) {
      if (cursor < weight) {
        skin = item
        break
      }
      cursor -= weight
    }
    if (!skin) skin = weighted[weighted.length - 1][0]
  }

  if (!skin) {
    const fallback = SKINS.filter(
      (item) =>
        item.price >= cost * GLYPH_MIN_RATIO &&
        item.price <= cost * GLYPH_MAX_RATIO &&
        item.price - cost <= bank,
    ).sort((a, b) => a.price - b.price)
    skin = fallback[0] || SKINS[0]
  }

  state.glyphBank = Math.max(0, roundGold(bank + cost - skin.price))
  return skin
}

function publicGlyphDrop(user) {
  const session = user.glyphDrop
  const drops = Array.isArray(session?.drops) ? session.drops : []
  if (!drops.length) return null
  const count = Math.max(1, Math.trunc(Number(session.count) || drops.length))
  const spent = roundGold(Math.max(0, Number(session.spent) || 0))
  const cardPrice = roundGold(spent / count)
  const publicDrops = drops
    .map((drop) => {
      if (!drop?.currentDrop) return null
      const skin = SKIN_BY_ID.get(drop.currentDrop.id) || drop.currentDrop
      const net = roundGold(skin.price - cardPrice)
      return {
        id: drop.id,
        currentDrop: { ...skin },
        rollId: drop.rollId || null,
        failed: Boolean(drop.failed),
        compensation: roundGold(Math.max(0, Number(drop.compensation) || 0)),
        upgradeChances: Object.fromEntries(
          GLYPH_UPGRADE_MULTIPLIERS.map((multiplier) => {
            const target = pickNearestSkinByPrice(skin.price * multiplier)
            return [multiplier, glyphUpgradeChance(skin.price, target?.price ?? skin.price)]
          }),
        ),
        net,
        netPercent: cardPrice > 0 ? roundGold((net / cardPrice) * 100) : 0,
      }
    })
    .filter(Boolean)
  if (!publicDrops.length) return null

  return {
    id: session.id,
    deckId: session.deckId,
    deckName: session.deckName,
    spent,
    cardPrice,
    count,
    remaining: publicDrops.filter((drop) => !drop.failed).length,
    attemptsLeft: Math.max(
      0,
      Math.min(
        GLYPH_REROLLS,
        Number.isFinite(Number(session.attemptsLeft))
          ? Math.trunc(Number(session.attemptsLeft))
          : GLYPH_REROLLS,
      ),
    ),
    attemptsTotal: GLYPH_REROLLS,
    drops: publicDrops,
    createdAt: session.createdAt || null,
  }
}

function publicUser(user) {
  const now = Date.now()
  const daily = ensureDay()
  const lastFreeCase = user.lastFreeCaseAt ? new Date(user.lastFreeCaseAt).getTime() : 0
  const isAdmin = user.role === 'admin'
  const freeCaseReady = isAdmin || !lastFreeCase || now - lastFreeCase >= FREE_CASE_COOLDOWN_MS
  const nextFreeCaseAt = lastFreeCase ? new Date(lastFreeCase + FREE_CASE_COOLDOWN_MS).toISOString() : null

  return {
    id: user.id,
    username: user.username,
    role: user.role,
    balance: roundGold(user.balance),
    inventory: publicInventory(user),
    pity: publicPity(user),
    freeCaseReady,
    nextFreeCaseAt: isAdmin ? null : nextFreeCaseAt,
    unlimitedFreeCase: isAdmin,
    dailyLimit: daily,
    depositBoost: user.depositBoost || null,
    guaranteedUpgrades: Math.max(
      0,
      Math.trunc(Number(user.guaranteedUpgrades) || 0),
    ),
    freeCaseCredits: { ...(user.freeCaseCredits || {}) },
    winterEvent: (() => {
      const progress = ensureWinterEvent(user)
      return {
        season: progress.season,
        snowflakes: progress.snowflakes,
        totalEarned: progress.totalEarned,
        claimed: [...progress.claimed],
      }
    })(),
    glyphDrop: publicGlyphDrop(user),
    loginLog: sanitizeLoginLog(user.loginLog, 12),
    createdAt: user.createdAt,
    serverTime: new Date().toISOString(),
  }
}

function buildDaily() {
  ensureDay()
  const { key, resetsAt } = getDayInfo()
  const distributed = roundGold(Math.min(DAILY_LIMIT, Number(state.dailyDistributed || 0)))
  return {
    limit: DAILY_LIMIT,
    distributed,
    remaining: Math.max(0, roundGold(DAILY_LIMIT - distributed)),
    resetsAt,
    dayKey: key,
  }
}

function makeInventoryEntry(skin) {
  return {
    instanceId: crypto.randomUUID(),
    skinId: skin.id,
    obtainedAt: new Date().toISOString(),
  }
}

function pushCaseHistory(user, config, skin, instanceId) {
  user.history.cases.unshift({
    id: crypto.randomUUID(),
    caseId: config.id,
    caseName: config.name,
    skin: { ...skin },
    instanceId,
    at: new Date().toISOString(),
  })
  user.history.cases = user.history.cases.slice(0, HISTORY_LIMIT)
}

function pushUpgradeHistory(user, payload) {
  user.history.upgrades.unshift({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    ...payload,
  })
  user.history.upgrades = user.history.upgrades.slice(0, HISTORY_LIMIT)
}

function pushCraftHistory(user, payload) {
  user.history.crafts.unshift({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    ...payload,
  })
  user.history.crafts = user.history.crafts.slice(0, HISTORY_LIMIT)
}

function pushBattleHistory(user, payload) {
  user.history.battles.unshift({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    ...payload,
  })
  user.history.battles = user.history.battles.slice(0, HISTORY_LIMIT)
}

/* ------------------------------------------------------------------ */
/*  Contracts (craft 3–10 same-rarity skins into the next rarity)      */
/* ------------------------------------------------------------------ */

function nextRarityOf(rarity) {
  const index = RARITY_ORDER.indexOf(rarity)
  if (index < 0 || index + 1 >= RARITY_ORDER.length) return null
  return RARITY_ORDER[index + 1]
}

function buildCraftPlan(user, rawIds) {
  const ids = Array.isArray(rawIds) ? rawIds.map(String) : []
  const unique = [...new Set(ids)]
  if (unique.length !== ids.length) {
    return { ok: false, code: 'DUPLICATE_ITEMS', message: 'Один и тот же предмет выбран дважды' }
  }
  if (unique.length < CRAFT_MIN_ITEMS || unique.length > CRAFT_MAX_ITEMS) {
    return {
      ok: false,
      code: 'BAD_COUNT',
      message: `Для контракта нужно от ${CRAFT_MIN_ITEMS} до ${CRAFT_MAX_ITEMS} предметов`,
    }
  }

  const entries = unique.map((instanceId) => user.inventory.find((item) => item.instanceId === instanceId))
  if (entries.some((entry) => !entry)) {
    return { ok: false, code: 'ITEM_NOT_FOUND', message: 'Предметы не найдены в инвентаре' }
  }

  const skins = entries.map((entry) => SKIN_BY_ID.get(entry.skinId))
  if (skins.some((skin) => !skin)) {
    return { ok: false, code: 'SKIN_NOT_FOUND', message: 'Скин не найден в каталоге' }
  }

  const rarity = skins[0].rarity
  if (skins.some((skin) => skin.rarity !== rarity)) {
    return { ok: false, code: 'DIFFERENT_RARITY', message: 'Все предметы должны быть одной редкости' }
  }
  if (!RARITY_ORDER.includes(rarity)) {
    return {
      ok: false,
      code: 'NOT_CRAFTABLE',
      message: 'Кейсы, наборы и пропуска нельзя использовать в крафте',
    }
  }

  const outputRarity = nextRarityOf(rarity)
  if (!outputRarity) {
    return { ok: false, code: 'MAX_RARITY', message: 'Nameless — максимальная редкость, крафт выше невозможен' }
  }

  const candidates = SKINS.filter((skin) => skin.rarity === outputRarity)
  if (!candidates.length) {
    return { ok: false, code: 'NO_TARGETS', message: 'Для этой редкости нет целей крафта' }
  }

  const count = skins.length
  const totalValue = roundGold(skins.reduce((sum, skin) => sum + skin.price, 0))
  const stability = (count - CRAFT_MIN_ITEMS) / (CRAFT_MAX_ITEMS - CRAFT_MIN_ITEMS)

  // Контракт окупается примерно в одном случае из трёх. Исходы делим на две
  // группы: предметы следующей редкости дороже вложения (профит) и дешевле
  // (убыток). Профитной группе достаётся 1/3 вероятности, убыточной — 2/3.
  // Чем выше стабильность (больше предметов), тем уже окно значений.
  const winners = candidates.filter((skin) => skin.price >= totalValue)
  const losers = candidates.filter((skin) => skin.price < totalValue)

  const winShare = winners.length && losers.length ? CRAFT_PROFIT_CHANCE : winners.length ? 1 : 0
  const winCount = Math.max(1, Math.round(2 - stability))
  const loseCount = Math.max(2, Math.round(4 - stability * 2))

  const winTarget = totalValue * (1.12 - 0.05 * stability)
  const loseTarget = totalValue * (0.62 + 0.18 * stability)
  const sigma = Math.max(0.5, totalValue * (0.34 - 0.16 * stability))

  const nearest = (pool, target, size) =>
    [...pool]
      .sort((a, b) => Math.abs(a.price - target) - Math.abs(b.price - target))
      .slice(0, Math.max(1, Math.min(size, pool.length)))

  const weightFor = (skin, target) => {
    const distance = (skin.price - target) / sigma
    return 1 / (1 + distance * distance)
  }

  const winRows = nearest(winners, winTarget, winCount).map((skin) => ({
    skin,
    weight: weightFor(skin, winTarget),
  }))
  const loseRows = nearest(losers, loseTarget, loseCount).map((skin) => ({
    skin,
    weight: weightFor(skin, loseTarget),
  }))

  const possible = []
  if (winRows.length) {
    const sum = winRows.reduce((total, row) => total + row.weight, 0)
    for (const row of winRows) {
      possible.push({ skin: row.skin, chance: (row.weight / sum) * winShare * 100 })
    }
  }
  if (loseRows.length) {
    const sum = loseRows.reduce((total, row) => total + row.weight, 0)
    for (const row of loseRows) {
      possible.push({ skin: row.skin, chance: (row.weight / sum) * (1 - winShare) * 100 })
    }
  }
  possible.sort((a, b) => b.chance - a.chance)

  const averageValue = roundGold(
    possible.reduce((sum, row) => sum + row.skin.price * (row.chance / 100), 0),
  )
  const profitChance = roundGold(
    possible.reduce(
      (sum, row) => sum + (row.skin.price >= totalValue ? row.chance : 0),
      0,
    ),
  )

  return {
    ok: true,
    entries,
    skins,
    rarity,
    outputRarity,
    count,
    totalValue,
    stability: Math.round(stability * 100),
    target: roundGold(winTarget),
    minValue: Math.min(...possible.map((row) => row.skin.price)),
    maxValue: Math.max(...possible.map((row) => row.skin.price)),
    averageValue,
    profitChance,
    possible,
    selection: possible.map((row) => ({ skin: row.skin, weight: row.chance })),
  }
}

function publicCraftPlan(plan) {
  return {
    rarity: plan.rarity,
    nextRarity: plan.outputRarity,
    count: plan.count,
    totalValue: plan.totalValue,
    stability: plan.stability,
    target: plan.target,
    minValue: plan.minValue,
    maxValue: plan.maxValue,
    averageValue: plan.averageValue,
    profitChance: plan.profitChance,
    possible: plan.possible.slice(0, 6),
  }
}

function rollCraftOutcome(plan) {
  const roll = crypto.randomInt(0, 1000000) / 10000
  let cursor = 0
  for (const row of plan.possible) {
    cursor += row.chance
    if (roll <= cursor) return row.skin
  }
  return plan.possible[plan.possible.length - 1].skin
}

/* ------------------------------------------------------------------ */
/*  Case battles (1v1, winner takes both pots)                         */
/* ------------------------------------------------------------------ */

function makeBattleOpponent(type) {
  const name = BATTLE_NAMES[crypto.randomInt(0, BATTLE_NAMES.length)]
  return {
    name,
    type: type === 'player' ? 'player' : 'bot',
    label: type === 'player' ? 'Онлайн-игрок' : 'Бот',
  }
}

function makeUpgradeBattleOpponents(count) {
  const names = [...BATTLE_NAMES]
  for (let index = names.length - 1; index > 0; index -= 1) {
    const swapIndex = crypto.randomInt(0, index + 1)
    ;[names[index], names[swapIndex]] = [names[swapIndex], names[index]]
  }
  return names.slice(0, Math.max(0, count)).map((name, index) => ({
    id: `opponent-${index + 1}`,
    name,
    isPlayer: false,
    label: 'Игрок',
  }))
}

function nextUpgradeBattleSkin(current) {
  const price = Math.max(0, Number(current?.price) || 0)
  const pool = Array.isArray(SKINS_BY_PRICE) ? SKINS_BY_PRICE : []
  if (!pool.length || !current) return current
  const target = Math.max(price + 0.01, price * UPGRADE_BATTLE_VALUE_MULTIPLIER)
  let low = 0
  let high = pool.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (pool[mid].price <= price || pool[mid].id === current.id) low = mid + 1
    else high = mid
  }
  const candidates = []
  for (let index = low; index < Math.min(pool.length, low + 6); index += 1) {
    const candidate = pool[index]
    if (candidate.price > price && candidate.id !== current.id) candidates.push(candidate)
  }
  if (!candidates.length) return current
  candidates.sort(
    (a, b) => Math.abs(a.price - target) - Math.abs(b.price - target) || a.price - b.price,
  )
  return candidates[0]
}

/* ------------------------------------------------------------------ */
/*  Presence & live drop feed                                          */
/* ------------------------------------------------------------------ */

const presence = new Map()

function touchPresence(key) {
  if (!key) return
  presence.set(key, Date.now())
}

function onlineCount() {
  const cutoff = Date.now() - PRESENCE_TTL_MS
  let count = 0
  for (const [key, seenAt] of presence) {
    if (seenAt >= cutoff) count += 1
    else presence.delete(key)
  }
  return count
}

const standLiveFeed = []
const cs2LiveFeed = []
let liveFeed = standLiveFeed

function pushLiveDrop(user, skin, source = 'case') {
  // Скрытые аккаунты (owner/admin) не светятся в публичной ленте дропов.
  if (user.role === 'owner' || user.role === 'admin') return
  liveFeed.unshift({
    id: crypto.randomUUID(),
    userName: user.username,
    mine: true,
    source,
    skin,
    at: new Date().toISOString(),
  })
  liveFeed = liveFeed.slice(0, 30)
}

/* ------------------------------------------------------------------ */
/*  Express app                                                        */
/* ------------------------------------------------------------------ */

const app = express()
app.disable('x-powered-by')
// На Render перед приложением один прокси. trust proxy = 1 заставляет Express
// брать реальный IP из X-Forwarded-For, но не доверять подделанному левому значению.
const TRUST_PROXY = Number(process.env.TRUST_PROXY || 1)
app.set('trust proxy', Number.isFinite(TRUST_PROXY) ? TRUST_PROXY : 1)
app.use(express.json({ limit: '64kb' }))

const IS_PRODUCTION = process.env.NODE_ENV === 'production'

// HTTPS: за HTTPS-прокси (Render) HTTP-запросы редиректятся, API — отклоняется.
// Health-check не трогаем, чтобы не ломать проверку доступности.
app.use((req, res, next) => {
  const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https'
  const isHealth = String(req.originalUrl || '').split('?')[0] === '/api/health'
  if (FORCE_HTTPS && !isHttps && !isHealth) {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const host = String(req.headers.host || '').replace(/[^a-zA-Z0-9.:\-[\]]/g, '')
      if (host) return res.redirect(308, `https://${host}${req.originalUrl || '/'}`)
    }
    return res
      .status(403)
      .json({ error: { code: 'HTTPS_REQUIRED', message: 'Требуется защищённое соединение HTTPS' } })
  }
  next()
})

// Заголовки безопасности: запрет встраивания во фреймы, MIME-sniffing,
// строгий CSP без inline-скриптов (в dev — мягче, чтобы работал Vite HMR).
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()')
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')

  const csp = IS_PRODUCTION
    ? [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' data: blob: https:",
        "media-src 'self' data: blob:",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join('; ')
    : [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' data: blob: https:",
        "media-src 'self' data: blob:",
        "connect-src 'self' ws: wss:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join('; ')
  res.setHeader('Content-Security-Policy', csp)

  const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https'
  if (isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }
  if (String(req.path || '').startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store')
  }
  next()
})

// CORS: по умолчанию только same-origin. Чужие origin не получают
// Access-Control-Allow-Origin; отдельные источники задаются через ALLOWED_ORIGINS.
app.use((req, res, next) => {
  touchPresence(req.ip || req.socket?.remoteAddress || 'unknown')
  const origin = req.headers.origin ? String(req.headers.origin).replace(/\/$/, '') : ''
  const allowed = Boolean(origin) && ALLOWED_ORIGINS.has(origin)
  if (allowed) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  }
  if (req.method === 'OPTIONS') {
    return allowed ? res.sendStatus(204) : res.sendStatus(403)
  }
  next()
})

function sendError(res, status, code, message, extra = {}) {
  return res.status(status).json({ error: { code, message }, ...extra })
}

/* ------------------------------------------------------------------ */
/*  Rate limit (per IP, fixed one-minute window)                      */
/* ------------------------------------------------------------------ */

function rateLimitKey(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown'
}

function createRateLimiter({ name, windowMs = 60_000, max, skipInner = true }) {
  const buckets = new Map()
  let lastSweep = Date.now()

  return function rateLimiter(req, res, next) {
    if (req.method === 'OPTIONS') return next()
    // Внутренний проход /api/cs2/* не должен считать общий лимит дважды,
    // но action-лимитер обязан срабатывать и для CS2-маршрутов.
    if (skipInner && req.__cs2Inner) return next()

    const now = Date.now()
    if (now - lastSweep >= windowMs) {
      for (const [key, bucket] of buckets) {
        if (bucket.resetAt <= now) buckets.delete(key)
      }
      lastSweep = now
    }

    const key = `${name}:${rateLimitKey(req)}`
    let bucket = buckets.get(key)
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs }
      buckets.set(key, bucket)
      // Не позволяем Map расти бесконечно при большом числе адресов.
      if (buckets.size > 20_000) {
        for (const [oldKey, oldBucket] of buckets) {
          if (oldBucket.resetAt <= now) buckets.delete(oldKey)
        }
        while (buckets.size > 20_000) {
          const oldestKey = buckets.keys().next().value
          if (oldestKey === undefined) break
          buckets.delete(oldestKey)
        }
      }
    }

    bucket.count += 1
    const remaining = Math.max(0, max - bucket.count)
    res.setHeader('X-RateLimit-Limit', String(max))
    res.setHeader('X-RateLimit-Remaining', String(remaining))
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)))

    if (bucket.count > max) {
      recordIpViolation(req, `${name}_limit`)
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))
      res.setHeader('Retry-After', String(retryAfter))
      return res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: `Слишком много запросов. Попробуйте через ${retryAfter} сек.`,
        },
      })
    }

    return next()
  }
}

const apiRateLimiter = createRateLimiter({ name: 'api', max: RATE_LIMIT_API_PER_MIN })
const authRateLimiter = createRateLimiter({ name: 'auth', max: RATE_LIMIT_AUTH_PER_MIN })
const registerRateLimiter = createRateLimiter({
  name: 'register',
  max: RATE_LIMIT_REGISTER_PER_MIN,
})
const actionRateLimiter = createRateLimiter({
  name: 'action',
  max: RATE_LIMIT_ACTION_PER_MIN,
  skipInner: false,
})

// IP, который повторно нарушает лимиты или спамит, временно блокируется целиком.
app.use((req, res, next) => {
  const pathOnly = String(req.originalUrl || '').split('?')[0]
  if (pathOnly === '/api/health') return next()
  const ip = rateLimitKey(req)
  const until = isIpBlocked(ip)
  if (!until) return next()
  const retryAfter = Math.max(1, Math.ceil((until - Date.now()) / 1000))
  res.setHeader('Retry-After', String(retryAfter))
  return res.status(429).json({
    error: {
      code: 'IP_BLOCKED',
      message: `IP временно заблокирован. Попробуйте через ${retryAfter} сек.`,
    },
  })
})

// Общий лимит на все API-запросы, кроме health-check Render.
app.use('/api', (req, res, next) => {
  const pathOnly = String(req.originalUrl || '').split('?')[0]
  if (pathOnly === '/api/health') return next()
  return apiRateLimiter(req, res, next)
})

// Вход и регистрация — самые чувствительные к перебору.
app.use('/api/login', authRateLimiter)
app.use('/api/register', registerRateLimiter)

// Дорогие игровые операции.
app.use(
  [
    '/api/open-case',
    '/api/open-glyph',
    '/api/glyph/reroll',
    '/api/glyph/collect',
    '/api/glyph/sell',
    '/api/glyph/upgrade',
    '/api/upgrade',
    '/api/upgrade-many',
    '/api/craft',
    '/api/case-battle',
    '/api/upgrade-battle',
    '/api/buy-skin',
    '/api/sell-skin',
    '/api/sell-many',
    '/api/deposit',
    '/api/promos',
    '/api/applications',
    '/api/account/password',
    '/api/winter-event/spin',
    '/api/winter-event/claim',
  ],
  actionRateLimiter,
)

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'acedrop-demo',
    time: new Date().toISOString(),
  })
})

app.get('/api/online', (_req, res) => {
  res.json({ ok: true, online: Math.max(1, onlineCount()), serverTime: new Date().toISOString() })
})

function sessionPayload(user) {
  return {
    ok: true,
    token: signToken(user.id, user.tokenVersion),
    user: publicUser(user),
    daily: buildDaily(),
    cases: CASE_PAYLOADS,
    glyphs: GLYPH_PAYLOADS,
    catalog: [...SKINS].sort((a, b) => a.price - b.price),
    feed: liveFeed,
    online: Math.max(1, onlineCount()),
    promos: publicPromos(user),
    applications: publicApplications(user),
    event: winterEventInfo(),
  }
}

function parseCookies(req) {
  const result = {}
  const header = String(req.headers?.cookie || '')
  if (!header) return result
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index === -1) continue
    const key = part.slice(0, index).trim()
    if (!key) continue
    try {
      result[key] = decodeURIComponent(part.slice(index + 1).trim())
    } catch {
      result[key] = part.slice(index + 1).trim()
    }
  }
  return result
}

// IP храним только в виде хэша — для лимита аккаунтов этого достаточно.
function hashClientIp(ip) {
  return crypto.createHash('sha256').update(`${ip}|${SESSION_SECRET}`).digest('hex').slice(0, 32)
}

function sanitizeLoginLog(value, limit = LOGIN_LOG_LIMIT) {
  if (!Array.isArray(value)) return []
  return value
    .filter((entry) => entry && typeof entry === 'object')
    .slice(0, limit)
    .map((entry) => ({
      id: String(entry.id || crypto.randomUUID()),
      at: String(entry.at || ''),
      username: String(entry.username || '').slice(0, 32),
      ip: String(entry.ip || '').slice(0, 48),
      device: String(entry.device || '').slice(0, 64),
      result: entry.result === 'success' ? 'success' : 'failed',
      newIp: Boolean(entry.newIp),
      suspicious: Boolean(entry.suspicious),
      reason: String(entry.reason || '').slice(0, 48),
    }))
}

function deviceLabelFromUserAgent(rawUa) {
  const ua = String(rawUa || '')
  const browser = /Telegram/i.test(ua)
    ? 'Telegram'
    : /Edg\//i.test(ua)
      ? 'Edge'
      : /OPR\//i.test(ua)
        ? 'Opera'
        : /YaBrowser/i.test(ua)
          ? 'Yandex'
          : /Chrome\//i.test(ua)
            ? 'Chrome'
            : /Firefox\//i.test(ua)
              ? 'Firefox'
              : /Safari\//i.test(ua)
                ? 'Safari'
                : ''
  const os = /Windows/i.test(ua)
    ? 'Windows'
    : /Android/i.test(ua)
      ? 'Android'
      : /iPhone|iPad|iPod/i.test(ua)
        ? 'iOS'
        : /Mac OS X|Macintosh/i.test(ua)
          ? 'macOS'
          : /Linux/i.test(ua)
            ? 'Linux'
            : ''
  return [browser, os].filter(Boolean).join(' · ') || 'Неизвестное устройство'
}

// Журнал входов: пишем успешные и неудачные попытки с маскированным IP.
// Успешный вход с нового (ранее не виденного) IP помечается как подозрительный.
function recordLoginAttempt(req, { username = '', user = null, success = false, reason = '' } = {}) {
  const rawIp = rateLimitKey(req)
  const ipHash = hashClientIp(rawIp || `unknown:${username}`)
  const safeUsername = String(username || user?.username || '').slice(0, 32)
  const entry = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    username: safeUsername,
    ip: maskIp(rawIp || 'unknown'),
    device: deviceLabelFromUserAgent(req?.headers?.['user-agent']),
    result: success ? 'success' : 'failed',
    newIp: false,
    suspicious: !success,
    reason: success ? '' : String(reason || 'bad_credentials').slice(0, 48),
  }

  if (user) {
    if (!Array.isArray(user.knownIpHashes)) user.knownIpHashes = []
    if (success) {
      const isNewIp = user.knownIpHashes.length > 0 && !user.knownIpHashes.includes(ipHash)
      entry.newIp = isNewIp
      entry.suspicious = isNewIp
      entry.reason = isNewIp ? 'new_ip' : ''
      user.knownIpHashes = [
        ipHash,
        ...user.knownIpHashes.filter((value) => value !== ipHash),
      ].slice(0, KNOWN_IP_LIMIT)
    }
    if (!Array.isArray(user.loginLog)) user.loginLog = []
    user.loginLog.unshift({ ...entry })
    user.loginLog = user.loginLog.slice(0, LOGIN_LOG_LIMIT)
  }

  if (!Array.isArray(state.loginLog)) state.loginLog = []
  state.loginLog.unshift({ ...entry, ipHash: ipHash.slice(0, 12) })
  state.loginLog = state.loginLog.slice(0, GLOBAL_LOGIN_LOG_LIMIT)

  if (success) {
    console.log(
      `[auth] login ok user=${safeUsername} ip=${entry.ip}${entry.newIp ? ' new_ip=1' : ''}`,
    )
  } else {
    console.warn(
      `[auth] login failed user=${safeUsername} ip=${entry.ip} reason=${entry.reason || 'bad_credentials'}`,
    )
  }
  return entry
}

function registrationCount(map, key) {
  return key ? Math.max(0, Math.trunc(Number(map?.[key]) || 0)) : 0
}

app.post('/api/register', (req, res) => {
  const rawUsername = String(req.body?.username || '').trim()
  const username = rawUsername.toLowerCase()
  const password = String(req.body?.password || '')
  const accountLimit = Math.max(
    1,
    Math.trunc(Number(MAX_ACCOUNTS_PER_PERSON)) || 2,
  )

  if (!/^[a-z0-9_]{3,20}$/i.test(rawUsername)) {
    return sendError(
      res,
      400,
      'INVALID_USERNAME',
      'Логин: 3–20 символов, только латиница, цифры и _',
    )
  }
  if (password.length < 8) {
    return sendError(res, 400, 'WEAK_PASSWORD', 'Пароль должен быть не короче 8 символов')
  }
  if (password.length > 128) {
    return sendError(res, 400, 'WEAK_PASSWORD', 'Пароль слишком длинный (максимум 128 символов)')
  }
  if (RESERVED_USERNAMES.has(username) || state.users[username]) {
    return sendError(res, 409, 'USERNAME_TAKEN', 'Этот логин уже занят')
  }

  const cookies = parseCookies(req)
  let deviceId = String(cookies[DEVICE_COOKIE] || '').trim()
  if (!/^[a-f0-9-]{16,64}$/i.test(deviceId)) deviceId = crypto.randomUUID()
  const ipKey = hashClientIp(req.ip || req.socket?.remoteAddress || 'unknown')

  if (
    registrationCount(state.registrationIps, ipKey) >= accountLimit ||
    registrationCount(state.registrationDevices, deviceId) >= accountLimit
  ) {
    return sendError(
      res,
      429,
      'ACCOUNT_LIMIT',
      `На одного человека можно создать не более ${accountLimit} аккаунтов`,
    )
  }

  const user = makeSeedUser(username, password, 'player', REGISTER_START_BALANCE)
  state.users[username] = user
  state.registrationIps[ipKey] = registrationCount(state.registrationIps, ipKey) + 1
  state.registrationDevices[deviceId] = registrationCount(state.registrationDevices, deviceId) + 1
  clearIpViolations(req)
  recordLoginAttempt(req, { username: user.username, user, success: true })
  saveState()

  const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https'
  const secure = isHttps || IS_PRODUCTION ? '; Secure' : ''
  res.setHeader(
    'Set-Cookie',
    `${DEVICE_COOKIE}=${deviceId}; Path=/; Max-Age=${DEVICE_COOKIE_MAX_AGE}; HttpOnly; SameSite=Lax${secure}`,
  )
  return res.status(201).json(sessionPayload(user))
})

app.post('/api/login', (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase().slice(0, 32)
  const password = String(req.body?.password || '').slice(0, 256)
  if (!username || !password) {
    return sendError(res, 400, 'BAD_REQUEST', 'Введите логин и пароль')
  }

  const user = state.users[username]
  if (!user) {
    // Холостая scrypt-проверка выравнивает время ответа для несуществующих логинов.
    burnPasswordCheck(password)
    recordIpViolation(req, 'auth_fail')
    recordLoginAttempt(req, { username, user: null, success: false, reason: 'unknown_user' })
    saveState()
    return sendError(res, 401, 'INVALID_CREDENTIALS', 'Неверный логин или пароль')
  }
  if (user.disabled) {
    recordLoginAttempt(req, { username, user, success: false, reason: 'disabled' })
    saveState()
    return sendError(
      res,
      403,
      'ACCOUNT_DISABLED',
      user.disabledReason || 'Этот аккаунт отключён',
    )
  }
  if (user.banned) {
    recordLoginAttempt(req, { username, user, success: false, reason: 'banned' })
    saveState()
    return sendError(
      res,
      403,
      'ACCOUNT_BANNED',
      `Аккаунт заблокирован${user.banReason ? `: ${user.banReason}` : ''}`,
    )
  }

  const verified = verifyPassword(user, password)
  if (!verified.ok) {
    recordIpViolation(req, 'auth_fail')
    recordLoginAttempt(req, { username, user, success: false, reason: 'bad_password' })
    saveState()
    return sendError(res, 401, 'INVALID_CREDENTIALS', 'Неверный логин или пароль')
  }

  // Прозрачное обновление старых хэшей на актуальные параметры scrypt.
  if (verified.needsRehash) {
    const salt = crypto.randomBytes(16).toString('hex')
    user.salt = salt
    user.passwordHash = hashPassword(password, salt, SCRYPT_PARAMS)
    user.passwordParams = currentScryptParams()
  }

  clearIpViolations(req)
  recordLoginAttempt(req, { username: user.username, user, success: true })
  saveState()
  res.json(sessionPayload(user))
})

app.post('/api/account/password', auth, (req, res) => {
  const user = req.user
  const currentPassword = String(req.body?.currentPassword || '')
  const newPassword = String(req.body?.newPassword || '')

  if (!currentPassword || !newPassword) {
    return sendError(res, 400, 'BAD_REQUEST', 'Укажите текущий и новый пароль')
  }
  if (newPassword.length < 8) {
    return sendError(res, 400, 'WEAK_PASSWORD', 'Новый пароль должен быть не короче 8 символов')
  }
  if (newPassword.length > 128) {
    return sendError(res, 400, 'WEAK_PASSWORD', 'Пароль слишком длинный (максимум 128 символов)')
  }
  if (newPassword === currentPassword) {
    return sendError(res, 400, 'SAME_PASSWORD', 'Новый пароль должен отличаться от текущего')
  }

  if (!verifyPassword(user, currentPassword).ok) {
    recordIpViolation(req, 'password_change_fail')
    return sendError(res, 401, 'INVALID_PASSWORD', 'Текущий пароль неверен')
  }

  // Новый scrypt-хэш с актуальными параметрами + отзыв всех старых сессий
  // (tokenVersion увеличивается, поэтому прежние токены перестают работать).
  setUserPassword(user, newPassword)
  clearIpViolations(req)
  saveState()

  return res.json({
    ok: true,
    token: signToken(user.id, user.tokenVersion),
    message: 'Пароль изменён. Остальные сессии завершены.',
  })
})

app.get('/api/status', auth, (req, res) => {
  ensureDay()
  res.json({
    ok: true,
    user: publicUser(req.user),
    daily: buildDaily(),
    cases: CASE_PAYLOADS,
    glyphs: GLYPH_PAYLOADS,
    catalog: [...SKINS].sort((a, b) => a.price - b.price),
    feed: liveFeed,
    online: Math.max(1, onlineCount()),
    promos: publicPromos(req.user),
    applications: publicApplications(req.user),
    event: winterEventInfo(),
    serverTime: new Date().toISOString(),
  })
})

app.get('/api/history', auth, (req, res) => {
  res.json({
    ok: true,
    cases: req.user.history?.cases || [],
    upgrades: req.user.history?.upgrades || [],
    crafts: req.user.history?.crafts || [],
    battles: req.user.history?.battles || [],
  })
})

app.post('/api/open-case', auth, (req, res) => {
  const caseId = String(req.body?.caseId || '')
  const config = CASE_BY_ID.get(caseId)
  if (!config) return sendError(res, 404, 'CASE_NOT_FOUND', 'Кейс не найден')

  const user = req.user
  const requestedCount = Number(req.body?.count)
  const count = Math.max(
    1,
    Math.min(MAX_OPEN_COUNT, Number.isFinite(requestedCount) ? Math.trunc(requestedCount) : 1),
  )
  const isFree = config.price === 0
  const freeOpens = Math.max(
    0,
    Math.trunc(Number(user.freeCaseCredits?.[config.id]) || 0),
  )
  const promoFree = freeOpens > 0

  if ((isFree || promoFree) && count !== 1) {
    return sendError(res, 400, 'FREE_SINGLE_ONLY', 'Бесплатный кейс открывается только по одному')
  }

  if (isFree && !promoFree && user.role !== 'admin') {
    const lastFree = user.lastFreeCaseAt ? new Date(user.lastFreeCaseAt).getTime() : 0
    if (lastFree && Date.now() - lastFree < FREE_CASE_COOLDOWN_MS) {
      return sendError(res, 429, 'FREE_CASE_COOLDOWN', 'Бесплатный кейс уже открыт сегодня', {
        nextFreeCaseAt: new Date(lastFree + FREE_CASE_COOLDOWN_MS).toISOString(),
        user: publicUser(user),
        daily: buildDaily(),
      })
    }
  }

  const totalPrice = promoFree || isFree ? 0 : roundGold(config.price * count)
  if (user.balance + 1e-9 < totalPrice) {
    return sendError(res, 400, 'INSUFFICIENT_FUNDS', 'Недостаточно средств для открытия кейса', {
      user: publicUser(user),
      daily: buildDaily(),
    })
  }

  const bonusPerOpen = Math.max(0, Math.round(Number(config.bonusCoins) || 0))
  const bonusTotal = roundGold(bonusPerOpen * count)
  const openings = []
  for (let index = 0; index < count; index += 1) {
    const { skin: winner, pity } = pickCaseSkinWithPity(user, config)
    const reel = buildCaseReel(config, winner, count)
    const entry = makeInventoryEntry(winner)
    user.inventory.unshift(entry)
    const publicWinner = {
      ...winner,
      instanceId: entry.instanceId,
      obtainedAt: entry.obtainedAt,
      upgradeChances: upgradeChancesFor(winner),
    }
    openings.push({ winner: publicWinner, reel, pity, bonusCoins: bonusPerOpen })
    pushCaseHistory(user, config, winner, entry.instanceId)
    pushLiveDrop(user, winner, 'case')
  }

  user.balance = roundGold(user.balance - totalPrice + bonusTotal)
  if (promoFree) {
    const left = Math.max(0, freeOpens - 1)
    if (left > 0) user.freeCaseCredits[config.id] = left
    else delete user.freeCaseCredits[config.id]
  } else if (isFree) {
    user.lastFreeCaseAt = new Date().toISOString()
  }
  const snowflakesEarned = awardWinterSnowflakes(
    user,
    openings.reduce(
      (sum, opening) => sum + winterSnowflakesForDrop(opening.winner),
      0,
    ),
  )
  saveState()

  const totalValue = roundGold(openings.reduce((sum, opening) => sum + opening.winner.price, 0))
  const bonusNote = bonusTotal > 0 ? ` · бонус +${formatGold(bonusTotal)}` : ''
  const snowflakeNote = snowflakesEarned > 0 ? ` · +${snowflakesEarned} ❄` : ''

  res.json({
    ok: true,
    caseId: config.id,
    count,
    openings,
    winner: openings[0].winner,
    reel: openings[0].reel,
    totalValue,
    bonusPerOpen,
    bonusTotal,
    promoFree,
    freeCaseOpens: promoFree ? Math.max(0, freeOpens - 1) : freeOpens,
    snowflakesEarned,
    user: publicUser(user),
    daily: buildDaily(),
    feedEntry: liveFeed[0],
    message:
      count > 1
        ? `Открыто ${count} кейсов на ${formatGold(totalValue)}${bonusNote}${snowflakeNote}`
        : `Выпал ${openings[0].winner.name}${bonusNote}${snowflakeNote}`,
  })
})

app.post('/api/open-glyph', auth, (req, res) => {
  const deck = GLYPH_BY_ID.get(String(req.body?.deckId || ''))
  if (!deck) return sendError(res, 404, 'GLYPH_NOT_FOUND', 'Печать не найдена')

  const requestedCount = Math.trunc(Number(req.body?.count))
  const count = GLYPH_OPEN_COUNTS.includes(requestedCount) ? requestedCount : 1
  const totalPrice = roundGold(deck.price * count)

  const user = req.user
  if (user.glyphDrop) {
    return sendError(res, 409, 'GLYPH_DROP_ACTIVE', 'Сначала закрой текущий дроп глифа')
  }
  if (user.balance + 1e-9 < totalPrice) {
    return sendError(res, 400, 'INSUFFICIENT_FUNDS', 'Недостаточно средств для открытия глифов', {
      user: publicUser(user),
      daily: buildDaily(),
    })
  }

  const drops = Array.from({ length: count }, () => {
    const skin = rollGlyphDrop(deck) || { ...weightedPickFrom(deck.pool) }
    return {
      id: crypto.randomUUID(),
      currentDrop: { ...skin },
      rollId: crypto.randomUUID(),
    }
  })
  user.balance = roundGold(user.balance - totalPrice)
  user.glyphDrop = {
    id: crypto.randomUUID(),
    deckId: deck.id,
    deckName: deck.name,
    spent: totalPrice,
    count,
    attemptsLeft: GLYPH_REROLLS,
    drops,
    createdAt: new Date().toISOString(),
  }
  saveState()

  res.json({
    ok: true,
    deck: deck.payload,
    glyphDrop: publicGlyphDrop(user),
    winner: { ...drops[0].currentDrop },
    count,
    user: publicUser(user),
    daily: buildDaily(),
    message:
      count > 1 ? `Открыто ${count} глифов` : `Глиф раскрыт: ${drops[0].currentDrop.name}`,
  })
})

/* ------------------------------------------------------------------ */
/*  Glyph drop: 5 rerolls, collect/sell and x2/x3/x5/x10 upgrade      */
/* ------------------------------------------------------------------ */

app.post('/api/glyph/reroll', auth, (req, res) => {
  const user = req.user
  const session = user.glyphDrop
  if (!session?.drops?.length) return sendError(res, 409, 'NO_GLYPH_DROP', 'Сначала открой глиф')
  const attemptsLeft = Math.max(0, Math.trunc(Number(session.attemptsLeft) || 0))
  if (attemptsLeft <= 0) {
    return sendError(res, 400, 'NO_ATTEMPTS', 'Перекруты закончились — забери, продай или отправь дроп в апгрейд')
  }
  const deck = GLYPH_BY_ID.get(session.deckId)
  if (!deck) return sendError(res, 404, 'GLYPH_NOT_FOUND', 'Печать не найдена')

  const activeDrops = session.drops.filter((drop) => !drop.failed)
  if (!activeDrops.length) {
    return sendError(res, 400, 'NO_ACTIVE_CARDS', 'Не осталось карт для перекрута — забери сгоревшие и открой новую печать')
  }
  const rollCount = activeDrops.length
  for (const drop of activeDrops) {
    const oldSkin = SKIN_BY_ID.get(drop.currentDrop.id) || drop.currentDrop
    state.glyphBank = Math.max(
      0,
      roundGold((Number(state.glyphBank) || 0) + oldSkin.price - deck.price),
    )
  }
  const replacements = Array.from({ length: rollCount }, () => {
    const skin = rollGlyphDrop(deck) || { ...weightedPickFrom(deck.pool) }
    return {
      id: crypto.randomUUID(),
      currentDrop: { ...skin },
      rollId: crypto.randomUUID(),
    }
  })
  let replacementIndex = 0
  session.drops = session.drops.map((drop) =>
    drop.failed ? drop : replacements[replacementIndex++],
  )
  session.attemptsLeft = attemptsLeft - 1
  saveState()

  return res.json({
    ok: true,
    deck: deck.payload,
    glyphDrop: publicGlyphDrop(user),
    winner: { ...session.drops[0].currentDrop },
    user: publicUser(user),
    daily: buildDaily(),
    message: `Перекручено карт: ${rollCount}`,
  })
})

function resolveGlyphSelection(session, body = {}) {
  const rawIds = Array.isArray(body?.dropIds)
    ? body.dropIds.map(String)
    : [String(body?.dropId || '')].filter(Boolean)
  const uniqueIds = [...new Set(rawIds)]
  const selected = (session?.drops || []).filter(
    (drop) => uniqueIds.includes(drop.id) && !drop.failed,
  )
  // Совместимость с устаревшей вкладкой: если ID карт успели смениться,
  // пробуем найти выбранные карты по скину и цене.
  if (!selected.length && Array.isArray(body?.cards) && session?.drops) {
    for (const card of body.cards) {
      const skinId = String(card?.skinId || '')
      const price = Number(card?.price)
      if (!skinId) continue
      const drop = session.drops.find(
        (item) =>
          !item.failed &&
          !uniqueIds.includes(item.id) &&
          String(item.currentDrop?.id || '') === skinId &&
          Number(item.currentDrop?.price) === price,
      )
      if (drop) {
        selected.push(drop)
        uniqueIds.push(drop.id)
      }
    }
  }
  return { uniqueIds, selected }
}

app.post('/api/glyph/collect', auth, (req, res) => {
  const user = req.user
  const session = user.glyphDrop
  if (!session?.drops?.length) return sendError(res, 409, 'NO_GLYPH_DROP', 'Сначала открой глиф')
  const { uniqueIds, selected } = resolveGlyphSelection(session, req.body)
  const hasFailed = session.drops.some((drop) => drop.failed)
  if (!selected.length && !hasFailed) {
    return sendError(res, 400, 'NO_DROP_SELECTED', 'Выбери хотя бы один дроп', { user: publicUser(user), glyphDrop: publicGlyphDrop(user) })
  }

  const count = Math.max(1, Math.trunc(Number(session.count) || 1))
  const cardPrice = roundGold(Number(session.spent) / count)
  const collected = []
  let net = 0
  for (const drop of selected) {
    const skin = SKIN_BY_ID.get(drop.currentDrop.id) || drop.currentDrop
    const entry = makeInventoryEntry(skin)
    user.inventory.unshift(entry)
    pushCaseHistory(user, { id: 'glyph-drop', name: `Глиф · ${session.deckName}` }, skin, entry.instanceId)
    pushLiveDrop(user, skin, 'case')
    collected.push({ ...skin, instanceId: entry.instanceId, obtainedAt: entry.obtainedAt })
    net = roundGold(net + (skin.price - cardPrice))
  }
  session.drops = session.drops.filter(
    (drop) => !drop.failed && !uniqueIds.includes(drop.id),
  )
  if (!session.drops.some((drop) => !drop.failed)) user.glyphDrop = null
  saveState()

  const remaining = user.glyphDrop?.drops?.filter((drop) => !drop.failed).length || 0
  return res.json({
    ok: true,
    glyphDrop: publicGlyphDrop(user),
    remaining,
    wonItems: collected,
    user: publicUser(user),
    daily: buildDaily(),
    message: collected.length
      ? `Забрано карт: ${collected.length} · ${net >= 0 ? 'окуп' : 'минус'} ${formatGold(Math.abs(net))}${remaining > 0 ? ` · осталось карт: ${remaining}` : ''}`
      : 'Сгоревшие карты убраны',
  })
})

app.post('/api/glyph/sell', auth, (req, res) => {
  const user = req.user
  const session = user.glyphDrop
  if (!session?.drops?.length) return sendError(res, 409, 'NO_GLYPH_DROP', 'Сначала открой глиф')
  const { uniqueIds, selected } = resolveGlyphSelection(session, req.body)
  const hasFailed = session.drops.some((drop) => drop.failed)
  if (!selected.length && !hasFailed) {
    return sendError(res, 400, 'NO_DROP_SELECTED', 'Выбери хотя бы один дроп', { user: publicUser(user), glyphDrop: publicGlyphDrop(user) })
  }

  const count = Math.max(1, Math.trunc(Number(session.count) || 1))
  const cardPrice = roundGold(Number(session.spent) / count)
  let total = 0
  let net = 0
  for (const drop of selected) {
    const skin = SKIN_BY_ID.get(drop.currentDrop.id) || drop.currentDrop
    total = roundGold(total + skin.price)
    net = roundGold(net + (skin.price - cardPrice))
  }
  user.balance = roundGold(user.balance + total)
  session.drops = session.drops.filter(
    (drop) => !drop.failed && !uniqueIds.includes(drop.id),
  )
  if (!session.drops.some((drop) => !drop.failed)) user.glyphDrop = null
  saveState()

  const remaining = user.glyphDrop?.drops?.filter((drop) => !drop.failed).length || 0
  return res.json({
    ok: true,
    glyphDrop: publicGlyphDrop(user),
    remaining,
    user: publicUser(user),
    daily: buildDaily(),
    message: selected.length
      ? `Продано карт: ${selected.length} за ${formatGold(total)} · ${net >= 0 ? 'окуп' : 'минус'} ${formatGold(Math.abs(net))}${remaining > 0 ? ` · осталось карт: ${remaining}` : ''}`
      : 'Сгоревшие карты убраны',
  })
})

app.post('/api/glyph/upgrade', auth, (req, res) => {
  const user = req.user
  const session = user.glyphDrop
  if (!session?.drops?.length) return sendError(res, 409, 'NO_GLYPH_DROP', 'Сначала открой глиф')
  const { selected } = resolveGlyphSelection(session, req.body)
  if (!selected.length) return sendError(res, 400, 'NO_DROP_SELECTED', 'Выбери хотя бы один дроп', { user: publicUser(user), glyphDrop: publicGlyphDrop(user) })

  const multiplier = Math.trunc(Number(req.body?.multiplier))
  if (!GLYPH_UPGRADE_MULTIPLIERS.includes(multiplier)) {
    return sendError(res, 400, 'BAD_MULTIPLIER', 'Доступны апгрейды x2, x3, x5 и x10')
  }

  const results = []
  let wins = 0
  let losses = 0
  let snowflakeGain = 0
  let guaranteedLeft = Math.max(
    0,
    Math.trunc(Number(user.guaranteedUpgrades) || 0),
  )
  const guaranteedAtStart = guaranteedLeft
  const compensationTotal = 0

  for (const drop of selected) {
    const baseSkin = SKIN_BY_ID.get(drop.currentDrop.id) || drop.currentDrop
    const targetValue = Math.max(1, baseSkin.price * multiplier)
    const targetSkin = pickNearestSkinByPrice(targetValue)
    const guaranteed = guaranteedLeft > 0 && Boolean(targetSkin)
    const chance = glyphUpgradeChance(
      baseSkin.price,
      targetSkin?.price ?? baseSkin.price,
    )
    const roll = crypto.randomInt(0, 10000) / 100
    const won = guaranteed || (roll < chance && Boolean(targetSkin))
    if (guaranteed) guaranteedLeft -= 1
    if (won) {
      drop.currentDrop = { ...targetSkin }
      drop.rollId = crypto.randomUUID()
      drop.upgraded = true
      drop.failed = false
      delete drop.compensation
      results.push({
        dropId: drop.id,
        won: true,
        chance,
        roll,
        guaranteed,
        baseSkin: { ...baseSkin },
        targetSkin: { ...targetSkin },
        targetValue: roundGold(targetValue),
        compensation: 0,
      })
      wins += 1
      snowflakeGain += 2 + winterSnowflakesForValue(targetSkin.price)
    } else {
      drop.failed = true
      drop.failedAt = new Date().toISOString()
      drop.compensation = 0
      results.push({
        dropId: drop.id,
        won: false,
        chance,
        roll,
        guaranteed: false,
        baseSkin: { ...baseSkin },
        targetSkin: targetSkin ? { ...targetSkin } : null,
        targetValue: roundGold(targetValue),
        compensation: 0,
      })
      losses += 1
    }
  }
  user.guaranteedUpgrades = Math.max(0, guaranteedLeft)
  const guaranteedUsed = guaranteedAtStart - guaranteedLeft

  const attemptsBurned = false

  // Если после апгрейда не осталось ни одной живой карты, закрываем пачку,
  // чтобы клиент сразу вернулся к выбору количества для новой печати.
  if (!session.drops.some((drop) => !drop.failed)) user.glyphDrop = null

  const snowflakesEarned = awardWinterSnowflakes(user, snowflakeGain)
  saveState()

  const remaining = session.drops.filter((drop) => !drop.failed).length
  return res.json({
    ok: true,
    multiplier,
    chance: results[0]?.chance ?? 0,
    results,
    wins,
    losses,
    snowflakesEarned,
    attemptsBurned,
    guaranteedUsed,
    guaranteedLeft,
    compensationTotal,
    selectedCount: selected.length,
    glyphDrop: publicGlyphDrop(user),
    remaining,
    user: publicUser(user),
    daily: buildDaily(),
    message: `x${multiplier}: успешно ${wins} из ${selected.length}${guaranteedUsed > 0 ? ` · гарант: ${guaranteedUsed}` : ''}${compensationTotal > 0 ? ` · компенсация +${formatGold(compensationTotal)}` : ''}${losses > 0 ? ` · сгорело карт: ${losses}` : ''}${remaining > 0 ? ` · осталось карт: ${remaining}` : ''}`,
  })
})

app.post('/api/upgrade-many', auth, (req, res) => {
  const user = req.user
  const rawIds = Array.isArray(req.body?.instanceIds)
    ? req.body.instanceIds.map(String)
    : [String(req.body?.instanceId || '')].filter(Boolean)
  const ids = [...new Set(rawIds)]
  if (!ids.length) return sendError(res, 400, 'NO_ITEM', 'Выбери хотя бы один предмет')
  if (ids.length > 10) {
    return sendError(res, 400, 'TOO_MANY_ITEMS', 'В одном апгрейде можно использовать до 10 предметов')
  }

  const multiplier = Math.trunc(Number(req.body?.multiplier))
  if (!GLYPH_UPGRADE_MULTIPLIERS.includes(multiplier)) {
    return sendError(res, 400, 'BAD_MULTIPLIER', 'Доступны апгрейды x2, x3, x5 и x10')
  }

  const entries = ids.map((id) => user.inventory.find((item) => item.instanceId === id))
  if (entries.some((entry) => !entry)) {
    return sendError(res, 404, 'ITEM_NOT_FOUND', 'Предмет не найден в инвентаре')
  }

  const results = []
  let wins = 0
  let losses = 0
  let snowflakeGain = 0
  let guaranteedLeft = Math.max(
    0,
    Math.trunc(Number(user.guaranteedUpgrades) || 0),
  )

  for (const entry of entries) {
    const baseSkin = SKIN_BY_ID.get(entry.skinId)
    if (!baseSkin) {
      results.push({ instanceId: entry.instanceId, won: false, chance: 0 })
      losses += 1
      continue
    }
    const targetValue = Math.max(1, baseSkin.price * multiplier)
    const targetSkin = pickNearestSkinByPrice(targetValue)
    const guaranteed = guaranteedLeft > 0 && Boolean(targetSkin)
    const chance = glyphUpgradeChance(baseSkin.price, targetSkin?.price ?? baseSkin.price)
    const roll = crypto.randomInt(0, 10000) / 100
    const won = guaranteed || (roll < chance && Boolean(targetSkin))
    if (guaranteed) guaranteedLeft -= 1
    user.inventory = user.inventory.filter((item) => item.instanceId !== entry.instanceId)
    if (won) {
      const newEntry = makeInventoryEntry(targetSkin)
      user.inventory.unshift(newEntry)
      results.push({
        instanceId: entry.instanceId,
        newInstanceId: newEntry.instanceId,
        won: true,
        chance,
        roll,
        guaranteed,
        baseSkin: { ...baseSkin },
        targetSkin: { ...targetSkin },
        upgradeChances: upgradeChancesFor(targetSkin),
        targetValue: roundGold(targetValue),
      })
      wins += 1
      snowflakeGain += 2 + winterSnowflakesForValue(targetSkin.price)
    } else {
      results.push({
        instanceId: entry.instanceId,
        won: false,
        chance,
        roll,
        guaranteed: false,
        baseSkin: { ...baseSkin },
        targetSkin: targetSkin ? { ...targetSkin } : null,
        targetValue: roundGold(targetValue),
      })
      losses += 1
    }
  }
  user.guaranteedUpgrades = Math.max(0, guaranteedLeft)
  const snowflakesEarned = awardWinterSnowflakes(user, snowflakeGain)

  saveState()

  return res.json({
    ok: true,
    multiplier,
    results,
    wins,
    losses,
    snowflakesEarned,
    guaranteedLeft,
    user: publicUser(user),
    daily: buildDaily(),
    message: `x${multiplier}: успешно ${wins} из ${ids.length}`,
  })
})

app.post('/api/sell-skin', auth, (req, res) => {
  const instanceId = String(req.body?.instanceId || '')
  const user = req.user
  const index = user.inventory.findIndex((item) => item.instanceId === instanceId)
  if (index === -1) return sendError(res, 404, 'ITEM_NOT_FOUND', 'Скин не найден в инвентаре')

  const entry = user.inventory[index]
  const skin = SKIN_BY_ID.get(entry.skinId)
  if (!skin) return sendError(res, 404, 'SKIN_NOT_FOUND', 'Скин не найден в каталоге')

  user.inventory.splice(index, 1)
  user.balance = roundGold(user.balance + skin.price)
  saveState()

  res.json({
    ok: true,
    sold: skin,
    amount: skin.price,
    user: publicUser(user),
    daily: buildDaily(),
    message: `${skin.name} продан за ${formatGold(skin.price)}`,
  })
})

app.post('/api/sell-many', auth, (req, res) => {
  const ids = Array.isArray(req.body?.instanceIds) ? req.body.instanceIds.map(String) : []
  if (!ids.length) return sendError(res, 400, 'BAD_REQUEST', 'Не выбраны предметы')
  const user = req.user
  const unique = [...new Set(ids)]
  const owned = user.inventory.filter((entry) => unique.includes(entry.instanceId))
  if (!owned.length) return sendError(res, 404, 'ITEM_NOT_FOUND', 'Предметы не найдены в инвентаре')

  const sold = []
  let amount = 0
  for (const entry of owned) {
    const skin = SKIN_BY_ID.get(entry.skinId)
    if (!skin) continue
    sold.push(skin)
    amount = roundGold(amount + skin.price)
  }
  const ownedIds = new Set(owned.map((entry) => entry.instanceId))
  user.inventory = user.inventory.filter((entry) => !ownedIds.has(entry.instanceId))
  user.balance = roundGold(user.balance + amount)
  saveState()

  res.json({
    ok: true,
    sold,
    amount,
    user: publicUser(user),
    daily: buildDaily(),
    message: `Продано ${sold.length} ${sold.length === 1 ? 'предмет' : 'предметов'} на ${formatGold(amount)}`,
  })
})

/* ------------------------------------------------------------------ */
/*  Applications (admin / gold / promo requests)                      */
/* ------------------------------------------------------------------ */

app.get('/api/applications', auth, (req, res) => {
  res.json({ ok: true, applications: publicApplications(req.user) })
})

app.post('/api/applications', auth, (req, res) => {
  const user = req.user
  const type = String(req.body?.type || '')
  if (!['admin', 'gold', 'promo'].includes(type)) {
    return sendError(res, 400, 'BAD_TYPE', 'Неизвестный тип заявки')
  }

  const mine = state.applications.filter((application) => application.userId === user.id)
  const hasPending = (applicationType) =>
    mine.some(
      (application) =>
        application.type === applicationType && application.status === 'pending',
    )

  const base = {
    id: crypto.randomUUID(),
    type,
    userId: user.id,
    username: user.username,
    status: 'pending',
    createdAt: new Date().toISOString(),
  }

  if (type === 'admin') {
    if (user.role !== 'player') {
      return sendError(res, 403, 'ALREADY_STAFF', 'Админка уже доступна или вы владелец')
    }
    if (hasPending('admin')) {
      return sendError(res, 409, 'APPLICATION_PENDING', 'У вас уже есть активная заявка на админку')
    }
    const message = String(req.body?.message || '').trim().slice(0, 300)
    pushApplication({ ...base, message })
    saveState()
    return res.status(201).json({
      ok: true,
      applications: publicApplications(user),
      message: 'Заявка на админку отправлена владельцу',
    })
  }

  if (type === 'gold') {
    if (user.role !== 'player') {
      return sendError(res, 403, 'ONLY_PLAYERS', 'Заявки на валюту доступны только игрокам')
    }
    const daily = buildDaily()
    if (daily.remaining > 0) {
      return sendError(
        res,
        400,
        'DAILY_LIMIT_NOT_REACHED',
        `Дневной лимит ещё не исчерпан: осталось ${formatGold(daily.remaining)}`,
      )
    }
    if (hasPending('gold')) {
      return sendError(res, 409, 'APPLICATION_PENDING', 'У вас уже есть активная заявка на валюту')
    }
    const amount = Math.floor(Number(req.body?.amount))
    if (!Number.isFinite(amount) || amount < 1 || amount > MAX_GOLD_REQUEST) {
      return sendError(
        res,
        400,
        'BAD_AMOUNT',
        `Сумма заявки: от 1 до ${formatGold(MAX_GOLD_REQUEST)}`,
      )
    }
    pushApplication({ ...base, amount })
    saveState()
    return res.status(201).json({
      ok: true,
      applications: publicApplications(user),
      message: `Заявка на ${formatGold(amount)} отправлена владельцу`,
    })
  }

  // promo
  if (user.role !== 'admin') {
    return sendError(res, 403, 'ONLY_ADMIN', 'Заявки на промокод доступны только администраторам')
  }
  if (hasPending('promo')) {
    return sendError(res, 409, 'APPLICATION_PENDING', 'У вас уже есть активная заявка на промокод')
  }

  const parsed = parsePromoRequest(req.body?.promo || req.body)
  if (!parsed.ok) return sendError(res, 400, parsed.code, parsed.message)
  if (parsed.code && state.promos.some((promo) => promo.code === parsed.code)) {
    return sendError(res, 409, 'DUPLICATE_CODE', 'Такой промокод уже существует')
  }

  pushApplication({
    ...base,
    promo: {
      type: parsed.type,
      amount: parsed.amount,
      percent: parsed.percent,
      upgrades: parsed.upgrades,
      caseId: parsed.caseId,
      maxUses: parsed.maxUses,
      code: parsed.code,
    },
  })
  saveState()
  return res.status(201).json({
    ok: true,
    applications: publicApplications(user),
    message: 'Заявка на создание промокода отправлена владельцу',
  })
})

app.post('/api/applications/:id/approve', auth, (req, res) => {
  if (req.user.role !== 'owner') {
    return sendError(res, 403, 'FORBIDDEN', 'Одобрять заявки может только владелец')
  }

  const application = state.applications.find((item) => item.id === req.params.id)
  if (!application) return sendError(res, 404, 'APPLICATION_NOT_FOUND', 'Заявка не найдена')
  if (application.status !== 'pending') {
    return sendError(res, 409, 'ALREADY_REVIEWED', 'Заявка уже обработана')
  }

  const target = state.users[application.userId]
  if (!target) return sendError(res, 404, 'USER_NOT_FOUND', 'Пользователь не найден')

  let message = ''

  if (application.type === 'admin') {
    if (target.role === 'owner') {
      return sendError(res, 400, 'BAD_TARGET', 'Нельзя менять роль владельца')
    }
    target.role = 'admin'
    application.result = { role: 'admin' }
    message = `Пользователь ${target.username} получил админку`
  } else if (application.type === 'gold') {
    const amount = roundGold(Math.max(0, Number(application.amount) || 0))
    target.balance = roundGold(target.balance + amount)
    application.result = { amount, balance: target.balance }
    message = `Выдано ${formatGold(amount)} игроку ${target.username}`
  } else if (application.type === 'promo') {
    if (!application.promo) {
      return sendError(res, 400, 'BAD_APPLICATION', 'В заявке нет данных промокода')
    }
    const created = createPromoFromRequest(application.promo, req.user.username)
    if (!created.ok) return sendError(res, 409, created.code, created.message)
    application.result = {
      promoId: created.promo.id,
      promoCode: created.promo.code,
    }
    message =
      created.promo.type === 'deposit_percent'
        ? `Промокод ${created.promo.code} создан: +${created.promo.percent}% к пополнению`
        : created.promo.type === 'case'
          ? `Промокод ${created.promo.code} создан: кейс «${CASE_BY_ID.get(created.promo.caseId)?.name || 'Кейс'}»`
          : `Промокод ${created.promo.code} создан на ${formatGold(created.promo.amount)}`
  } else {
    return sendError(res, 400, 'BAD_TYPE', 'Неизвестный тип заявки')
  }

  application.status = 'approved'
  application.reviewedAt = new Date().toISOString()
  application.reviewedBy = req.user.username
  saveState()

  return res.json({
    ok: true,
    application: publicApplication(application),
    applications: publicApplications(req.user),
    promos: publicPromos(req.user),
    message,
  })
})

app.post('/api/applications/:id/reject', auth, (req, res) => {
  if (req.user.role !== 'owner') {
    return sendError(res, 403, 'FORBIDDEN', 'Отклонять заявки может только владелец')
  }

  const application = state.applications.find((item) => item.id === req.params.id)
  if (!application) return sendError(res, 404, 'APPLICATION_NOT_FOUND', 'Заявка не найдена')
  if (application.status !== 'pending') {
    return sendError(res, 409, 'ALREADY_REVIEWED', 'Заявка уже обработана')
  }

  application.status = 'rejected'
  application.reviewedAt = new Date().toISOString()
  application.reviewedBy = req.user.username
  application.reviewNote = String(req.body?.reason || '').trim().slice(0, 200)
  saveState()

  return res.json({
    ok: true,
    application: publicApplication(application),
    applications: publicApplications(req.user),
    message: 'Заявка отклонена',
  })
})

app.get('/api/admin/security', auth, (req, res) => {
  if (req.user.role !== 'owner') {
    return sendError(res, 403, 'FORBIDDEN', 'Доступно только владельцу')
  }
  res.json({ ok: true, security: publicSecurity() })
})

app.post('/api/admin/users/:id/unban', auth, (req, res) => {
  if (req.user.role !== 'owner') {
    return sendError(res, 403, 'FORBIDDEN', 'Разбанить может только владелец')
  }
  const target = state.users[req.params.id]
  if (!target) return sendError(res, 404, 'USER_NOT_FOUND', 'Пользователь не найден')
  if (!target.banned) {
    return sendError(res, 400, 'NOT_BANNED', 'Этот аккаунт не заблокирован')
  }

  target.banned = false
  delete target.bannedAt
  delete target.banReason
  delete target.bannedIps
  accountIpActivity.delete(target.id)
  saveState()

  return res.json({
    ok: true,
    applications: publicApplications(req.user),
    security: publicSecurity(),
    message: `Аккаунт ${target.username} разбанен`,
  })
})

/* ------------------------------------------------------------------ */
/*  Promo codes                                                       */
/* ------------------------------------------------------------------ */

app.get('/api/promos', auth, (req, res) => {
  res.json({ ok: true, promos: publicPromos(req.user) })
})

app.post('/api/promos/seen', auth, (req, res) => {
  req.user.promoSeenAt = new Date().toISOString()
  saveState()
  res.json({ ok: true, promos: publicPromos(req.user) })
})

app.post('/api/promos', auth, (req, res) => {
  const user = req.user
  if (user.role !== 'owner') {
    return sendError(
      res,
      403,
      'FORBIDDEN',
      'Создавать промокоды напрямую может только владелец. Админ может отправить заявку.',
    )
  }

  const parsed = parsePromoRequest(req.body)
  if (!parsed.ok) return sendError(res, 400, parsed.code, parsed.message)

  const created = createPromoFromRequest(parsed, user.username)
  if (!created.ok) return sendError(res, 400, created.code, created.message)

  user.promoSeenAt = new Date().toISOString()
  saveState()

  const { promo } = created
  const caseName =
    promo.type === 'case' ? CASE_BY_ID.get(promo.caseId)?.name || 'Кейс' : ''
  res.json({
    ok: true,
    promo: {
      ...promo,
      caseName,
      usedCount: 0,
      remaining: promo.maxUses,
      activated: false,
      exhausted: false,
    },
    promos: publicPromos(user),
    message:
      promo.type === 'deposit_percent'
        ? `Промокод ${promo.code} создан: +${promo.percent}% к пополнению`
        : promo.type === 'guaranteed_upgrades'
          ? `Чит-код ${promo.code} создан: ${promo.upgrades} гарантированных апгрейдов`
          : promo.type === 'case'
            ? `Промокод ${promo.code} создан: кейс «${caseName}»`
            : `Промокод ${promo.code} создан на ${formatGold(promo.amount)}`,
  })
})

app.post('/api/promos/activate', auth, (req, res) => {
  const user = req.user
  const code = String(req.body?.code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
  if (!code) return sendError(res, 400, 'BAD_CODE', 'Введите промокод')

  const promo = state.promos.find((item) => item.code === code)
  if (!promo) return sendError(res, 404, 'PROMO_NOT_FOUND', 'Промокод не найден')

  if (Array.isArray(user.activatedPromos) && user.activatedPromos.includes(promo.id)) {
    return sendError(res, 400, 'ALREADY_USED', 'Вы уже активировали этот промокод')
  }
  if (!Array.isArray(promo.usedBy)) promo.usedBy = []
  if (promo.usedBy.length >= promo.maxUses) {
    return sendError(res, 400, 'PROMO_EXHAUSTED', 'У промокода закончились активации')
  }

  const type = ['deposit_percent', 'guaranteed_upgrades', 'case'].includes(promo.type)
    ? promo.type
    : 'gold'
  let message = ''
  let appliedPercent = 0
  let appliedUpgrades = 0
  let caseReward = null

  if (type === 'deposit_percent') {
    const percent = Math.max(1, Math.min(PROMO_MAX_PERCENT, Math.trunc(Number(promo.percent) || 0)))
    const currentPercent = Math.max(0, Number(user.depositBoost?.percent) || 0)
    // Один активный бонус к следующему пополнению: оставляем максимальный процент.
    if (percent > currentPercent) {
      user.depositBoost = {
        percent,
        promoId: promo.id,
        code: promo.code,
        activatedAt: new Date().toISOString(),
      }
    }
    appliedPercent = Math.max(currentPercent, percent)
    message =
      percent >= currentPercent
        ? `Промокод активирован: +${percent}% к следующему пополнению`
        : `Промокод активирован. Уже действует +${appliedPercent}% к пополнению`
  } else if (type === 'guaranteed_upgrades') {
    appliedUpgrades = Math.max(
      1,
      Math.min(PROMO_MAX_GUARANTEED_UPGRADES, Math.trunc(Number(promo.upgrades) || 1)),
    )
    user.guaranteedUpgrades = Math.min(
      GUARANTEED_UPGRADE_CAP,
      Math.max(0, Math.trunc(Number(user.guaranteedUpgrades) || 0)) + appliedUpgrades,
    )
    message = `Чит-код активирован: +${appliedUpgrades} гарантированных апгрейдов`
  } else if (type === 'case') {
    const config = CASE_BY_ID.get(promo.caseId)
    if (!config) {
      return sendError(res, 409, 'CASE_NOT_FOUND', 'Кейс для этого промокода больше недоступен')
    }
    if (!user.freeCaseCredits || typeof user.freeCaseCredits !== 'object') {
      user.freeCaseCredits = {}
    }
    const freeOpens =
      Math.max(0, Math.trunc(Number(user.freeCaseCredits[config.id]) || 0)) + 1
    user.freeCaseCredits[config.id] = freeOpens
    caseReward = {
      caseId: config.id,
      caseName: config.name,
      freeOpens,
      price: 0,
    }
    message = `Промокод активирован: +1 бесплатное открытие кейса «${config.name}»`
  } else {
    user.balance = roundGold(user.balance + promo.amount)
    message = `Промокод активирован: +${formatGold(promo.amount)}`
  }

  promo.usedBy.push(user.id)
  user.activatedPromos.push(promo.id)
  user.promoSeenAt = new Date().toISOString()
  saveState()

  res.json({
    ok: true,
    amount: type === 'gold' ? promo.amount : 0,
    percent: type === 'deposit_percent' ? promo.percent : 0,
    upgrades: type === 'guaranteed_upgrades' ? appliedUpgrades : 0,
    appliedPercent,
    appliedUpgrades,
    caseReward,
    promo: {
      code: promo.code,
      type,
      amount: promo.amount,
      percent: promo.percent,
      upgrades: promo.upgrades,
      caseId: promo.caseId || '',
      caseName: caseReward?.caseName || '',
    },
    user: publicUser(user),
    promos: publicPromos(user),
    message,
  })
})

app.post('/api/winter-event/spin', auth, (req, res) => {
  const event = winterEventInfo()
  if (!event.active) {
    return sendError(res, 400, 'EVENT_INACTIVE', 'Зимний ивент уже завершён')
  }
  const wheels = Array.isArray(event.roulette?.wheels) ? event.roulette.wheels : []
  const wheelId = String(req.body?.wheelId || '')
  const wheel = wheels.find((item) => item.id === wheelId) || wheels[0]
  if (!wheel) {
    return sendError(res, 400, 'BAD_WHEEL', 'Колесо не найдено')
  }
  const spinCost = Math.max(1, Math.trunc(Number(wheel.cost) || 5))
  const prizes = Array.isArray(wheel.prizes) ? wheel.prizes : []
  if (!prizes.length) {
    return sendError(res, 500, 'NO_PRIZES', 'Призы рулетки не настроены')
  }
  const user = req.user
  const progress = ensureWinterEvent(user)
  if (progress.snowflakes < spinCost) {
    return sendError(
      res,
      400,
      'NOT_ENOUGH_SNOWFLAKES',
      `Для прокрутки нужно ${spinCost} ❄`,
    )
  }

  progress.snowflakes -= spinCost
  const totalWeight = prizes.reduce(
    (sum, prize) => sum + Math.max(0, Math.trunc(Number(prize.weight) || 0)),
    0,
  )
  let roll = crypto.randomInt(0, Math.max(1, totalWeight))
  let prizeIndex = 0
  for (let index = 0; index < prizes.length; index += 1) {
    const weight = Math.max(0, Math.trunc(Number(prizes[index].weight) || 0))
    if (roll < weight) {
      prizeIndex = index
      break
    }
    roll -= weight
  }
  const prize = prizes[prizeIndex]
  let responsePrize = { ...prize }

  let message = ''
  if (prize.type === 'gold') {
    const amount = roundGold(Math.max(0, Number(prize.amount) || 0))
    user.balance = roundGold(user.balance + amount)
    message = `Рулетка: +${formatGold(amount)}`
  } else if (prize.type === 'snowflakes') {
    const amount = Math.max(1, Math.trunc(Number(prize.amount) || 1))
    progress.snowflakes += amount
    progress.totalEarned += amount
    message = `Рулетка: +${amount} ❄`
  } else if (prize.type === 'case') {
    const config = CASE_BY_ID.get(prize.caseId)
    if (!config) {
      progress.snowflakes += spinCost
      return sendError(res, 409, 'CASE_NOT_FOUND', 'Кейс для приза больше недоступен')
    }
    if (!user.freeCaseCredits || typeof user.freeCaseCredits !== 'object') {
      user.freeCaseCredits = {}
    }
    user.freeCaseCredits[config.id] =
      Math.max(0, Math.trunc(Number(user.freeCaseCredits[config.id]) || 0)) + 1
    message = `Рулетка: бесплатный кейс «${config.name}»`
  } else if (prize.type === 'skin') {
    const skin = SKIN_BY_ID.get(prize.skinId)
    if (!skin) {
      progress.snowflakes += spinCost
      return sendError(res, 409, 'SKIN_NOT_FOUND', 'Скин для приза больше недоступен')
    }
    const entry = makeInventoryEntry(skin)
    user.inventory.unshift(entry)
    pushLiveDrop(user, skin, 'case')
    responsePrize = {
      ...prize,
      winner: {
        ...skin,
        instanceId: entry.instanceId,
        obtainedAt: entry.obtainedAt,
        upgradeChances: upgradeChancesFor(skin),
      },
    }
    message = `Рулетка: ${skin.name}`
  }

  saveState()
  res.json({
    ok: true,
    message,
    prize: responsePrize,
    prizeIndex,
    spinCost,
    wheelId: wheel.id,
    user: publicUser(user),
    daily: buildDaily(),
    event: winterEventInfo(),
  })
})

app.post('/api/winter-event/claim', auth, (req, res) => {
  const event = winterEventInfo()
  if (!event.active) {
    return sendError(res, 400, 'EVENT_INACTIVE', 'Зимний ивент уже завершён')
  }
  const rewardId = String(req.body?.rewardId || '')
  const reward = event.rewards.find((item) => item.id === rewardId)
  if (!reward) {
    return sendError(res, 404, 'REWARD_NOT_FOUND', 'Награда ивента не найдена')
  }
  const user = req.user
  const progress = ensureWinterEvent(user)
  if (progress.claimed.includes(reward.id)) {
    return sendError(res, 409, 'ALREADY_CLAIMED', 'Эта награда уже получена')
  }
  const totalEarned = Math.max(0, Math.trunc(Number(progress.totalEarned) || 0))
  if (totalEarned < reward.threshold) {
    return sendError(
      res,
      400,
      'NOT_ENOUGH_SNOWFLAKES',
      `Нужно ещё ${reward.threshold - totalEarned} ❄`,
    )
  }

  let message = ''
  if (reward.type === 'gold') {
    const amount = roundGold(Math.max(0, Number(reward.amount) || 0))
    user.balance = roundGold(user.balance + amount)
    message = `Награда ивента: +${formatGold(amount)}`
  } else if (reward.type === 'guaranteed_upgrades') {
    const upgrades = Math.max(1, Math.trunc(Number(reward.upgrades) || 1))
    user.guaranteedUpgrades = Math.min(
      GUARANTEED_UPGRADE_CAP,
      Math.max(0, Math.trunc(Number(user.guaranteedUpgrades) || 0)) + upgrades,
    )
    message = `Награда ивента: +${upgrades} гарантированный апгрейд`
  } else if (reward.type === 'case') {
    const config = CASE_BY_ID.get(reward.caseId)
    if (!config) {
      return sendError(res, 409, 'CASE_NOT_FOUND', 'Кейс для награды больше недоступен')
    }
    if (!user.freeCaseCredits || typeof user.freeCaseCredits !== 'object') {
      user.freeCaseCredits = {}
    }
    user.freeCaseCredits[config.id] = Math.max(
      0,
      Math.trunc(Number(user.freeCaseCredits[config.id]) || 0),
    ) + 1
    message = `Награда ивента: бесплатный кейс «${config.name}»`
  }

  progress.claimed.push(reward.id)
  saveState()
  res.json({
    ok: true,
    message,
    reward,
    user: publicUser(user),
    daily: buildDaily(),
    event: winterEventInfo(),
    promos: publicPromos(user),
  })
})

app.post('/api/upgrade', auth, (req, res) => {
  const targetSkinId = String(req.body?.targetSkinId || '')
  const user = req.user
  const rawIds = Array.isArray(req.body?.instanceIds)
    ? req.body.instanceIds.map(String)
    : [String(req.body?.instanceId || '')].filter(Boolean)
  const instanceIds = [...new Set(rawIds)]

  if (!instanceIds.length) {
    return sendError(res, 400, 'ITEM_NOT_FOUND', 'Выберите хотя бы один скин из инвентаря')
  }
  if (instanceIds.length > UPGRADE_MAX_ITEMS) {
    return sendError(
      res,
      400,
      'TOO_MANY_ITEMS',
      `В одном апгрейде можно использовать до ${UPGRADE_MAX_ITEMS} предметов`,
    )
  }
  if (instanceIds.length !== rawIds.length) {
    return sendError(res, 400, 'DUPLICATE_ITEMS', 'Один и тот же предмет выбран дважды')
  }

  const entries = instanceIds.map((instanceId) =>
    user.inventory.find((item) => item.instanceId === instanceId),
  )
  if (entries.some((entry) => !entry)) {
    return sendError(res, 404, 'ITEM_NOT_FOUND', 'Выберите скин из инвентаря')
  }

  const baseSkins = entries.map((entry) => SKIN_BY_ID.get(entry.skinId))
  const targetSkin = SKIN_BY_ID.get(targetSkinId)
  if (baseSkins.some((skin) => !skin) || !targetSkin) {
    return sendError(res, 404, 'SKIN_NOT_FOUND', 'Скин не найден')
  }

  const baseTotal = roundGold(baseSkins.reduce((sum, skin) => sum + skin.price, 0))
  if (targetSkin.price <= baseTotal) {
    return sendError(res, 400, 'BAD_TARGET', 'Цель должна быть дороже выбранных предметов')
  }

  // Доплата из баланса повышает эффективную стоимость апгрейда.
  // Шанс = (сумма предметов + доплата) / цель × 90%, но не выше 90%.
  const maxUsefulBoost = Math.max(0, roundGold(targetSkin.price * UPGRADE_EDGE - baseTotal))
  const requestedBoost = Math.max(0, Number(req.body?.boost) || 0)
  const boost = roundGold(Math.min(requestedBoost, maxUsefulBoost))

  if (boost > user.balance + 1e-9) {
    return sendError(res, 400, 'INSUFFICIENT_FUNDS', 'Недостаточно средств для доплаты', {
      user: publicUser(user),
      daily: buildDaily(),
    })
  }

  if (targetSkin.price > baseTotal * UPGRADE_MAX_PRICE_RATIO) {
    return sendError(
      res,
      400,
      'TARGET_TOO_EXPENSIVE',
      `Цель дороже x${UPGRADE_MAX_PRICE_RATIO} от суммы предметов — выберите цель дешевле`,
    )
  }

  const rawChance = ((baseTotal + boost) / targetSkin.price) * 90
  if (rawChance < UPGRADE_MIN_CHANCE) {
    return sendError(
      res,
      400,
      'CHANCE_TOO_LOW',
      `Минимальный шанс апгрейда — ${UPGRADE_MIN_CHANCE}%. Выберите цель дешевле или добавьте доплату`,
    )
  }

  const guaranteedLeft = Math.max(
    0,
    Math.trunc(Number(user.guaranteedUpgrades) || 0),
  )
  const guaranteed = guaranteedLeft > 0
  const chance = Math.min(90, Math.round(rawChance * 100) / 100)
  const roll = crypto.randomInt(0, 10000) / 100
  const won = guaranteed || roll < chance
  if (guaranteed) user.guaranteedUpgrades = guaranteedLeft - 1

  const consumed = new Set(instanceIds)
  user.inventory = user.inventory.filter((entry) => !consumed.has(entry.instanceId))
  if (boost > 0) user.balance = roundGold(user.balance - boost)

  let wonItem = null
  let compensation = 0
  if (won) {
    const entry = makeInventoryEntry(targetSkin)
    user.inventory.unshift(entry)
    wonItem = { ...targetSkin, instanceId: entry.instanceId, obtainedAt: entry.obtainedAt }
    pushLiveDrop(user, targetSkin, 'upgrade')
  } else {
    // Утешительная компенсация: 5–10% от суммы сгоревших предметов.
    const rate = COMPENSATION_MIN + crypto.randomInt(0, 501) / 10000
    compensation = roundGold(baseTotal * rate)
    user.balance = roundGold(user.balance + compensation)
  }

  pushUpgradeHistory(user, {
    won,
    chance,
    boost,
    guaranteed,
    compensation,
    baseSkin: { ...baseSkins[0] },
    baseSkins: baseSkins.map((skin) => ({ ...skin })),
    baseTotal,
    targetSkin: { ...targetSkin },
    profit: won
      ? roundGold(targetSkin.price - baseTotal - boost)
      : -roundGold(baseTotal + boost - compensation),
  })
  const snowflakesEarned = won
    ? awardWinterSnowflakes(user, 3 + winterSnowflakesForValue(targetSkin.price))
    : 0
  saveState()

  res.json({
    ok: true,
    won,
    chance,
    boost,
    guaranteed,
    guaranteedLeft: Math.max(0, Math.trunc(Number(user.guaranteedUpgrades) || 0)),
    compensation,
    snowflakesEarned,
    roll,
    baseSkin: baseSkins[0],
    baseSkins,
    baseTotal,
    targetSkin,
    wonItem,
    user: publicUser(user),
    daily: buildDaily(),
    message: won
      ? guaranteed
        ? `Гарантированный апгрейд: ${targetSkin.name}`
        : `Апгрейд успешен: ${targetSkin.name}`
      : compensation > 0
        ? `Апгрейд не удался · компенсация +${formatGold(compensation)}`
        : 'Апгрейд не удался',
  })
})

app.post('/api/craft/preview', auth, (req, res) => {
  const plan = buildCraftPlan(req.user, req.body?.instanceIds)
  if (!plan.ok) return sendError(res, 400, plan.code, plan.message)
  res.json({ ok: true, plan: publicCraftPlan(plan) })
})

app.post('/api/craft', auth, (req, res) => {
  const user = req.user
  const plan = buildCraftPlan(user, req.body?.instanceIds)
  if (!plan.ok) return sendError(res, 400, plan.code, plan.message)

  const output = rollCraftOutcome(plan)
  const consumed = new Set(plan.entries.map((entry) => entry.instanceId))
  user.inventory = user.inventory.filter((entry) => !consumed.has(entry.instanceId))

  const entry = makeInventoryEntry(output)
  user.inventory.unshift(entry)
  const wonItem = { ...output, instanceId: entry.instanceId, obtainedAt: entry.obtainedAt }

  pushCraftHistory(user, {
    rarity: plan.rarity,
    nextRarity: plan.outputRarity,
    stability: plan.stability,
    totalValue: plan.totalValue,
    minValue: plan.minValue,
    maxValue: plan.maxValue,
    inputSkins: plan.skins.map((skin) => ({ ...skin })),
    output: { ...output },
  })
  pushLiveDrop(user, output, 'craft')
  saveState()

  res.json({
    ok: true,
    wonItem,
    plan: publicCraftPlan(plan),
    user: publicUser(user),
    daily: buildDaily(),
    message: `Контракт собран: ${output.name}`,
  })
})

app.post('/api/case-battle', auth, (req, res) => {
  const user = req.user
  const config = CASE_BY_ID.get(String(req.body?.caseId || ''))
  if (!config || config.price <= 0) {
    return sendError(res, 404, 'CASE_NOT_FOUND', 'Выберите платный кейс для битвы')
  }

  const requestedRounds = Math.trunc(Number(req.body?.rounds))
  const rounds = BATTLE_ROUND_OPTIONS.includes(requestedRounds) ? requestedRounds : 3
  const mode = req.body?.mode === 'underdog' ? 'underdog' : 'normal'
  const opponent = makeBattleOpponent(req.body?.opponent === 'player' ? 'player' : 'bot')
  const entry = roundGold(config.price * rounds)

  if (user.balance + 1e-9 < entry) {
    return sendError(res, 400, 'INSUFFICIENT_FUNDS', 'Недостаточно средств для битвы', {
      user: publicUser(user),
      daily: buildDaily(),
    })
  }

  const playerSkins = []
  const opponentSkins = []
  for (let index = 0; index < rounds; index += 1) {
    playerSkins.push(weightedPick(config))
    opponentSkins.push(weightedPick(config))
  }

  const playerTotal = roundGold(playerSkins.reduce((sum, skin) => sum + skin.price, 0))
  const opponentTotal = roundGold(opponentSkins.reduce((sum, skin) => sum + skin.price, 0))
  const won = mode === 'underdog' ? playerTotal <= opponentTotal : playerTotal >= opponentTotal

  user.balance = roundGold(user.balance - entry)
  let payout = 0
  let wonItems = []
  if (won) {
    payout = roundGold(playerTotal + opponentTotal)
    wonItems = [...playerSkins, ...opponentSkins].map((skin) => {
      const inventoryEntry = makeInventoryEntry(skin)
      user.inventory.unshift(inventoryEntry)
      return { ...skin, instanceId: inventoryEntry.instanceId, obtainedAt: inventoryEntry.obtainedAt }
    })
  }

  pushBattleHistory(user, {
    caseId: config.id,
    caseName: config.name,
    rounds,
    mode,
    opponent,
    won,
    entry,
    payout,
    playerTotal,
    opponentTotal,
    playerSkins: playerSkins.map((skin) => ({ ...skin })),
    opponentSkins: opponentSkins.map((skin) => ({ ...skin })),
  })
  saveState()

  res.json({
    ok: true,
    won,
    mode,
    rounds,
    opponent,
    entry,
    payout,
    net: roundGold(payout - entry),
    playerTotal,
    opponentTotal,
    playerSkins,
    opponentSkins,
    wonItems,
    user: publicUser(user),
    daily: buildDaily(),
    message: won
      ? `Победа! Забрано ${formatGold(payout)}`
      : mode === 'underdog'
        ? 'Поражение: у соперника сумма дешевле'
        : 'Поражение: у соперника сумма дороже',
  })
})

app.post('/api/upgrade-battle', auth, (req, res) => {
  const user = req.user
  const baseSkin = SKIN_BY_ID.get(String(req.body?.skinId || ''))
  if (!baseSkin || !(Number(baseSkin.price) > 0)) {
    return sendError(res, 404, 'SKIN_NOT_FOUND', 'Выберите скин для апгрейд-батла')
  }
  const players = Math.trunc(Number(req.body?.players))
  if (!UPGRADE_BATTLE_PLAYERS.includes(players)) {
    return sendError(res, 400, 'BAD_PLAYERS', 'Выберите 2, 3 или 4 игрока')
  }
  const entry = roundGold(baseSkin.price)
  if (user.balance + 1e-9 < entry) {
    return sendError(res, 400, 'INSUFFICIENT_FUNDS', 'Недостаточно средств для покупки стартового скина', {
      user: publicUser(user),
      daily: buildDaily(),
    })
  }

  const opponents = makeUpgradeBattleOpponents(players - 1)
  const roster = [
    { id: 'player', name: user.username, isPlayer: true, label: 'Вы' },
    ...opponents,
  ]
  const participants = roster.map((participant) => {
    let currentSkin = baseSkin
    let successes = 0
    let maxed = false
    const steps = []
    // Апгрейды идут, пока участник не провалит попытку: после первой неудачи
    // его колесо останавливается, а последний удачный скин остаётся финальным.
    for (let attempt = 1; attempt <= UPGRADE_BATTLE_MAX_ATTEMPTS; attempt += 1) {
      const roll = crypto.randomInt(1, 101)
      const success = roll <= UPGRADE_BATTLE_CHANCE
      if (!success) {
        steps.push({
          attempt,
          success: false,
          roll,
          chance: UPGRADE_BATTLE_CHANCE,
          skin: { ...currentSkin },
        })
        break
      }
      const nextSkin = nextUpgradeBattleSkin(currentSkin)
      if (!nextSkin || nextSkin.id === currentSkin.id) {
        // Достигнут самый дорогой скин каталога — дальше улучшать нечего.
        currentSkin = nextSkin || currentSkin
        successes += 1
        maxed = true
        steps.push({
          attempt,
          success: true,
          roll,
          chance: UPGRADE_BATTLE_CHANCE,
          skin: { ...currentSkin },
        })
        break
      }
      currentSkin = nextSkin
      successes += 1
      steps.push({
        attempt,
        success: true,
        roll,
        chance: UPGRADE_BATTLE_CHANCE,
        skin: { ...currentSkin },
      })
    }
    return {
      ...participant,
      successes,
      maxed,
      attempts: steps.length,
      steps,
      finalSkin: { ...currentSkin },
    }
  })

  const maxSuccesses = Math.max(...participants.map((participant) => participant.successes))
  const leaders = participants.filter((participant) => participant.successes === maxSuccesses)
  let tiebreak = 'successes'
  const tiebreakRounds = []
  let winner = leaders[0] || participants[0]
  if (leaders.length > 1) {
    // Все лидеры провалились одновременно (или набрали поровну) — тай-брейк:
    // у каждого своё колесо с шансом 1/N (50/33/25%). Прошедшие (зелёная зона)
    // остаются, выбывшие выходят; если не прошёл никто — круг повторяется.
    // Скины и выплаты тай-брейк не меняет — крутим до одного победителя.
    tiebreak = 'wheel'
    let remaining = leaders.map((participant) => ({ id: participant.id, name: participant.name }))
    let guard = 0
    while (remaining.length > 1 && guard < 200) {
      guard += 1
      const count = remaining.length
      const chance =
        count === 2 ? 50 : count === 3 ? 33 : count === 4 ? 25 : Math.max(1, Math.round(100 / count))
      const spins = []
      const survivors = []
      for (const entry of remaining) {
        const roll = crypto.randomInt(1, 101)
        const success = roll <= chance
        spins.push({
          id: entry.id,
          name: entry.name,
          isPlayer: entry.id === 'player',
          success,
          roll,
          chance,
        })
        if (success) survivors.push(entry)
      }
      tiebreakRounds.push({
        round: guard,
        players: count,
        chance,
        spins,
        survivors: survivors.map((entry) => entry.id),
      })
      if (survivors.length === 1) {
        remaining = survivors
        break
      }
      if (survivors.length > 1) remaining = survivors
      // 0 прошедших — повторяем круг с тем же составом и тем же шансом.
    }
    if (remaining.length > 1) {
      remaining = [remaining[crypto.randomInt(0, remaining.length)]]
    }
    winner = participants.find((participant) => participant.id === remaining[0]?.id) || leaders[0]
  }

  user.balance = roundGold(user.balance - entry)
  const won = Boolean(winner?.isPlayer)
  const payout = won
    ? roundGold(participants.reduce((sum, participant) => sum + participant.finalSkin.price, 0))
    : 0
  const wonItems = []
  if (won) {
    for (const participant of participants) {
      const entryItem = makeInventoryEntry(participant.finalSkin)
      user.inventory.unshift(entryItem)
      wonItems.push({
        ...participant.finalSkin,
        instanceId: entryItem.instanceId,
        obtainedAt: entryItem.obtainedAt,
        ownerName: participant.name,
      })
    }
  }
  const net = roundGold(payout - entry)
  const player = participants[0]
  const opponentTotal = Math.max(
    0,
    ...participants.slice(1).map((participant) => participant.finalSkin.price),
  )

  pushBattleHistory(user, {
    mode: 'upgrade',
    caseId: 'upgrade-battle',
    caseName: `Апгрейд-батл · ${baseSkin.name}`,
    rounds: player.steps.length,
    playerAttempts: player.steps.length,
    players,
    opponent: {
      name: opponents.map((opponent) => opponent.name).join(', '),
      type: 'player',
      label: 'Игроки',
    },
    winnerName: winner?.name || '',
    winnerId: winner?.id || '',
    tiebreak,
    tiebreakRounds: tiebreakRounds.map((round) => ({
      ...round,
      spins: round.spins.map((spin) => ({ ...spin })),
      survivors: [...round.survivors],
    })),
    playerSuccesses: player.successes,
    won,
    entry,
    payout,
    net,
    playerTotal: player.finalSkin.price,
    opponentTotal,
    playerSkins: [{ ...player.finalSkin }],
    opponentSkins: participants.slice(1).map((participant) => ({ ...participant.finalSkin })),
    participants: participants.map((participant) => ({
      ...participant,
      steps: participant.steps.map((step) => ({
        ...step,
        skin: { ...step.skin },
      })),
      finalSkin: { ...participant.finalSkin },
    })),
  })
  saveState()

  res.json({
    ok: true,
    mode: 'upgrade',
    won,
    players,
    entry,
    payout,
    net,
    tiebreak,
    tiebreakRounds,
    playerIndex: 0,
    winnerId: winner?.id || '',
    winnerName: winner?.name || '',
    baseSkin,
    participants,
    wonItems,
    user: publicUser(user),
    daily: buildDaily(),
    message: won
      ? `Победа в апгрейд-батле! Забрано ${formatGold(payout)}`
      : `Поражение: ${winner?.name || 'соперник'} оказался сильнее`,
  })
})

app.post('/api/buy-skin', auth, (req, res) => {
  const skinId = String(req.body?.skinId || '')
  const skin = SKIN_BY_ID.get(skinId)
  const user = req.user
  if (!skin) return sendError(res, 404, 'SKIN_NOT_FOUND', 'Скин не найден')
  if (user.balance + 1e-9 < skin.price) {
    return sendError(res, 400, 'INSUFFICIENT_FUNDS', 'Недостаточно средств', { user: publicUser(user) })
  }

  user.balance = roundGold(user.balance - skin.price)
  const entry = makeInventoryEntry(skin)
  user.inventory.unshift(entry)
  saveState()

  res.json({
    ok: true,
    bought: { ...skin, instanceId: entry.instanceId, obtainedAt: entry.obtainedAt },
    user: publicUser(user),
    daily: buildDaily(),
    message: `${skin.name} добавлен в инвентарь`,
  })
})

app.post('/api/deposit', auth, (req, res) => {
  const amount = Math.floor(Number(req.body?.amount))
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_DEPOSIT) {
    return sendError(
      res,
      400,
      'BAD_AMOUNT',
      `Введите сумму от 1 до ${formatGold(MAX_DEPOSIT)}`,
    )
  }

  const user = req.user
  const daily = buildDaily()
  // Владелец и скрытый администратор пополняются без дневного лимита.
  const unlimited = user.role === 'admin' || user.role === 'owner'

  if (!unlimited && amount > daily.remaining + 1e-9) {
    return sendError(
      res,
      403,
      'DAILY_LIMIT',
      `Дневной лимит пополнения: осталось ${formatGold(daily.remaining)}. Уменьшите сумму или дождитесь сброса в 00:00.`,
      { daily, user: publicUser(user) },
    )
  }

  user.balance = roundGold(user.balance + amount)
  if (!unlimited) {
    state.dailyDistributed = roundGold(Number(state.dailyDistributed || 0) + amount)
  }

  const event = winterEventInfo()
  const eventPercent = user.role === 'player' && event.active ? event.depositBonusPercent : 0
  const promoPercent = Math.max(0, Number(user.depositBoost?.percent) || 0)
  const eventBonus = roundGold(amount * (eventPercent / 100))
  const promoBonus = roundGold(amount * (promoPercent / 100))
  const bonus = roundGold(eventBonus + promoBonus)
  if (bonus > 0) user.balance = roundGold(user.balance + bonus)
  if (promoPercent > 0) user.depositBoost = null
  const snowflakesEarned = event.active
    ? awardWinterSnowflakes(user, Math.max(1, Math.floor(amount / 50)))
    : 0
  saveState()

  const bonusParts = []
  if (eventBonus > 0) bonusParts.push(`зимний бонус +${formatGold(eventBonus)}`)
  if (promoBonus > 0) bonusParts.push(`промокод +${formatGold(promoBonus)}`)
  const snowflakeNote = snowflakesEarned > 0 ? ` · +${snowflakesEarned} ❄` : ''

  res.json({
    ok: true,
    amount,
    bonus,
    eventBonus,
    promoBonus,
    promoPercent,
    snowflakesEarned,
    credited: roundGold(amount + bonus),
    unlimited,
    event,
    user: publicUser(user),
    daily: buildDaily(),
    message: `${
      bonus > 0
        ? `Демо-донат +${formatGold(amount)} · ${bonusParts.join(' · ')}`
        : unlimited
          ? `Пополнение +${formatGold(amount)} без лимита`
          : `Демо-донат +${formatGold(amount)}`
    }${snowflakeNote}`,
  })
})

app.post('/api/logout', auth, (_req, res) => {
  // Токены stateless; клиент удаляет его локально.
  res.json({ ok: true })
})

/* ------------------------------------------------------------------ */
/*  CS2 game routing                                                   */
/* ------------------------------------------------------------------ */

/*
 * Полный паритет с режимом Standoff 2 без дублирования API: запросы /api/cs2/*
 * выполняются тем же обработчиком, что и /api/*, но с подменённым
 * состоянием, каталогом, кейсами и печатями CS2. Все обработчики
 * синхронные, поэтому подмена глобалов безопасна в рамках одного запроса.
 */
app.use('/api/cs2', (req, res, next) => {
  if (!cs2State) return next()
  const suffix = req.url || '/'
  req.url = `/api${suffix}`
  req.originalUrl = `/api${suffix}`
  req.__cs2Inner = true
  useGame('cs2')
  let restored = false
  const restore = () => {
    if (restored) return
    restored = true
    useGame('stand')
  }
  try {
    app.handle(req, res, (error) => {
      restore()
      if (error) next(error)
    })
  } finally {
    if (res.headersSent) restore()
  }
})

/* ------------------------------------------------------------------ */
/*  Static build (production)                                         */
/* ------------------------------------------------------------------ */

// Отдельной публичной админ-панели нет: раздел «Заявки» живёт внутри SPA и
// защищён проверкой роли owner на сервере. Прямой заход на /admin закрыт.
app.get(['/admin', '/admin/*'], (_req, res) => {
  res.status(403).type('text/plain; charset=utf-8').send('403 Forbidden')
})

const distPath = path.join(__dirname, 'dist')
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath, { dotfiles: 'ignore' }))
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next()
    res.sendFile(path.join(distPath, 'index.html'))
  })
}

app.use('/api', (_req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'API route not found' } })
})

app.use((err, _req, res, _next) => {
  if (err?.type === 'entity.too.large') {
    return res
      .status(413)
      .json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Слишком большой запрос' } })
  }
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res
      .status(400)
      .json({ error: { code: 'INVALID_JSON', message: 'Некорректный JSON в запросе' } })
  }
  console.error(err)
  if (res.headersSent) return
  res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Внутренняя ошибка сервера' } })
})

function formatGold(value) {
  const suffix = activeGame === 'cs2' ? 'КС' : 'G'
  return `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value || 0)} ${suffix}`
}

applyOwnerPasswordReset()
ensureDay()
saveState()

if (ENABLE_ADMIN_ACCOUNT && !ADMIN_ACCOUNT_ENABLED) {
  console.warn(
    'ENABLE_ADMIN_ACCOUNT=true проигнорирован: задайте ADMIN_PASSWORD длиной не менее 8 символов',
  )
}
if (IS_PRODUCTION && !process.env.OWNER_PASSWORD) {
  console.warn(
    'WARNING: OWNER_PASSWORD не задан — используется локальный пароль по умолчанию. Задайте надёжный OWNER_PASSWORD.',
  )
}

app.listen(PORT, () => {
  console.log(`ACEDROP API: http://localhost:${PORT}`)
  if (!IS_PRODUCTION) {
    const localAccounts = [
      ENABLE_PLAYER_DEMO ? 'player' : '',
      ADMIN_ACCOUNT_ENABLED ? 'admin' : '',
    ].filter(Boolean)
    if (localAccounts.length) console.log(`Local demo accounts: ${localAccounts.join(', ')}`)
  } else if (!process.env.SESSION_SECRET) {
    console.warn(
      'WARNING: задайте SESSION_SECRET в переменных окружения перед публичным деплоем',
    )
  }
})
