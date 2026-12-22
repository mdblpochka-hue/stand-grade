/* ------------------------------------------------------------------ */
/*  STAND GRADE · synth sounds                                          */
/*  Синтезированные эффекты в духе кейс-сайтов: тики рулетки,          */
/*  нарастание при апгрейде, победные и проигрышные аккорды.           */
/* ------------------------------------------------------------------ */

import { isWinterTheme } from './theme'

const SOUND_KEY = 'stand_grade_sound'

// Сгенерированные WAV-эффекты (scripts/generate-sfx.mjs).
// Версия в query-строке сбрасывает кэш при обновлении звука.
const UPGRADE_SFX = {
  win: '/sounds/upgrade-win.wav?v=1',
  lose: '/sounds/upgrade-lose.wav?v=16',
}
const sfxBuffers = new Map()
const sfxLoading = new Map()

let audioContext = null
let enabled = true
let lastResultSoundAt = 0
let lastErrorAt = 0

try {
  enabled = localStorage.getItem(SOUND_KEY) !== 'off'
} catch {
  /* localStorage may be unavailable */
}

function ensureContext() {
  if (typeof window === 'undefined') return null
  const Ctor = window.AudioContext || window.webkitAudioContext
  if (!Ctor) return null
  if (!audioContext) audioContext = new Ctor()
  if (audioContext.state === 'suspended') {
    audioContext.resume().catch(() => {})
  }
  return audioContext
}

export function unlockAudio() {
  const ctx = ensureContext()
  if (!ctx) return
  // Предзагрузка стингеров апгрейда, чтобы первый результат звучал сразу.
  loadUpgradeSfx('win')
  loadUpgradeSfx('lose')
}

function loadUpgradeSfx(name) {
  if (sfxBuffers.has(name)) return Promise.resolve(sfxBuffers.get(name))
  const pending = sfxLoading.get(name)
  if (pending) return pending
  const ctx = ensureContext()
  if (!ctx) return Promise.resolve(null)
  const url = UPGRADE_SFX[name]
  if (!url) return Promise.resolve(null)
  const request = fetch(url)
    .then((response) => {
      if (!response.ok) throw new Error(`sfx ${name}: HTTP ${response.status}`)
      return response.arrayBuffer()
    })
    .then(
      (data) =>
        new Promise((resolve, reject) => {
          ctx.decodeAudioData(data, resolve, reject)
        }),
    )
    .then((buffer) => {
      sfxBuffers.set(name, buffer)
      sfxLoading.delete(name)
      return buffer
    })
    .catch(() => {
      sfxLoading.delete(name)
      return null
    })
  sfxLoading.set(name, request)
  return request
}

function playSfxBuffer(ctx, buffer, { rate = 1, gain = 0.62, destination } = {}) {
  const source = ctx.createBufferSource()
  const volume = ctx.createGain()
  source.buffer = buffer
  source.playbackRate.value = rate
  volume.gain.value = gain
  source.connect(volume)
  volume.connect(destination || ctx.destination)
  source.start()
}

export function isSoundEnabled() {
  return enabled
}

export function setSoundEnabled(value) {
  enabled = Boolean(value)
  try {
    localStorage.setItem(SOUND_KEY, enabled ? 'on' : 'off')
  } catch {
    /* ignore */
  }
}

function tone({ freq, duration = 0.12, type = 'triangle', gain = 0.05, slideTo, delay = 0 }) {
  if (!enabled) return
  const ctx = ensureContext()
  if (!ctx) return
  const startAt = ctx.currentTime + delay
  const oscillator = ctx.createOscillator()
  const volume = ctx.createGain()
  oscillator.type = type
  oscillator.frequency.setValueAtTime(freq, startAt)
  if (slideTo) {
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), startAt + duration)
  }
  volume.gain.setValueAtTime(0.0001, startAt)
  volume.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), startAt + 0.012)
  volume.gain.exponentialRampToValueAtTime(0.0001, startAt + duration)
  oscillator.connect(volume)
  volume.connect(ctx.destination)
  oscillator.start(startAt)
  oscillator.stop(startAt + duration + 0.03)
}

