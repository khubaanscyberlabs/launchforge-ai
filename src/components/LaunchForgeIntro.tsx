import { useCallback, useEffect, useState } from 'react'

function LaunchForgeIntro() {
  const [showIntro, setShowIntro] = useState(() => {
    if (typeof window === 'undefined') return false
    if (window.location.hash.startsWith('#launchforge-nav-')) return false
    try {
      return window.sessionStorage.getItem('launchforge-intro-seen-v1') !== '1'
    } catch {
      return false
    }
  })

  const dismissIntro = useCallback(() => {
    setShowIntro(false)
    try {
      window.sessionStorage.setItem('launchforge-intro-seen-v1', '1')
    } catch {
      // Browsers may restrict optional session storage.
    }
  }, [])

  useEffect(() => {
    if (!showIntro) return
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false
    const timer = window.setTimeout(dismissIntro, reduced ? 100 : 3400)
    return () => window.clearTimeout(timer)
  }, [showIntro, dismissIntro])

  return (
    <>
      {showIntro && (
        <div className="launchforge-intro-screen">
          <button type="button" className="launchforge-intro-skip" onClick={dismissIntro}>
            Skip intro
          </button>
          <div className="launchforge-intro-content">
            <span className="launchforge-intro-mark" aria-hidden="true">
              <svg viewBox="0 0 64 64" fill="none">
                <path d="M37 5 12 36h19l-5 23 30-38H37l8-16h-8Z" fill="currentColor" />
              </svg>
            </span>
            <p className="launchforge-intro-title">LAUNCHFORGE AI</p>
            <p className="launchforge-intro-kicker">IGNITING THE RESURRECTION</p>
            <div className="launchforge-intro-traces" aria-hidden="true">
              {Array.from({ length: 7 }, (_, index) => (
                <span key={index} />
              ))}
            </div>
            <p className="launchforge-intro-subtitle">
              Resurrect legacy data. Preserve every record.
            </p>
          </div>
        </div>
      )}
    </>
  )
}

export default LaunchForgeIntro
