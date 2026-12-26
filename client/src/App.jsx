import { useEffect, useState } from 'react'
import AuthScreen from './AuthScreen.jsx'
import MatchDashboard from './MatchDashboard.jsx'
import { apiRequest, AUTH_STORAGE_KEY } from './api.js'
import './App.css'

function App() {
  const [session, setSession] = useState(null)
  const [isRestoring, setIsRestoring] = useState(() => Boolean(localStorage.getItem(AUTH_STORAGE_KEY)))
  const [sessionMessage, setSessionMessage] = useState('')

  useEffect(() => {
    const handleExpiredSession = (event) => {
      localStorage.removeItem(AUTH_STORAGE_KEY)
      setSession(null)
      setSessionMessage(event.detail?.message || 'Your session expired. Please sign in again.')
    }

    window.addEventListener('auth:expired', handleExpiredSession)
    return () => window.removeEventListener('auth:expired', handleExpiredSession)
  }, [])

  useEffect(() => {
    let active = true
    const savedToken = localStorage.getItem(AUTH_STORAGE_KEY)

    if (!savedToken) return undefined

    apiRequest('/api/auth/me', { token: savedToken })
      .then(({ user }) => {
        if (active) setSession({ token: savedToken, user })
      })
      .catch((error) => {
        if (active && error.status !== 401) {
          setSessionMessage(`Could not restore your session: ${error.message}`)
        }
      })
      .finally(() => {
        if (active) setIsRestoring(false)
      })

    return () => {
      active = false
    }
  }, [])

  function handleAuthenticated(result) {
    localStorage.setItem(AUTH_STORAGE_KEY, result.token)
    setSession({ token: result.token, user: result.user })
    setSessionMessage('')
  }

  function handleSignOut() {
    localStorage.removeItem(AUTH_STORAGE_KEY)
    setSession(null)
    setSessionMessage('You have been signed out.')
  }

  if (isRestoring) {
    return (
      <main className="boot-screen" aria-live="polite">
        <span className="brand-mark" aria-hidden="true">K</span>
        <p>Loading Krikbuzz Live…</p>
      </main>
    )
  }

  if (!session) {
    return (
      <AuthScreen
        onAuthenticated={handleAuthenticated}
        notice={sessionMessage}
      />
    )
  }

  return (
    <MatchDashboard
      session={session}
      onSignOut={handleSignOut}
    />
  )
}

export default App