function tick(freq, gain = 0.024) {
  tone({ freq, duration: 0.035, type: 'square', gain })
}

/** Мягкий колокольчик для новогоднего режима. */
function bell(freq, { duration = 0.3, gain = 0.02, delay = 0 } = {}) {
  tone({ freq, duration, type: 'sine', gain, delay })
  tone({
    freq: freq * 2.01,
    duration: duration * 0.55,
    type: 'sine',
    gain: gain * 0.34,
    delay: delay + 0.006,
  })
  tone({
    freq: freq * 2.98,
    duration: duration * 0.34,
    type: 'sine',
    gain: gain * 0.15,
    delay: delay + 0.012,
  })
}

function winterSparkle(base = 1046.5, gain = 0.016) {
  ;[base, base * 1.25, base * 1.5, base * 2].forEach((freq, index) => {
    bell(freq, { duration: 0.34, gain, delay: index * 0.06 })
  })
}

/**
 * Тики, синхронные по ощущению со скоростью ленты:
 * медленный старт, быстрый центр, долгое затухание.
 */
export function startSpinSound(duration, variant = 'case') {
  if (!enabled) return () => {}
  const ctx = ensureContext()
  if (!ctx) return () => {}
  const startedAt = performance.now()
  const timers = []
  let stopped = false
  let tickIndex = 0
  const winter = isWinterTheme()
  const base = variant === 'upgrade' ? 1.35 : 1

  const schedule = () => {
    if (stopped) return
    const elapsed = performance.now() - startedAt
    const progress = Math.min(1, elapsed / Math.max(120, duration))
    if (progress >= 1) return
    const speed = Math.sin(Math.PI * progress)
    if (winter) {
      tone({
        freq: (1500 + 950 * speed) * base,
        duration: 0.045,
        type: 'sine',
        gain: variant === 'upgrade' ? 0.016 : 0.019,
      })
      if (tickIndex % 4 === 0) {
        bell((2100 + 900 * speed) * base, { duration: 0.22, gain: 0.007 })
      }
    } else {
      tick((1150 + 900 * speed) * base, variant === 'upgrade' ? 0.02 : 0.026)
      if (variant === 'upgrade' && progress > 0.55 && progress < 0.6) {
        tone({ freq: 220, slideTo: 640, duration: 0.3, type: 'sawtooth', gain: 0.012 })
      }
    }
    tickIndex += 1
    const delay = Math.max(34, 245 - 208 * speed)
    timers.push(setTimeout(schedule, delay))
  }

  schedule()

  return () => {
    stopped = true
    timers.forEach((timer) => clearTimeout(timer))
  }
}

/**
 * Прокрутка снежной рулетки: ледяные тики, которые ускоряются,
 * а затем плавно замедляются к остановке. Отдельный звук, не как у кейсов.
 */
export function startSnowWheelSpin(duration = 3800) {
  if (!enabled) return () => {}
  const ctx = ensureContext()
  if (!ctx) return () => {}
  const startedAt = performance.now()
  const timers = []
  let stopped = false
  let index = 0

  tone({ freq: 280, slideTo: 760, duration: 0.32, type: 'sine', gain: 0.01 })
  tone({ freq: 1900, slideTo: 2500, duration: 0.22, type: 'sine', gain: 0.008, delay: 0.04 })

  const schedule = () => {
    if (stopped) return
    const elapsed = performance.now() - startedAt
    const progress = Math.min(1, elapsed / Math.max(200, duration))
    if (progress >= 1) return
    const slow = Math.min(1, Math.max(0, (progress - 0.64) / 0.36))
    const pitch = 1 - slow * 0.14 + (index % 3) * 0.025
    tone({ freq: 1760 * pitch, duration: 0.045, type: 'sine', gain: 0.019 })
    tone({ freq: 2640 * pitch, duration: 0.028, type: 'sine', gain: 0.007, delay: 0.004 })
    if (index % 4 === 0) {
      bell(1320 * pitch, { duration: 0.2, gain: 0.007 })
    }
    index += 1
    const delay =
      progress < 0.64
        ? 46 + progress * 22
        : 46 + Math.pow(slow, 2) * 280
    timers.push(setTimeout(schedule, delay))
  }

  schedule()
  return () => {
    stopped = true
    timers.forEach((timer) => clearTimeout(timer))
  }
}

