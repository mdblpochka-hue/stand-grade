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

function pianoNote(buffer, startSec, freq, gain, { decay = 3.4, duration = 1.4, vibrato = 0 } = {}) {
  const partials = [
    { ratio: 1, amp: 1, rate: decay },
    { ratio: 2, amp: 0.26, rate: decay * 1.7 },
    { ratio: 3.01, amp: 0.09, rate: decay * 2.4 },
    { ratio: 4.18, amp: 0.04, rate: decay * 3 },
  ]
  for (const partial of partials) {
    let phase = 0
    addVoice(
      buffer,
      startSec,
      duration,
      (t) => {
        const vibratoScale = vibrato ? 1 + Math.sin(2 * Math.PI * 5 * t) * vibrato : 1
        phase += (2 * Math.PI * freq * partial.ratio * vibratoScale) / SR
        return (
          Math.sin(phase) *
          smoothAttack(t, 0.003) *
          expDecay(t, partial.rate)
        )
      },
      gain * partial.amp,
    )
  }
}

function softPad(buffer, startSec, notes, gain, duration = 2.4, decay = 0.9) {
  for (const freq of notes) {
    let phaseA = 0
    let phaseB = 0
    addVoice(
      buffer,
      startSec,
      duration,
      (t) => {
        phaseA += (2 * Math.PI * freq) / SR
        phaseB += (2 * Math.PI * freq * 1.004) / SR
        const blend = Math.sin(phaseA) + 0.5 * Math.sin(phaseB + 0.7)
        return blend * smoothAttack(t, 0.14) * expDecay(t, decay)
      },
      gain,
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
 * Провальный апгрейд: тихая меланхоличная фортепианная фраза в A-moll.
 * Мягкие колокольчиковые ноты E5 → C5 → A4 → F4 → E4, бас и лёгкая подложка.
 */
function buildLose() {
  const duration = 2.5
  const buffer = makeBuffer(duration)

  // Подложка: A-moll, затем тихий F-major под предпоследней нотой.
  softPad(buffer, 0, [220.0, 261.63, 329.63], 0.014, 2.5, 0.85)
  softPad(buffer, 0.74, [174.61, 261.63, 349.23], 0.01, 1.7, 1.2)

  // Бас
  pianoNote(buffer, 0, 110.0, 0.16, { decay: 2.4, duration: 1.3 })
  pianoNote(buffer, 0.78, 87.31, 0.13, { decay: 2.6, duration: 1.2 })
  pianoNote(buffer, 1.1, 82.41, 0.11, { decay: 1.9, duration: 1.3 })

  // Мелодия
  pianoNote(buffer, 0, 659.25, 0.15, { decay: 3.4, duration: 1.5 })
  pianoNote(buffer, 0.24, 523.25, 0.14, { decay: 3.6, duration: 1.45 })
  pianoNote(buffer, 0.48, 440.0, 0.13, { decay: 3.8, duration: 1.5 })
  pianoNote(buffer, 0.78, 349.23, 0.12, { decay: 3.8, duration: 1.45 })
  pianoNote(buffer, 1.1, 329.63, 0.14, {
    decay: 2.4,
    duration: 1.4,
    vibrato: 0.0035,
  })

  // Далёкий отзвук
  pianoNote(buffer, 1.55, 659.25, 0.05, { decay: 5, duration: 0.9 })

  echo(buffer, [
    { delay: 0.09, gain: 0.16 },
    { delay: 0.19, gain: 0.08 },
    { delay: 0.31, gain: 0.035 },
  ])

  const stats = normalize(buffer, 0.72)
  fadeEdges(buffer, 0.01)
  return { buffer, stats, duration }
}

/**
 * Альтернатива в духе «sad trombone»: четыре нисходящие ноты
 * с вибрато и вау-фильтром. Файл можно послушать и переключить.
 */
function buildLoseBrass() {
  const duration = 2.1
  const buffer = makeBuffer(duration)
  const notes = [
    { freq: 233.08, start: 0.0, hold: 0.34 },
    { freq: 220.0, start: 0.32, hold: 0.34 },
    { freq: 207.65, start: 0.64, hold: 0.34 },
    { freq: 196.0, start: 0.96, hold: 0.95 },
  ]

  notes.forEach((note, index) => {
    const last = index === notes.length - 1
    let phase = 0
    let filter = 0
    addVoice(
      buffer,
      note.start,
      note.hold,
      (t) => {
        const vibrato = last
          ? 1 +
            Math.sin(2 * Math.PI * 5.2 * t) *
              0.009 *
              Math.min(1, Math.max(0, (t - 0.25) / 0.25))
          : 1
        const glide = last ? 1 - 0.06 * Math.min(1, t / note.hold) : 1
        const freq = note.freq * vibrato * glide
        phase += (2 * Math.PI * freq) / SR
        const saw =
          2 * (phase / (2 * Math.PI) - Math.floor(phase / (2 * Math.PI) + 0.5))
        const cutoff =
          920 +
          Math.sin(2 * Math.PI * 6 * t) * 260 -
          (last ? 260 * Math.min(1, t / note.hold) : 0)
        const a = 1 - Math.exp((-2 * Math.PI * Math.max(220, cutoff)) / SR)
        filter += a * (saw - filter)
        const envelope =
          smoothAttack(t, 0.035) *
          (last ? expDecay(t, 1.1) : expDecay(t, 5.5))
        return Math.tanh(1.15 * filter) * envelope
      },
      0.11,
    )

    // Низкий корпус, чтобы труба не была тонкой.
    addVoice(
      buffer,
      note.start,
      note.hold,
      (t) =>
        Math.sin(2 * Math.PI * (note.freq / 2) * t) *
        smoothAttack(t, 0.03) *
        (last ? expDecay(t, 1.2) : expDecay(t, 6)),
      0.05,
    )
  })

  echo(buffer, [
    { delay: 0.12, gain: 0.12 },
    { delay: 0.24, gain: 0.05 },
  ])

  const stats = normalize(buffer, 0.7)
  fadeEdges(buffer, 0.008)
  return { buffer, stats, duration }
}

/* ------------------------------- main ------------------------------ */

fs.mkdirSync(OUT_DIR, { recursive: true })

const outputs = [
  ['upgrade-win.wav', buildWin()],
  ['upgrade-lose.wav', buildLose()],
  ['upgrade-lose-alt.wav', buildLoseBrass()],
]

for (const [name, { buffer, stats, duration }] of outputs) {
  const wav = encodeWav(buffer)
  const file = path.join(OUT_DIR, name)
  fs.writeFileSync(file, wav)
  console.log(
    `${name} · ${duration.toFixed(2)}s · ${Math.round(wav.length / 1024)} KB · peak ${stats.peak.toFixed(2)} · rms ${stats.rms.toFixed(3)}`,
  )
}
