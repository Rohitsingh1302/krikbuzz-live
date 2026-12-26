import { useState } from 'react'
import { apiRequest } from './api.js'

function AuthScreen({ onAuthenticated, notice }) {
  const [mode, setMode] = useState('login')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setIsSubmitting(true)

    try {
      const result = await apiRequest(`/api/auth/${mode}`, {
        method: 'POST',
        body: {
          ...(mode === 'signup' ? { name } : {}),
          email,
          password,
        },
      })
      onAuthenticated(result)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsSubmitting(false)
    }
  }

  function switchMode(nextMode) {
    setMode(nextMode)
    setError('')
  }

  return (
    <main className="auth-page">
      <header className="site-header auth-header">
        <a className="brand" href="/" aria-label="Krikbuzz Live home">
          <span className="brand-mark" aria-hidden="true">K</span>
          <span>KRIKBUZZ <b>LIVE</b></span>
        </a>
        <span className="header-caption">THE GAME, AS IT HAPPENS</span>
      </header>

      <section className="auth-layout">
        <div className="auth-intro">
          <p className="eyebrow"><span className="eyebrow-dot" /> LIVE CRICKET. CLOSER.</p>
          <h1>Every ball<br />has a story.</h1>
          <p className="auth-description">
            Follow the match, make your call on the next over, and join the conversation.
          </p>
          <div className="auth-match-teaser">
            <span className="teaser-label">ON THE CENTRE</span>
            <div className="teaser-teams"><strong>MUM</strong><span>vs</span><strong>BLR</strong></div>
            <span className="teaser-caption">Mumbai Strikers · Bangalore Challengers</span>
          </div>
        </div>

        <div className="auth-card">
          <div className="auth-tabs" role="tablist" aria-label="Account access">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              className={mode === 'login' ? 'auth-tab active' : 'auth-tab'}
              onClick={() => switchMode('login')}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signup'}
              className={mode === 'signup' ? 'auth-tab active' : 'auth-tab'}
              onClick={() => switchMode('signup')}
            >
              Create account
            </button>
          </div>
          <div className="auth-form-heading">
            <h2>{mode === 'login' ? 'Welcome back' : 'Join the crowd'}</h2>
            <p>{mode === 'login' ? 'Sign in to get back in the game.' : 'Create your free fan account.'}</p>
          </div>
          {notice && <p className="form-notice" role="status">{notice}</p>}
          {error && <p className="form-error" role="alert">{error}</p>}
          <form onSubmit={handleSubmit}>
            {mode === 'signup' && (
              <label className="field-label">
                Your name
                <input
                  autoComplete="name"
                  name="name"
                  onChange={(event) => setName(event.target.value)}
                  placeholder="e.g. Alex Sharma"
                  required
                  value={name}
                />
              </label>
            )}
            <label className="field-label">
              Email address
              <input
                autoComplete="email"
                name="email"
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                required
                type="email"
                value={email}
              />
            </label>
            <label className="field-label">
              Password
              <input
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                name="password"
                onChange={(event) => setPassword(event.target.value)}
                placeholder={mode === 'signup' ? 'At least 8 characters' : 'Your password'}
                required
                type="password"
                value={password}
              />
            </label>
            <button className="button button-primary auth-submit" disabled={isSubmitting} type="submit">
              {isSubmitting ? 'One moment…' : mode === 'login' ? 'Sign in' : 'Create fan account'}
              {!isSubmitting && <span aria-hidden="true">→</span>}
            </button>
          </form>
          <p className="auth-footnote">Your account is protected with secure sign-in.</p>
        </div>
      </section>
      <footer className="page-footer auth-footer">
        <span>© KRIKBUZZ LIVE</span><span>MADE FOR THE LOVE OF CRICKET</span>
      </footer>
    </main>
  )
}

export default AuthScreen