/** Результат снежной рулетки — свой набор звуков под тип приза. */
export function playSnowWheelResult(prize = {}) {
  if (!enabled) return
  lastResultSoundAt = Date.now()
  const type = prize?.type || 'gold'
  const amount = Number(prize?.amount) || 0
  const skinPrice = Number(prize?.price) || 0
  const skinRarity = String(prize?.rarity || '')
  const highSkin =
    type === 'skin' &&
    (skinPrice >= 1000 ||
      ['Legendary', 'Arcane', 'Covert', 'Extraordinary', 'Contraband'].includes(skinRarity))
  const rareSkin =
    type === 'skin' &&
    !highSkin &&
    (skinPrice >= 300 ||
      ['Epic', 'Classified', 'Restricted'].includes(skinRarity))

  if (highSkin || type === 'case' || (type === 'gold' && amount >= 250)) {
    ;[659.25, 783.99, 1046.5, 1318.51, 1567.98].forEach((freq, index) => {
      bell(freq, { duration: 0.42, gain: 0.02, delay: index * 0.07 })
    })
    winterSparkle(1567.98, 0.008)
    return
  }
  if (rareSkin || (type === 'gold' && amount >= 100)) {
    ;[659.25, 880, 1046.5].forEach((freq, index) => {
      bell(freq, { duration: 0.34, gain: 0.018, delay: index * 0.07 })
    })
    return
  }
  if (type === 'snowflakes') {
    ;[1318.51, 1760, 2093].forEach((freq, index) => {
      bell(freq, { duration: 0.26, gain: 0.014, delay: index * 0.06 })
    })
    return
  }
  bell(783.99, { duration: 0.28, gain: 0.016 })
  bell(1046.5, { duration: 0.26, gain: 0.011, delay: 0.07 })
}

export function playCaseResult(rarity = 'Common') {
  if (!enabled) return
  lastResultSoundAt = Date.now()
  const order = ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Arcane', 'Nameless']
  const cs2Tiers = {
    'Consumer Grade': 0,
    'Industrial Grade': 1,
    'Mil-Spec Grade': 2,
    Restricted: 3,
    Classified: 4,
    Covert: 5,
    Extraordinary: 6,
    Contraband: 6,
  }
  const tier = cs2Tiers[rarity] ?? Math.max(0, order.indexOf(rarity))
  if (isWinterTheme()) {
    playWinterCaseResult(tier)
    return
  }
  const baseNotes = [392, 523.25, 659.25, 783.99, 987.77, 1174.66, 1396.91]
  const notes = baseNotes.slice(0, 3 + Math.min(4, tier))
  notes.forEach((freq, index) => {
    tone({
      freq,
      duration: 0.26,
      type: tier >= 5 ? 'triangle' : 'sine',
      gain: 0.05,
      delay: index * 0.075,
    })
  })
  if (tier >= 4) {
    tone({ freq: notes[notes.length - 1] * 2, duration: 0.4, type: 'sine', gain: 0.035, delay: 0.34 })
  }
}

/** Зимний дроп из кейса: чем выше редкость, тем богаче перезвон. */
function playWinterCaseResult(tier) {
  const notes = [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98, 2093]
  const count = Math.min(notes.length, 2 + Math.min(4, tier))
  for (let index = 0; index < count; index += 1) {
    bell(notes[index], {
      duration: 0.34 + index * 0.015,
      gain: 0.016 + Math.min(index, 3) * 0.002,
      delay: index * 0.065,
    })
  }
  if (tier >= 2) {
    tone({ freq: 130.81, duration: 0.5, type: 'triangle', gain: 0.012 })
  }
  if (tier >= 4) {
    bell(2637.02, { duration: 0.32, gain: 0.008, delay: 0.3 })
    bell(3135.96, { duration: 0.28, gain: 0.006, delay: 0.38 })
  }
  if (tier >= 5) {
    ;[2093, 2637, 3136, 3520].forEach((freq, index) => {
      tone({ freq, duration: 0.12, type: 'sine', gain: 0.006, delay: 0.45 + index * 0.05 })
    })
  }
}

