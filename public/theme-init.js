(() => {
  try {
    const override = localStorage.getItem('stand_grade_theme')
    const now = new Date()
    const month = now.getMonth()
    const day = now.getDate()
    const winter =
      override === 'winter' ||
      (override !== 'classic' && (month === 10 || month === 11 || (month === 0 && day <= 15)))
    if (winter) document.body.classList.add('winter-theme')
  } catch {
    /* ignore */
  }
})()
