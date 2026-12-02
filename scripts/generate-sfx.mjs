/* ------------------------------------------------------------------ */
/*  STAND GRADE · генератор SFX                                        */
/*  Синтезирует WAV-файлы для успешного и провального апгрейда.        */
/*  Запуск: npm run gen:sfx                                            */
/* ------------------------------------------------------------------ */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const OUT_DIR = path.join(__dirname, '..', 'public', 'sounds')
const SR = 44100

/* ----------------------------- утилиты ----------------------------- */

function makeBuffer(seconds) {
  return new Float32Array(Math.ceil(seconds * SR))
}

function mulberry32(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function addVoice(buffer, startSec, duration, sampleFn, gain = 1) {
  const start = Math.max(0, Math.round(startSec * SR))
  const length = Math.max(0, Math.round(duration * SR))
  const end = Math.min(buffer.length, start + length)
  for (let i = start; i < end; i += 1) {
    const t = (i - start) / SR
    buffer[i] += sampleFn(t) * gain
  }
}

function expDecay(t, rate) {
  return Math.exp(-t * rate)
}

function smoothAttack(t, attack = 0.008) {
  return attack <= 0 ? 1 : Math.min(1, t / attack)
}

function sineSweep(f0, f1, duration) {
  return (t) => {
    const k = Math.min(1, t / duration)
    const f = f0 + (f1 - f0) * k
    // фаза интеграла линейного свипа
    const phase = 2 * Math.PI * (f0 * t + ((f1 - f0) * t * t) / (2 * duration))
    return Math.sin(phase)
  }
}

function bell(buffer, startSec, freq, gain, decay = 4.2, duration = 1.1) {
  const partials = [
    { ratio: 1, amp: 1, rate: decay },
    { ratio: 2.01, amp: 0.42, rate: decay * 1.6 },
    { ratio: 3.03, amp: 0.2, rate: decay * 2.2 },
    { ratio: 4.71, amp: 0.11, rate: decay * 3 },
  ]
  for (const partial of partials) {
    addVoice(
      buffer,
      startSec,
      duration,
      (t) =>
        Math.sin(2 * Math.PI * freq * partial.ratio * t) *
        smoothAttack(t, 0.004) *
        expDecay(t, partial.rate),
      gain * partial.amp,
    )
  }
}

function warmPad(buffer, startSec, notes, gain, decay = 1.4, duration = 1.6) {
  for (const freq of notes) {
    addVoice(
      buffer,
      startSec,
      duration,
      (t) =>
        Math.sin(2 * Math.PI * freq * t) *
        smoothAttack(t, 0.03) *
        expDecay(t, decay),
      gain,
    )
    addVoice(
      buffer,
      startSec,
      duration,
      (t) =>
        Math.sin(2 * Math.PI * freq * 1.005 * t + 0.4) *
        smoothAttack(t, 0.04) *
        expDecay(t, decay * 1.25),
      gain * 0.45,
    )
  }
}

function subThump(buffer, startSec, f0, f1, duration, gain, decay = 4) {
  addVoice(
    buffer,
    startSec,
    duration,
    (t) => sineSweep(f0, f1, duration)(t) * smoothAttack(t, 0.003) * expDecay(t, decay),
    gain,
  )
}

function noiseSweep(buffer, startSec, duration, gain, fromCutoff, toCutoff, decay, seed) {
  const rng = mulberry32(seed)
  let y = 0
  addVoice(
    buffer,
    startSec,
    duration,
    (t) => {
      const k = Math.min(1, t / duration)
      const cutoff = fromCutoff + (toCutoff - fromCutoff) * k
      const a = 1 - Math.exp((-2 * Math.PI * cutoff) / SR)
      y += a * (rng() * 2 - 1 - y)
      return y * smoothAttack(t, 0.01) * expDecay(t, decay)
    },
    gain,
  )
}

function echo(buffer, taps) {
  const copy = Float32Array.from(buffer)
  for (const tap of taps) {
    const offset = Math.round(tap.delay * SR)
    for (let i = offset; i < buffer.length; i += 1) {
      buffer[i] += copy[i - offset] * tap.gain
    }
  }
}

function normalize(buffer, peakTarget) {
  let peak = 0
  for (let i = 0; i < buffer.length; i += 1) {
    const value = Math.abs(buffer[i])
    if (value > peak) peak = value
  }
  if (peak < 1e-6) return { peak: 0, rms: 0 }
  const scale = peakTarget / peak
  let sumSquares = 0
  for (let i = 0; i < buffer.length; i += 1) {
    buffer[i] *= scale
    sumSquares += buffer[i] * buffer[i]
  }
  return { peak: peakTarget, rms: Math.sqrt(sumSquares / buffer.length) }
}

function fadeEdges(buffer, fadeSec = 0.005) {
  const fade = Math.max(1, Math.round(fadeSec * SR))
  for (let i = 0; i < fade && i < buffer.length; i += 1) {
    const k = i / fade
    buffer[i] *= k
    buffer[buffer.length - 1 - i] *= k
  }
}

/* ------------------------------- WAV ------------------------------- */

function encodeWav(samples) {
  const dataSize = samples.length * 2
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20) // PCM
  buffer.writeUInt16LE(1, 22) // mono
  buffer.writeUInt32LE(SR, 24)
  buffer.writeUInt32LE(SR * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2)
  }
  return buffer
}

/* -------------------------- дизайн звуков --------------------------- */

/**
 * Успешный апгрейд: тёплый аккорд, восходящее арпеджио колокольчиков,
 * низкий «удар кассы» и искры в конце.
 */