/**
 * Результат апгрейда. Победа — сгенерированный WAV-стингер,
 * провал — синтезированный кибер-сброс (см. playUpgradeLoseSound).
 * В новогоднем сезоне используются отдельные зимние звуки.
 */
export function playUpgradeResult(won) {
  if (!enabled) return
  lastResultSoundAt = Date.now()
  if (isWinterTheme()) {
    if (won) playWinterUpgradeWin()
    else playWinterUpgradeLose()
    return
  }
  if (!won) {
    playUpgradeLoseSound()
    return
  }
  const ctx = ensureContext()
  if (!ctx) return
  const cached = sfxBuffers.get('win')
  if (cached) {
    playSfxBuffer(ctx, cached, {
      rate: 0.985 + Math.random() * 0.03,
      gain: 0.58,
    })
    return
  }
  // Догружаем на будущее, а текущий результат озвучиваем синтезом.
  loadUpgradeSfx('win')
  synthUpgradeWin()
}

/** Победный зимний апгрейд: колокольчики + тёплый аккорд. */
function playWinterUpgradeWin() {
  const melody = [1046.5, 1318.51, 1567.98, 2093]
  melody.forEach((freq, index) => {
    bell(freq, { duration: 0.5, gain: 0.024, delay: index * 0.085 })
  })
  tone({ freq: 261.63, duration: 0.75, type: 'triangle', gain: 0.018 })
  tone({ freq: 392, duration: 0.7, type: 'sine', gain: 0.012, delay: 0.05 })
  tone({ freq: 523.25, duration: 0.55, type: 'sine', gain: 0.01, delay: 0.12 })
  bell(2637.02, { duration: 0.45, gain: 0.01, delay: 0.48 })
  bell(3135.96, { duration: 0.4, gain: 0.008, delay: 0.56 })
}

/** Проигранный зимний апгрейд: ледяной спад и низкий колокол. */
function playWinterUpgradeLose() {
  const melody = [659.25, 523.25, 392, 311.13]
  melody.forEach((freq, index) => {
    bell(freq, {
      duration: 0.48,
      gain: Math.max(0.008, 0.018 - index * 0.002),
      delay: index * 0.105,
    })
  })
  tone({ freq: 1800, slideTo: 420, duration: 0.1, type: 'sine', gain: 0.009 })
  tone({ freq: 240, slideTo: 128, duration: 0.45, type: 'triangle', gain: 0.018, delay: 0.1 })
  tone({ freq: 1400, slideTo: 260, duration: 0.5, type: 'sine', gain: 0.007, delay: 0.05 })
  bell(196, { duration: 0.5, gain: 0.012, delay: 0.36 })
}

function distortionCurve(amount = 2.3) {
  const size = 1024
  const curve = new Float32Array(size)
  for (let i = 0; i < size; i += 1) {
    const x = (i / (size - 1)) * 2 - 1
    curve[i] = Math.tanh(amount * x)
  }
  return curve
}

/**
 * Провал апгрейда. Основной звук — обработанная запись с serega drop:
 * чуть медленнее и длиннее оригинала. Пока файл не загрузился, играет
 * синтез-фолбэк: низкий импульс + пила 300 → 60 Гц.
 * options.context/destination используются для offline-рендера превью.
 */
