/*
 * Синхронизация каталога StandoffCraft.
 *
 * Публичные данные: https://standoffcraft.com/api/skins.
 * Сохраняем снимок в server-data/standoffcraft.js, чтобы приложению не нужен
 * был доступ к API во время работы. Кейсы — собственные, тематические
 * STAND GRADE, они описаны в server.js.
 *
 * Запуск: npm run sync:standoffcraft
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const API = 'https://standoffcraft.com'
const PAGE_SIZE = 100
const OUT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'server-data')
const OUT_FILE = path.join(OUT_DIR, 'standoffcraft.js')

const NON_WEAPON = new Set([
  '',
  'Sticker',
  'Charm',
  'Agent',
  'Agent T',
  'Agent CT',
  'Case',
  'Graffiti',
])

const WEAPON_TYPES = new Set([
  'AWM', 'AKR', 'AKR12', 'M4', 'M4A1', 'G22', 'USP', 'Desert Eagle', 'P90', 'P350',
  'UMP45', 'MP7', 'MP5', 'MAC10', 'TEC-9', 'M16', 'M40', 'M60', 'M110', 'FAMAS',
  'FN FAL', 'SM1014', 'SPAS', 'Berettas', 'Akimbo Uzi', 'VAL', 'Mallard', 'Karambit',
  'M9 Bayonet', 'Butterfly', 'Flip', 'Kunai', 'Mantis', 'Sting', 'Dual Daggers',
  'Kukri', 'Tanto', 'Fang', 'Stiletto', 'Gloves', 'F/S', 'Flash', 'Molotov', 'Smoke',
  'HE', 'Thermite',
])

function isValidItem(skin) {
  if (!skin || !skin.name) return false
  if (!Number.isFinite(Number(skin.price)) || Number(skin.price) <= 0) return false
  return Boolean(skin.image || skin.imageUrlWebp)
}

function isAgentItem(skin) {
  if (!skin) return false
  return /^Agent\b/i.test(String(skin.weapon || '')) || /^Agent\b/i.test(String(skin.name || ''))
}

function isWeaponItem(skin) {
  if (!isValidItem(skin)) return false
  if (!skin.weapon || NON_WEAPON.has(skin.weapon)) return false
  if (/^(Case|Sticker|Charm|Gift|Fragment|Agent|Graffiti|Pack)\b/i.test(skin.name || '')) {
    return false
  }
  return true
}

// В API встречаются перевёрнутые поля (weapon:"Twilight", name:"Butterfly").
function orientSkin(skin) {
  const weapon = String(skin.weapon || '').trim()
  const name = String(skin.name || '').trim()
  const swapped = WEAPON_TYPES.has(name) && !WEAPON_TYPES.has(weapon)
  const resultWeapon = swapped ? name : weapon
  return {
    weapon: resultWeapon === 'M9' ? 'M9 Bayonet' : resultWeapon,
    name: swapped ? weapon : name,
  }
}

const CONTAINER_WEAPONS = new Set([
  '',
  'Case',
  'Crate',
  'Box',
  'Weapon Case',
  'Sticker Pack',
  'Charm Pack',
  'Graffiti Pack',
  'GOLD PASS',
])

// StandoffCraft отдаёт кейсы/наборы как Nameless или с редкостью оружия.
// Для витрины у них отдельные категории, чтобы не показывать «Безымянный».
function containerRarity(oriented) {
  const weapon = String(oriented.weapon || '').trim()
  const lower = String(oriented.name || '').trim().toLowerCase()
  if (!CONTAINER_WEAPONS.has(weapon)) return null
  if (weapon === 'GOLD PASS' || lower.includes('gold pass')) return 'Pass'
  if (weapon === 'Sticker Pack' || lower.includes('sticker pack')) return 'StickerPack'
  if (weapon === 'Charm Pack' || lower.includes('charm pack') || lower.includes('charms pack')) return 'CharmPack'
  if (weapon === 'Graffiti Pack' || lower.includes('graffiti pack')) return 'GraffitiPack'
  if (lower.includes('gift box') || lower === 'gift box') return 'Gift'
  if (lower.includes('fragment')) return 'Fragment'
  if (weapon === 'Weapon Case' || weapon === 'Case' || lower.endsWith('case') || lower.includes(' case')) return 'Case'
  if (weapon === 'Crate' || lower.endsWith('crate') || lower.includes(' crate')) return 'Crate'
  if (weapon === 'Box' || lower.startsWith('box ')) return 'Box'
  return null
}

function displayName(skin) {
  const oriented = orientSkin(skin)
  const base =
    oriented.name.toLowerCase().startsWith(oriented.weapon.toLowerCase() + ' ')
      ? oriented.name
      : `${oriented.weapon} ${oriented.name}`
  return `${base}${skin.isStatTrak ? ' (StatTrack)' : ''}`.replace(/\s+/g, ' ').trim()
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: {
      accept: 'application/json',
      'user-agent': 'STAND-GRADE catalog sync (demo prototype)',
    },
  })
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
  return response.json()
}

async function fetchAllSkins() {
  const skins = []
  let page = 1
  let totalPages = 1
  do {
    const url = `${API}/api/skins?page=${page}&limit=${PAGE_SIZE}&search=&sortBy=price-desc`
    const data = await fetchJson(url)
    skins.push(...(data.skins || []))
    totalPages = Number(data.totalPages) || 1
    console.log(`  skins page ${page}/${totalPages}: ${skins.length}`)
    page += 1
    if (page <= totalPages) await new Promise((resolve) => setTimeout(resolve, 120))
  } while (page <= totalPages)
  return skins
}

async function main() {
  console.log('Fetching StandoffCraft catalog...')
  const rawSkins = await fetchAllSkins()

  // Каталог: все оружейные скины + дорогие не-скины (стикеры, брелоки,
  // агенты, кейсы и т.п.). Кейсы STAND GRADE собираются отдельно.
  const catalog = rawSkins
    .filter(
      (skin) =>
        isValidItem(skin) &&
        !isAgentItem(skin) &&
        (isWeaponItem(skin) || Number(skin.price) >= 1000),
    )
    .map((skin) => {
      const oriented = orientSkin(skin)
      return {
        id: skin.id,
        name: displayName(skin),
        baseName: oriented.name,
        weapon: oriented.weapon,
        rarity: containerRarity(oriented) || skin.rarity,
        price: Number(skin.price),
        image: skin.imageUrlWebp || skin.image,
        imagePng: skin.image,
        isStatTrak: Boolean(skin.isStatTrak),
        isSouvenir: Boolean(skin.isSouvenir),
        collection: 'Standoff 2',
      }
    })
    .sort((a, b) => a.price - b.price)

  const meta = {
    source: 'https://standoffcraft.com',
    fetchedAt: new Date().toISOString(),
    catalogSize: catalog.length,
  }

  await fs.mkdir(OUT_DIR, { recursive: true })
  const banner = `/* AUTO-GENERATED by scripts/sync-standoffcraft.mjs on ${meta.fetchedAt}. Do not edit manually. */\n`
  const body = `export const STANDOFFCRAFT_META = ${JSON.stringify(meta, null, 2)}\n\nexport const STANDOFFCRAFT_SKINS = ${JSON.stringify(catalog, null, 2)}\n`
  await fs.writeFile(OUT_FILE, banner + body, 'utf8')
  console.log(`\nSaved ${catalog.length} catalog items -> ${OUT_FILE}`)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