function buildWin() {
  const duration = 1.9
  const buffer = makeBuffer(duration)

  // Мягкая подложка C-major
  warmPad(buffer, 0, [261.63, 329.63, 392.0, 523.25], 0.05, 1.35, 1.7)

  // Восходящее арпеджио: C5 E5 G5 C6 E6 G6
  const arpeggio = [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98]
  arpeggio.forEach((freq, index) => {
    bell(buffer, 0.02 + index * 0.082, freq, 0.115 - index * 0.008, 3.6, 1.15)
  })

  // Вес в начале
  subThump(buffer, 0, 105, 52, 0.32, 0.26, 4.2)

  // Искры сверху
  ;[2093.0, 2637.02, 3135.96].forEach((freq, index) => {
    addVoice(
      buffer,
      0.62 + index * 0.075,
      0.4,
      (t) => Math.sin(2 * Math.PI * freq * t) * smoothAttack(t, 0.004) * expDecay(t, 9),
      0.045,
    )
  })

  // Лёгкий воздушный шум-шиммер
  noiseSweep(buffer, 0.4, 0.9, 0.02, 6500, 2800, 2.4, 0x51f15e)

  echo(buffer, [
    { delay: 0.11, gain: 0.16 },
    { delay: 0.23, gain: 0.07 },
  ])

  const stats = normalize(buffer, 0.82)
  fadeEdges(buffer, 0.006)
  return { buffer, stats, duration }
}

/**
 * Провальный апгрейд: короткий щелчок, плотный низкий удар и
 * «останавливающаяся» пила с закрывающимся фильтром (tape-stop).
 * Держим звук сухим и коротким, без долгого шума.
 */
function buildLose() {
  const duration = 0.9
  const buffer = makeBuffer(duration)

  // Транзиент — щелчок, чтобы удар читался на любых колонках.
  noiseSweep(buffer, 0, 0.045, 0.2, 8000, 3000, 55, 0x51ee)

  // Основной удар: быстрый спад 190 → 57 Гц с мягкой сатурацией.
  let impactPhase = 0
  addVoice(
    buffer,
    0,
    0.28,
    (t) => {
      const k = Math.min(1, t / 0.28)
      const freq = 190 * Math.pow(0.3, k)
      impactPhase += (2 * Math.PI * freq) / SR
      return (
        Math.tanh(1.8 * Math.sin(impactPhase)) *
        smoothAttack(t, 0.0015) *
        expDecay(t, 8)
      )
    },
    0.34,
  )

  // Tape-stop: пила 540 → 59 Гц, фильтр 3400 → 340 Гц.
  let stopPhase = 0
  let stopFilter = 0
  addVoice(
    buffer,
    0.004,
    0.52,
    (t) => {
      const k = Math.min(1, t / 0.52)
      const freq = 540 * Math.pow(0.11, k)
      stopPhase += (2 * Math.PI * freq) / SR
      const saw = 2 * (stopPhase / (2 * Math.PI) - Math.floor(stopPhase / (2 * Math.PI) + 0.5))
      const cutoff = 3400 * Math.pow(0.1, k)
      const a = 1 - Math.exp((-2 * Math.PI * cutoff) / SR)
      stopFilter += a * (saw - stopFilter)
      return (
        Math.tanh(1.25 * stopFilter) *
        smoothAttack(t, 0.008) *
        expDecay(t, 3.4)
      )
    },
    0.15,
  )

  // Вес в самом начале.
  subThump(buffer, 0, 105, 48, 0.3, 0.24, 6.5)

  // Тихий хвост, чтобы звук не обрывался в тишину.
  noiseSweep(buffer, 0.06, 0.38, 0.045, 1300, 320, 7.5, 0x2d9a)

  const stats = normalize(buffer, 0.78)
  fadeEdges(buffer, 0.005)
  return { buffer, stats, duration }
}

/**
 * Альтернатива: сухой короткий «бонк» без tape-stop.
 * Файл можно послушать и переключить при желании.
 */
function buildLoseAlt() {
  const duration = 0.6
  const buffer = makeBuffer(duration)

  noiseSweep(buffer, 0, 0.03, 0.18, 6500, 2500, 90, 0x9e37)

  // Деревянный «бонк»: основной тон + терция.
  addVoice(
    buffer,
    0,
    0.22,
    (t) => {
      const body = Math.sin(2 * Math.PI * 248 * t) + 0.5 * Math.sin(2 * Math.PI * 372 * t)
      return (
        Math.tanh(1.7 * body) *
        smoothAttack(t, 0.0015) *
        expDecay(t, 16)
      )
    },
    0.3,
  )
  addVoice(
    buffer,
    0,
    0.16,
    (t) =>
      Math.sin(2 * Math.PI * 165 * t) *
      smoothAttack(t, 0.002) *
      expDecay(t, 20),
    0.22,
  )

  subThump(buffer, 0, 120, 54, 0.24, 0.26, 9)
  noiseSweep(buffer, 0.005, 0.14, 0.06, 3000, 600, 16, 0x77aa)

  const stats = normalize(buffer, 0.8)
  fadeEdges(buffer, 0.004)
  return { buffer, stats, duration }
}

/* ------------------------------- main ------------------------------ */

fs.mkdirSync(OUT_DIR, { recursive: true })

const outputs = [
  ['upgrade-win.wav', buildWin()],
  ['upgrade-lose.wav', buildLose()],
  ['upgrade-lose-alt.wav', buildLoseAlt()],
]

for (const [name, { buffer, stats, duration }] of outputs) {
  const wav = encodeWav(buffer)
  const file = path.join(OUT_DIR, name)
  fs.writeFileSync(file, wav)
  console.log(
    `${name} · ${duration.toFixed(2)}s · ${Math.round(wav.length / 1024)} KB · peak ${stats.peak.toFixed(2)} · rms ${stats.rms.toFixed(3)}`,
  )
}