export function playUpgradeLoseSound(options = {}) {
  if (!enabled && !options.context) return
  const ctx = options.context || ensureContext()
  if (!ctx) return

  // Основной звук — обработанная запись с serega drop.
  const cached = sfxBuffers.get('lose')
  if (cached) {
    playSfxBuffer(ctx, cached, {
      rate: 1,
      gain: 0.55,
      destination: options.destination,
    })
    return
  }
  if (!options.context) loadUpgradeSfx('lose')

  const destination = options.destination || ctx.destination

  const start = ctx.currentTime + 0.005
  const master = ctx.createGain()
  master.gain.value = 1.25
  master.connect(destination)

  // 1. Глухой низкочастотный импульс.
  const thump = ctx.createOscillator()
  const thumpGain = ctx.createGain()
  thump.type = 'sine'
  thump.frequency.setValueAtTime(115, start)
  thump.frequency.exponentialRampToValueAtTime(42, start + 0.16)
  thumpGain.gain.setValueAtTime(0.0001, start)
  thumpGain.gain.exponentialRampToValueAtTime(0.26, start + 0.004)
  thumpGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.2)
  thump.connect(thumpGain)
  thumpGain.connect(master)
  thump.start(start)
  thump.stop(start + 0.22)

  // Короткий шумовой транзиент — «стоп» ленты.
  const noiseLength = Math.max(1, Math.floor(ctx.sampleRate * 0.04))
  const noiseBuffer = ctx.createBuffer(1, noiseLength, ctx.sampleRate)
  const noiseData = noiseBuffer.getChannelData(0)
  for (let i = 0; i < noiseLength; i += 1) {
    noiseData[i] = Math.random() * 2 - 1
  }
  const noise = ctx.createBufferSource()
  const noiseFilter = ctx.createBiquadFilter()
  const noiseGain = ctx.createGain()
  noise.buffer = noiseBuffer
  noiseFilter.type = 'lowpass'
  noiseFilter.frequency.value = 2400
  noiseGain.gain.setValueAtTime(0.0001, start)
  noiseGain.gain.exponentialRampToValueAtTime(0.08, start + 0.002)
  noiseGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.035)
  noise.connect(noiseFilter)
  noiseFilter.connect(noiseGain)
  noiseGain.connect(master)
  noise.start(start)
  noise.stop(start + 0.05)

  // 2. Диссонансный электронный «срыв»: малая секунда 330/349 Гц.
  ;[330, 349.23].forEach((freq) => {
    const bite = ctx.createOscillator()
    const biteFilter = ctx.createBiquadFilter()
    const biteGain = ctx.createGain()
    bite.type = 'square'
    bite.frequency.setValueAtTime(freq, start)
    bite.frequency.exponentialRampToValueAtTime(freq * 0.55, start + 0.09)
    biteFilter.type = 'lowpass'
    biteFilter.frequency.value = 1100
    biteGain.gain.setValueAtTime(0.0001, start)
    biteGain.gain.exponentialRampToValueAtTime(0.04, start + 0.003)
    biteGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.1)
    bite.connect(biteFilter)
    biteFilter.connect(biteGain)
    biteGain.connect(master)
    bite.start(start)
    bite.stop(start + 0.12)
  })

  // 3. Падение пилы 300 → 60 Гц: два расстроенных голоса + саб.
  const dropStart = start + 0.09
  const dropEnd = dropStart + 0.5
  const dropFilter = ctx.createBiquadFilter()
  const shaper = ctx.createWaveShaper()
  const dropGain = ctx.createGain()
  dropFilter.type = 'lowpass'
  dropFilter.Q.value = 4
  dropFilter.frequency.setValueAtTime(1300, dropStart)
  dropFilter.frequency.exponentialRampToValueAtTime(260, dropEnd)
  shaper.curve = distortionCurve(2.6)
  dropGain.gain.setValueAtTime(0.0001, dropStart)
  dropGain.gain.exponentialRampToValueAtTime(0.14, dropStart + 0.012)
  dropGain.gain.setValueAtTime(0.14, dropStart + 0.3)
  dropGain.gain.exponentialRampToValueAtTime(0.0001, dropStart + 0.5)
  dropFilter.connect(shaper)
  shaper.connect(dropGain)
  dropGain.connect(master)

  ;[-6, 7].forEach((detune) => {
    const saw = ctx.createOscillator()
    saw.type = 'sawtooth'
    saw.detune.value = detune
    saw.frequency.setValueAtTime(300, dropStart)
    saw.frequency.exponentialRampToValueAtTime(60, dropEnd)
    saw.connect(dropFilter)
    saw.start(dropStart)
    saw.stop(dropStart + 0.52)
  })

  // Саб на октаву ниже для веса на нормальных колонках.
  const sub = ctx.createOscillator()
  const subGain = ctx.createGain()
  sub.type = 'sine'
  sub.frequency.setValueAtTime(150, dropStart)
  sub.frequency.exponentialRampToValueAtTime(30, dropEnd)
  subGain.gain.setValueAtTime(0.0001, dropStart)
  subGain.gain.exponentialRampToValueAtTime(0.06, dropStart + 0.012)
  subGain.gain.setValueAtTime(0.06, dropStart + 0.3)
  subGain.gain.exponentialRampToValueAtTime(0.0001, dropStart + 0.5)
  sub.connect(subGain)
  subGain.connect(master)
  sub.start(dropStart)
  sub.stop(dropStart + 0.52)

  // Общий плавный спад без щелчка в конце.
  master.gain.setValueAtTime(1.25, start)
  master.gain.setValueAtTime(1.25, start + 0.56)
  master.gain.exponentialRampToValueAtTime(0.0001, start + 0.7)
}

