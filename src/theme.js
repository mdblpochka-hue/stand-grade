const THEME_KEY = 'stand_grade_theme'

/**
 * Новогодний сезон: ноябрь, декабрь и первая половина января.
 * После этого срока сайт автоматически возвращается к обычному виду.
 */
export function isWinterSeason(date = new Date()) {
  const month = date.getMonth()
  const day = date.getDate()
  return month === 10 || month === 11 || (month === 0 && day <= 15)
}

/**
 * Тему можно принудительно переключить через localStorage:
 * stand_grade_theme = 'winter' | 'classic'.
 * Без override работает автоматический сезонный режим.
 */
export function isWinterTheme() {
  try {
    const override = localStorage.getItem(THEME_KEY)
    if (override === 'winter') return true
    if (override === 'classic') return false
  } catch {
    /* localStorage may be unavailable */
  }
  return isWinterSeason()
}

export const WINTER_THEME = isWinterTheme()

export const THEME = WINTER_THEME
  ? {
      accent: '#ffc83d',
      accentSoft: '#ffe29a',
      accentHover: '#ffd76a',
      ink: '#060b18',
      panel: '#0d162a',
      snow: '#f4f9ff',
    }
  : {
      accent: '#35ff87',
      accentSoft: '#ccff33',
      accentHover: '#67ffa7',
      ink: '#070b08',
      panel: '#101611',
      snow: '#eaf9ff',
    }

export function setThemeOverride(value) {
  try {
    if (value === 'winter' || value === 'classic') {
      localStorage.setItem(THEME_KEY, value)
    } else {
      localStorage.removeItem(THEME_KEY)
    }
  } catch {
    /* ignore */
  }
}