function synthUpgradeWin() {
  ;[523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((freq, index) => {
    tone({ freq, duration: 0.3, type: 'triangle', gain: 0.055, delay: index * 0.085 })
  })
}

export function playGlyphSkip() {
  if (!enabled) return
  if (isWinterTheme()) {
    tone({ freq: 1600, slideTo: 420, duration: 0.22, type: 'sine', gain: 0.014 })
    bell(1760, { duration: 0.2, gain: 0.01, delay: 0.04 })
    tone({ freq: 320, slideTo: 120, duration: 0.18, type: 'triangle', gain: 0.012, delay: 0.08 })
    return
  }
  tone({ freq: 760, slideTo: 150, duration: 0.3, type: 'sawtooth', gain: 0.025 })
  tone({ freq: 320, slideTo: 90, duration: 0.24, type: 'triangle', gain: 0.03, delay: 0.05 })
  tone({ freq: 1180, duration: 0.08, type: 'square', gain: 0.012, delay: 0.22 })
}

/**
 * Результат открытия глифов:
 * jackpot — дроп 2x+ (фанфары + искры), profit — окуп меньше 2x, loss — обычный проигрыш.
 */
export function playGlyphResult(tier = 'loss') {
  if (!enabled) return
  lastResultSoundAt = Date.now()
  if (isWinterTheme()) {
    playWinterGlyphResult(tier)
    return
  }
  if (tier === 'jackpot') {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98]
    notes.forEach((freq, index) => {
      tone({ freq, duration: 0.32, type: 'triangle', gain: 0.055, delay: index * 0.07 })
    })
    tone({ freq: 261.63, duration: 0.55, type: 'triangle', gain: 0.03 })
    tone({ freq: 2093, duration: 0.5, type: 'sine', gain: 0.03, delay: 0.42 })
    ;[2637.02, 3135.96, 3520].forEach((freq, index) => {
      tone({ freq, duration: 0.16, type: 'sine', gain: 0.018, delay: 0.5 + index * 0.06 })
    })
    return
  }
  if (tier === 'profit') {
    ;[659.25, 880, 1046.5].forEach((freq, index) => {
      tone({ freq, duration: 0.22, type: 'sine', gain: 0.045, delay: index * 0.08 })
    })
    return
  }
  ;[233.08, 196].forEach((freq, index) => {
    tone({
      freq,
      duration: 0.2,
      type: 'triangle',
      gain: 0.03,
      slideTo: freq * 0.9,
      delay: index * 0.09,
    })
  })
}

/** Зимний результат открытия глифов: отдельные звуки для jackpot/profit/loss. */
function playWinterGlyphResult(tier) {
  if (tier === 'jackpot') {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98, 2093]
    notes.forEach((freq, index) => {
      bell(freq, { duration: 0.5, gain: 0.022, delay: index * 0.07 })
    })
    tone({ freq: 261.63, duration: 0.7, type: 'triangle', gain: 0.02 })
    ;[2637.02, 3135.96, 3520].forEach((freq, index) => {
      bell(freq, { duration: 0.35, gain: 0.009, delay: 0.5 + index * 0.06 })
    })
    return
  }
  if (tier === 'profit') {
    ;[659.25, 880, 1046.5].forEach((freq, index) => {
      bell(freq, { duration: 0.32, gain: 0.018, delay: index * 0.08 })
    })
    return
  }
  ;[392, 311.13, 261.63].forEach((freq, index) => {
    bell(freq, { duration: 0.3, gain: 0.013, delay: index * 0.08 })
  })
  tone({ freq: 1200, slideTo: 320, duration: 0.3, type: 'sine', gain: 0.006 })
}

export function playCoin() {
  if (!enabled) return
  if (isWinterTheme()) {
    bell(1318.5, { duration: 0.24, gain: 0.016 })
    bell(1760, { duration: 0.2, gain: 0.01, delay: 0.06 })
    return
  }
  tone({ freq: 880, duration: 0.09, type: 'square', gain: 0.02 })
  tone({ freq: 1318.5, duration: 0.16, type: 'square', gain: 0.018, delay: 0.07 })
}

let lastUiPitch = 1
let lastItemPitch = 1

// Подбирает новую высоту так, чтобы два одинаковых действия подряд
// не звучали точной копией друг друга.
function nextPitch(spread, previous) {
  let pitch = previous
  const minDelta = spread * 0.35
  for (let attempt = 0; attempt < 8; attempt += 1) {
    pitch = 1 + (Math.random() * 2 - 1) * spread
    if (Math.abs(pitch - previous) >= minDelta) break
  }
  return pitch
}

/** Короткий щелчок для обычных кнопок интерфейса. */
export function playUiClick() {
  if (!enabled) return
  if (Date.now() - lastErrorAt < 120) return
  const pitch = nextPitch(0.045, lastUiPitch)
  lastUiPitch = pitch
  if (isWinterTheme()) {
    tone({
      freq: 1320 * pitch,
      slideTo: 1780 * pitch,
      duration: 0.055,
      type: 'sine',
      gain: 0.013,
    })
    tone({
      freq: 2640 * pitch,
      duration: 0.03,
      type: 'sine',
      gain: 0.005,
      delay: 0.01,
    })
    return
  }
  const fall = 0.64 + Math.random() * 0.12
  const shimmer = 1.85 + Math.random() * 0.3
  const freq = 920 * pitch
  tone({ freq, slideTo: freq * fall, duration: 0.04 + Math.random() * 0.012, type: 'square', gain: 0.018 })
  tone({ freq: freq * shimmer, duration: 0.018 + Math.random() * 0.008, type: 'sine', gain: 0.007, delay: 0.004 })
}

/** Мягкий «поп» при выборе предмета в инвентаре, крафте или апгрейде. */
export function playItemSelect() {
  if (!enabled) return
  if (Date.now() - lastErrorAt < 120) return
  const pitch = nextPitch(0.06, lastItemPitch)
  lastItemPitch = pitch
  if (isWinterTheme()) {
    bell(1046.5 * pitch, { duration: 0.2, gain: 0.015 })
    bell(1568 * pitch, { duration: 0.18, gain: 0.009, delay: 0.045 })
    return
  }
  const freq = 560 * pitch
  const lift = 1.38 + Math.random() * 0.18
  const shimmer = 1.88 + Math.random() * 0.24
  const delay = 0.045 + Math.random() * 0.012
  tone({ freq, slideTo: freq * lift, duration: 0.08 + Math.random() * 0.02, type: 'triangle', gain: 0.03 })
  tone({ freq: freq * shimmer, duration: 0.1 + Math.random() * 0.025, type: 'sine', gain: 0.016, delay })
}

/** Низкий короткий сигнал ошибки — не похож на клик или выбор предмета. */
export function playError() {
  if (!enabled) return
  // Если только что отыграл звук результата (например, проигрыш апгрейда),
  // не накладываем сверху ещё один сигнал.
  if (Date.now() - lastResultSoundAt < 700) return
  lastErrorAt = Date.now()
  const pitch = 1 + (Math.random() * 2 - 1) * 0.03
  tone({ freq: 240 * pitch, slideTo: 168 * pitch, duration: 0.16, type: 'sawtooth', gain: 0.026 })
  tone({ freq: 182 * pitch, slideTo: 118 * pitch, duration: 0.2, type: 'triangle', gain: 0.022, delay: 0.07 })
}
