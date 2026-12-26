import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { apiRequest, createMatchSocketUrl } from './api.js'
import { groupCommentaryEntries } from './commentaryGroups.js'

const MATCH_ID = 'demo'
const BUCKETS = ['0-5', '6-10', '11+']

function mergeBall(current, ball) {
  const bySequence = new Map(current.map((item) => [item.sequenceNumber, item]))
  bySequence.set(ball.sequenceNumber, ball)
  return Array.from(bySequence.values()).sort((a, b) => a.sequenceNumber - b.sequenceNumber)
}

function mergeChatMessage(current, message) {
  const messagesById = new Map(current.map((item) => [item.id, item]))
  messagesById.set(message.id, message)
  return Array.from(messagesById.values()).sort((left, right) =>
    new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime()
    || left.id.localeCompare(right.id)
  )
}

function progressStage(scoreboard) {
  return (scoreboard.cycle || 1) * 2 + scoreboard.currentInnings
}

function Scoreboard({ scoreboard, simulatorRunning }) {
  const statusLabel = scoreboard.status === 'live' ? 'LIVE' : scoreboard.status.replace('_', ' ')
  const battingTeam = scoreboard.currentInnings === 1
    ? scoreboard.teams.teamA
    : scoreboard.teams.teamB

  return (
    <section className="scoreboard-card" aria-label="Live match scoreboard">
      <div className="scoreboard-topline">
        <div className="match-kicker">
          <span className={scoreboard.status === 'live' ? 'live-dot' : 'status-dot'} />
          {statusLabel}
          <span className="topline-divider">/</span>
          {scoreboard.name}
        </div>
        <span className="innings-chip">INNINGS {scoreboard.currentInnings}</span>
      </div>
      <div className="scoreboard-teams">
        <div className="team-block">
          <span className="team-code">{scoreboard.teams.teamA.slice(0, 3).toUpperCase()}</span>
          <span className="team-name">{scoreboard.teams.teamA}</span>
        </div>
        <div className="versus" aria-hidden="true">V</div>
        <div className="team-block team-away">
          <span className="team-code">{scoreboard.teams.teamB.slice(0, 3).toUpperCase()}</span>
          <span className="team-name">{scoreboard.teams.teamB}</span>
        </div>
      </div>
      <div className="scoreboard-main">
        <div className="score-primary">
          <span className="score-value">{scoreboard.currentScore}<span className="score-slash">/</span>{scoreboard.wickets}</span>
          <span className="score-caption">{battingTeam} batting</span>
        </div>
        <div className="score-stat">
          <span className="stat-value">{scoreboard.oversDisplay}</span>
          <span className="stat-label">OVERS</span>
        </div>
        <div className="score-stat">
          <span className="stat-value">{Number(scoreboard.runRate || 0).toFixed(2)}</span>
          <span className="stat-label">RUN RATE</span>
        </div>
      </div>
      <div className="scoreboard-bottom">
        <span>Cycle {scoreboard.cycle} <span className="bottom-separator">·</span> {scoreboard.status === 'live' ? 'Match in progress' : statusLabel}</span>
        <span>{simulatorRunning ? 'DEMO SIMULATOR ACTIVE' : 'KRIKBUZZ LIVE CENTRE'}</span>
      </div>
    </section>
  )
}

function BallFeed({ balls, error }) {
  return (
    <section className="panel feed-panel" aria-labelledby="feed-heading">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">THE ACTION</p>
          <h2 id="feed-heading">Ball-by-ball</h2>
        </div>
        <span className="panel-count">{balls.length} DELIVERIES</span>
      </div>
      {error && <p className="inline-error" role="status">{error}</p>}
      {balls.length === 0 ? (
        <div className="empty-state">
          <span className="empty-icon" aria-hidden="true">◎</span>
          <strong>Waiting for the first ball</strong>
          <span>Every delivery will appear here as it happens.</span>
        </div>
      ) : (
        <ol className="ball-list" aria-live="polite">
          {balls.map((ball) => {
            const total = ball.runs + ball.extras
            const overLabel = ball.ballNumber
              ? `${ball.overNumber}.${ball.ballNumber}`
              : `${ball.overNumber}.extra`
            const eventLabel = ball.wickets
              ? 'WICKET'
              : total === 0
                ? 'DOT'
                : total === 4 && ball.extras === 0
                  ? 'FOUR'
                  : total === 6 && ball.extras === 0
                    ? 'SIX'
                    : `+${total}`

            return (
              <li className="ball-row" key={ball.sequenceNumber}>
                <span className="ball-over">{overLabel}</span>
                <span className={ball.wickets ? 'ball-result wicket-result' : 'ball-result'}>
                  {eventLabel}
                </span>
                <span className="ball-description">
                  {ball.wickets
                    ? `${ball.wicketType.replace('_', ' ')} · ${ball.batter}`
                    : `${ball.batter} · ${ball.bowler}`}
                  {ball.extras > 0 && (
                    <small>{ball.extraType} {ball.extras} {ball.extras === 1 ? 'extra' : 'extras'}</small>
                  )}
                  {!ball.isLegalDelivery && ball.extras === 0 && <small>illegal delivery</small>}
                </span>
                <span className="ball-total">{total}</span>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}

function PredictionPanel({ scoreboard, token, predictions, onPredictionsChange, loadError }) {
  const legalBalls = scoreboard.totalLegalBalls
  const currentOver = Math.floor(legalBalls / 6)
  const targetOver = currentOver + (legalBalls % 6 > 0 ? 1 : 0)
  const submitted = predictions.find((prediction) =>
    prediction.cycle === scoreboard.cycle
    && prediction.innings === scoreboard.currentInnings
    && prediction.over === targetOver
  )
  const [selectedBucket, setSelectedBucket] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState('')

  async function submitPrediction(event) {
    event.preventDefault()
    if (!selectedBucket || submitted || isSubmitting) return
    setError('')
    setIsSubmitting(true)
    try {
      const { prediction } = await apiRequest(`/api/matches/${MATCH_ID}/predictions`, {
        method: 'POST',
        token,
        body: {
          innings: scoreboard.currentInnings,
          over: targetOver,
          bucket: selectedBucket,
        },
      })
      onPredictionsChange((current) => [prediction, ...current])
      setSelectedBucket('')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <section className="panel prediction-panel" aria-labelledby="prediction-heading">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">YOUR CALL</p>
          <h2 id="prediction-heading">Predict the over</h2>
        </div>
        <span className="prediction-badge">+10 PTS</span>
      </div>
      <p className="panel-subtitle">How many runs will come in the next over?</p>
      <div className="target-over">
        <span>INNINGS {scoreboard.currentInnings}</span>
        <strong>Over {targetOver + 1}</strong>
        <span>Cycle {scoreboard.cycle}</span>
      </div>
      {submitted ? (
        <div className="prediction-submitted" role="status">
          <span className="submitted-check" aria-hidden="true">✓</span>
          <div>
            <strong>Call locked in: {submitted.bucket}</strong>
            <span>
              {submitted.scored
                ? `${submitted.points} points · ${submitted.actualRuns} runs in the over`
                : 'Your prediction is in. Good luck!'}
            </span>
          </div>
        </div>
      ) : (
        <form onSubmit={submitPrediction}>
          {loadError && <p className="inline-error" role="status">{loadError}</p>}
          <div className="bucket-options" role="group" aria-label="Choose expected over runs">
            {BUCKETS.map((bucket, index) => (
              <button
                aria-pressed={selectedBucket === bucket}
                className={selectedBucket === bucket ? 'bucket-option selected' : 'bucket-option'}
                key={bucket}
                onClick={() => setSelectedBucket(bucket)}
                type="button"
              >
                <span>{index === 0 ? 'LOW' : index === 1 ? 'MID' : 'HIGH'}</span>
                <strong>{bucket}</strong>
              </button>
            ))}
          </div>
          {error && <p className="inline-error" role="alert">{error}</p>}
          <button className="button button-primary full-button" disabled={!selectedBucket || isSubmitting} type="submit">
            {isSubmitting ? 'Submitting…' : 'Lock in prediction'}
            {!isSubmitting && <span aria-hidden="true">→</span>}
          </button>
        </form>
      )}
      <div className="points-note">Exact call earns 10 points. One bucket away earns 3.</div>
      {predictions.some((prediction) => prediction.scored && prediction.cycle === scoreboard.cycle) && (
        <div className="recent-points">
          <span className="recent-points-label">RECENT POINTS</span>
          {predictions
            .filter((prediction) => prediction.scored && prediction.cycle === scoreboard.cycle)
            .slice(0, 3)
            .map((prediction) => (
              <span className="recent-points-row" key={prediction.id}>
                Inn. {prediction.innings} · Over {prediction.over + 1}
                <strong>{prediction.points} pts</strong>
              </span>
            ))}
        </div>
      )}
    </section>
  )
}

function Leaderboard({ leaderboard, onRefresh, loading, error }) {
  return (
    <section className="panel leaderboard-panel" aria-labelledby="leaderboard-heading">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">FAN STANDINGS</p>
          <h2 id="leaderboard-heading">Leaderboard</h2>
        </div>
        <button className="text-button" disabled={loading} onClick={onRefresh} type="button">
          {loading ? 'Updating…' : 'Refresh'}
        </button>
      </div>
      {error && <p className="inline-error" role="status">{error}</p>}
      {leaderboard.length === 0 ? (
        <div className="empty-state compact-empty">
          <strong>No rankings yet</strong>
          <span>Make a prediction to get on the board.</span>
        </div>
      ) : (
        <ol className="leaderboard-list">
          {leaderboard.map((row, index) => (
            <li className="leaderboard-row" key={row.userId}>
              <span className={index === 0 ? 'rank-number top-rank' : 'rank-number'}>
                {String(index + 1).padStart(2, '0')}
              </span>
              <span className="leaderboard-name">
                <strong>{row.name}</strong>
                <small>{row.predictionsCount} {row.predictionsCount === 1 ? 'prediction' : 'predictions'}</small>
              </span>
              <strong className="leaderboard-points">{row.totalPoints}<small>PTS</small></strong>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

function FanChat({ token, messages, setMessages, connection }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [isSending, setIsSending] = useState(false)
  const [failedSubmission, setFailedSubmission] = useState(null)
  const sendingRef = useRef(false)
  const messagesRef = useRef(null)

  useEffect(() => {
    if (messagesRef.current) {
      messagesRef.current.scrollTop = messagesRef.current.scrollHeight
    }
  }, [messages])

  async function sendMessage(event, retrySubmission = null) {
    event?.preventDefault()
    const cleanText = retrySubmission?.text || text.trim()
    if (!cleanText || sendingRef.current) return
    sendingRef.current = true
    setError('')
    setIsSending(true)
    const submission = retrySubmission
      || (failedSubmission?.text === cleanText ? failedSubmission : null)
      || {
        text: cleanText,
        clientMessageId: window.crypto?.randomUUID?.()
          || `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      }
    try {
      const { message } = await apiRequest(`/api/matches/${MATCH_ID}/chat`, {
        method: 'POST',
        token,
        body: {
          text: cleanText,
          clientMessageId: submission.clientMessageId,
        },
      })
      setMessages((current) => mergeChatMessage(current, message))
      setText((current) => current.trim() === cleanText ? '' : current)
      setFailedSubmission(null)
    } catch (requestError) {
      setError(requestError.message)
      setFailedSubmission(submission)
    } finally {
      sendingRef.current = false
      setIsSending(false)
    }
  }

  function handleComposerKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      sendMessage(event)
    }
  }

  const chatConnectionText = connection === 'connected'
    ? 'Connected'
    : connection === 'disconnected'
      ? 'Disconnected'
      : connection === 'connecting'
        ? 'Connecting'
        : 'Reconnecting'

  return (
    <section className="panel chat-panel" aria-labelledby="chat-heading">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">FROM THE FANS</p>
          <h2 id="chat-heading">Fan chat</h2>
        </div>
        <span className={`chat-live-label chat-${connection}`}>
          <span className={connection === 'connected' ? 'live-dot' : 'status-dot'} />
          {chatConnectionText}
        </span>
      </div>
      <div
        className="chat-messages"
        ref={messagesRef}
        aria-live="polite"
        aria-relevant="additions"
      >
        {messages.length === 0 ? (
          <div className="empty-state compact-empty">
            <strong>The stands are warming up</strong>
            <span>Say hello to fellow fans.</span>
          </div>
        ) : messages.map((message) => (
          <article className="chat-message" key={message.id}>
            <span className="chat-avatar" aria-hidden="true">{message.userName.slice(0, 1).toUpperCase()}</span>
            <div className="chat-message-content">
              <div className="chat-message-meta">
                <strong>{message.userName}</strong>
                <time dateTime={message.createdAt}>
                  {new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </time>
              </div>
              <p>{message.text}</p>
            </div>
          </article>
        ))}
      </div>
      {error && (
        <div className="chat-error" role="alert">
          <p className="inline-error">{error}</p>
          {failedSubmission && (
            <button
              className="chat-retry-button"
              disabled={isSending}
              onClick={(event) => sendMessage(event, failedSubmission)}
              type="button"
            >
              Retry sending
            </button>
          )}
        </div>
      )}
      <form className="chat-form" onSubmit={sendMessage}>
        <label className="visually-hidden" htmlFor="chat-message">Write a fan chat message</label>
        <textarea
          id="chat-message"
          disabled={isSending}
          maxLength={500}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={handleComposerKeyDown}
          placeholder="Share your match-day take…"
          rows={2}
          value={text}
        />
        <button className="send-button" disabled={!text.trim() || isSending} type="submit">
          <span aria-live="polite">{isSending ? 'Sending…' : 'Send'}</span>
        </button>
      </form>
      <p className="chat-footnote">Messages appear after they are saved.</p>
    </section>
  )
}

function Commentary({ entries }) {
  const groupedEntries = groupCommentaryEntries(entries)

  return (
    <section className="panel commentary-panel" aria-labelledby="commentary-heading">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">THE MOMENT</p>
          <h2 id="commentary-heading">AI commentary</h2>
        </div>
        <span className="ai-mark">AI</span>
      </div>
      {entries.length === 0 ? (
        <div className="commentary-empty">Commentary will appear as the match unfolds.</div>
      ) : (
        <ol className="commentary-list" aria-live="polite">
          {groupedEntries.map((item) => {
            if (item.kind === 'unavailable') {
              const label = item.startSequence === item.endSequence
                ? `BALL ${item.startSequence}`
                : `BALLS ${item.startSequence}–${item.endSequence}`
              return (
                <li
                  className="commentary-entry unavailable"
                  key={`unavailable-${item.startSequence}-${item.endSequence}`}
                >
                  <span className="commentary-sequence">{label}</span>
                  <p>{item.reason || 'Commentary is temporarily unavailable.'}</p>
                </li>
              )
            }

            const { entry } = item
            return (
              <li className="commentary-entry" key={`commentary-${entry.sequenceNumber}`}>
                <span className="commentary-sequence">BALL {entry.sequenceNumber}</span>
                <p>{entry.text}</p>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}

function AskMatch({ token }) {
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [error, setError] = useState('')
  const [isAsking, setIsAsking] = useState(false)

  async function askQuestion(event) {
    event.preventDefault()
    const cleanQuestion = question.trim()
    if (!cleanQuestion || isAsking) return
    setError('')
    setAnswer('')
    setIsAsking(true)
    try {
      const result = await apiRequest(`/api/matches/${MATCH_ID}/ask`, {
        method: 'POST',
        token,
        body: { question: cleanQuestion },
      })
      setAnswer(result.answer)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setIsAsking(false)
    }
  }

  return (
    <section className="panel ask-panel" aria-labelledby="ask-heading">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">MATCH FACTS</p>
          <h2 id="ask-heading">Ask the match</h2>
        </div>
        <span className="ask-icon" aria-hidden="true">?</span>
      </div>
      <p className="panel-subtitle">Ask about what’s happened on the field. Answers use match data.</p>
      <form className="ask-form" onSubmit={askQuestion}>
        <label className="visually-hidden" htmlFor="match-question">Ask a question about the match</label>
        <input
          id="match-question"
          maxLength={1000}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="Who is the top scorer?"
          value={question}
        />
        <button className="button button-secondary" disabled={!question.trim() || isAsking} type="submit">
          {isAsking ? 'Asking…' : 'Ask'}
        </button>
      </form>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {answer && <div className="ask-answer" role="status"><span>ANSWER</span><p>{answer}</p></div>}
    </section>
  )
}

function AdminControls({ token, scoreboard, onScoreboard, onSimulatorRunning }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function runAction(action) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await apiRequest(`/api/matches/${MATCH_ID}/${action}`, {
        method: 'POST',
        token,
        body: action === 'start' ? { startSimulator: true, intervalMs: 1500 } : undefined,
      })
      if (result.scoreboard) onScoreboard(result.scoreboard)
      if (typeof result.simulatorRunning === 'boolean') onSimulatorRunning(result.simulatorRunning)
      setNotice(result.message || 'Admin action completed.')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel admin-panel" aria-labelledby="admin-heading">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">RESTRICTED AREA</p>
          <h2 id="admin-heading">Match controls</h2>
        </div>
        <span className="admin-badge">ADMIN</span>
      </div>
      <p className="panel-subtitle">These controls are authorized by the server for admins only.</p>
      <div className="admin-actions">
        <button className="button button-secondary" disabled={busy || scoreboard.status === 'live'} onClick={() => runAction('start')} type="button">
          Start simulator
        </button>
        <button className="button button-quiet" disabled={busy || scoreboard.status !== 'live'} onClick={() => runAction('pause')} type="button">
          Pause match
        </button>
        <button className="button button-quiet" disabled={busy || scoreboard.status !== 'live'} onClick={() => runAction('simulate')} type="button">
          Simulate one ball
        </button>
      </div>
      {notice && <p className="success-message" role="status">{notice}</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
    </section>
  )
}

function MatchDashboard({ session, onSignOut }) {
  const { token, user } = session
  const [scoreboard, setScoreboard] = useState(null)
  const [simulatorRunning, setSimulatorRunning] = useState(false)
  const [loadingMatch, setLoadingMatch] = useState(true)
  const [matchError, setMatchError] = useState('')
  const [balls, setBalls] = useState([])
  const [ballsError, setBallsError] = useState('')
  const [leaderboard, setLeaderboard] = useState([])
  const [leaderboardError, setLeaderboardError] = useState('')
  const [leaderboardLoading, setLeaderboardLoading] = useState(false)
  const [predictions, setPredictions] = useState([])
  const [predictionsError, setPredictionsError] = useState('')
  const [chatMessages, setChatMessages] = useState([])
  const chatCursorRef = useRef({ id: null, createdAt: null })
  const [commentary, setCommentary] = useState([])
  const [connection, setConnection] = useState('connecting')
  const [lastSequence, setLastSequence] = useState(0)
  const lastSequenceRef = useRef(0)
  const hasScoreboard = Boolean(scoreboard)
  const currentCycle = scoreboard?.cycle
  const currentInnings = scoreboard?.currentInnings
  const isFan = user.role === 'fan'
  const isAdmin = user.role === 'admin'

  const updateScoreboard = useCallback((incoming) => {
    if (!incoming) return
    setScoreboard((current) => {
      if (!current) return incoming
      const incomingStage = progressStage(incoming)
      const currentStage = progressStage(current)
      if (incomingStage > currentStage
        || (incomingStage === currentStage && incoming.lastSequenceNumber >= current.lastSequenceNumber)) {
        return incoming
      }
      return current
    })
  }, [])

  const refreshLeaderboard = useCallback(async () => {
    setLeaderboardLoading(true)
    setLeaderboardError('')
    try {
      const result = await apiRequest(`/api/matches/${MATCH_ID}/leaderboard`)
      setLeaderboard(result.leaderboard)
      setLeaderboardError('')
    } catch (error) {
      setLeaderboardError(error.message)
    } finally {
      setLeaderboardLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    async function loadMatch() {
      setLoadingMatch(true)
      setMatchError('')
      try {
        const result = await apiRequest(`/api/matches/${MATCH_ID}`)
        if (active) {
          updateScoreboard(result.scoreboard)
          setSimulatorRunning(result.simulatorRunning)
          setLastSequence(result.scoreboard.lastSequenceNumber)
          lastSequenceRef.current = result.scoreboard.lastSequenceNumber
        }
      } catch (error) {
        if (active) setMatchError(error.message)
      } finally {
        if (active) setLoadingMatch(false)
      }
    }
    loadMatch()
    return () => {
      active = false
    }
  }, [updateScoreboard])

  useEffect(() => {
    if (!hasScoreboard) return undefined
    let active = true
    const poll = async () => {
      try {
        const result = await apiRequest(`/api/matches/${MATCH_ID}`)
        if (active) {
          updateScoreboard(result.scoreboard)
          setSimulatorRunning(result.simulatorRunning)
          setMatchError('')
        }
      } catch {
        if (active) setMatchError('Live score refresh failed. Retrying shortly.')
      }
    }
    const timer = window.setInterval(poll, 12000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [hasScoreboard, updateScoreboard])

  useEffect(() => {
    if (currentCycle == null || currentInnings == null) return undefined
    let active = true
    apiRequest(`/api/matches/${MATCH_ID}/balls?innings=${currentInnings}&since=0`)
      .then(({ balls: history }) => {
        if (!active) return
        const currentCycleBalls = history.filter((ball) =>
          (ball.cycle || 1) === currentCycle
          && ball.innings === currentInnings
        )
        setBalls((current) => currentCycleBalls.reduce(mergeBall, current.filter((ball) =>
          (ball.cycle || 1) === currentCycle && ball.innings === currentInnings
        )))
        setBallsError('')
      })
      .catch((error) => {
        if (active) setBallsError(error.message)
      })
    return () => {
      active = false
    }
  }, [currentCycle, currentInnings])

  useEffect(() => {
    if (currentCycle == null || currentInnings == null) return undefined
    let active = true
    apiRequest(`/api/matches/${MATCH_ID}/leaderboard`)
      .then((result) => {
        if (active) {
          setLeaderboard(result.leaderboard)
          setLeaderboardError('')
        }
      })
      .catch((error) => {
        if (active) setLeaderboardError(error.message)
      })
    return () => {
      active = false
    }
  }, [currentCycle, currentInnings])

  useEffect(() => {
    if (currentCycle == null || currentInnings == null || !isFan) return undefined
    let active = true
    apiRequest(`/api/matches/${MATCH_ID}/predictions/me`, { token })
      .then(({ predictions: result }) => {
        if (active) {
          setPredictions(result)
          setPredictionsError('')
        }
      })
      .catch((error) => {
        if (active) setPredictionsError(error.message)
      })
    return () => {
      active = false
    }
  }, [currentCycle, currentInnings, token, isFan])

  useEffect(() => {
    if (currentCycle == null || currentInnings == null) return undefined
    let active = true
    let reconnectTimer
    let retryCount = 0
    let socket
    let authenticationRejected = false

    function connect() {
      if (!active) return
      authenticationRejected = false
      socket = new WebSocket(createMatchSocketUrl({
        token,
        matchId: MATCH_ID,
        innings: currentInnings,
        since: lastSequenceRef.current,
        chatSinceId: chatCursorRef.current.id,
        chatSinceAt: chatCursorRef.current.createdAt,
      }))

      socket.onopen = () => {
        setConnection('connecting')
      }

      socket.onmessage = (event) => {
        let message
        try {
          message = JSON.parse(event.data)
        } catch {
          setConnection('issue')
          return
        }

        if (message.type === 'ball') {
          const sequence = Number(message.sequenceNumber ?? message.seq)
          if (!Number.isInteger(sequence) || sequence <= lastSequenceRef.current) return
          lastSequenceRef.current = sequence
          setLastSequence(sequence)
          updateScoreboard(message.scoreboard)
          const ball = message.ball
          if (ball && (ball.cycle || 1) === currentCycle && ball.innings === currentInnings) {
            setBalls((current) => mergeBall(current, ball))
          }
          return
        }

        if (message.type === 'connected') {
          retryCount = 0
          setConnection('connected')
          return
        }

        if (message.type === 'replay_complete') {
          updateScoreboard(message.scoreboard)
          const replaySequence = Number(message.lastSeq)
          if (Number.isInteger(replaySequence) && replaySequence > lastSequenceRef.current) {
            lastSequenceRef.current = replaySequence
            setLastSequence(replaySequence)
          }
          setConnection('connected')
          return
        }

        if (message.type === 'leaderboard_update' && message.matchId === MATCH_ID) {
          setLeaderboard(message.leaderboard || [])
          if (isFan) {
            apiRequest(`/api/matches/${MATCH_ID}/predictions/me`, { token })
              .then(({ predictions: result }) => {
                if (active) {
                  setPredictions(result)
                  setPredictionsError('')
                }
              })
              .catch((error) => {
                if (active) setPredictionsError(error.message)
              })
          }
          return
        }

        if (message.type === 'chat_message' && message.matchId === MATCH_ID) {
          chatCursorRef.current = {
            id: message.id,
            createdAt: message.createdAt,
          }
          setChatMessages((current) => mergeChatMessage(current, message))
          return
        }

        if ((message.type === 'commentary' || message.type === 'commentary_unavailable')
          && message.matchId === MATCH_ID) {
          const entry = message.type === 'commentary_unavailable'
            ? {
                sequenceNumber: message.sequenceNumber,
                unavailable: true,
                reason: message.reason || 'Commentary is temporarily unavailable.',
              }
            : { sequenceNumber: message.sequenceNumber, text: message.text, unavailable: false }
          setCommentary((current) => [
            ...current.filter((item) => item.sequenceNumber !== entry.sequenceNumber),
            entry,
          ].sort((a, b) => a.sequenceNumber - b.sequenceNumber).slice(-6))
          return
        }

        if (message.type === 'error') {
          const isAuthenticationError =
            /token has expired|invalid authentication token|account no longer exists|authentication required/i
              .test(message.message || '')
          authenticationRejected = isAuthenticationError
          setConnection(isAuthenticationError ? 'disconnected' : 'reconnecting')
          if (isAuthenticationError) {
            window.dispatchEvent(new CustomEvent('auth:expired', {
              detail: { message: message.message },
            }))
          }
        }
      }

      socket.onerror = () => {
        setConnection('reconnecting')
      }

      socket.onclose = (event) => {
        if (!active) return
        if (authenticationRejected || event.code === 4001) {
          setConnection('disconnected')
          return
        }
        setConnection('reconnecting')
        retryCount += 1
        const delay = Math.min(1000 * (2 ** Math.min(retryCount - 1, 4)), 15000)
        reconnectTimer = window.setTimeout(connect, delay)
      }
    }

    connect()
    return () => {
      active = false
      window.clearTimeout(reconnectTimer)
      if (socket) {
        socket.onclose = null
        socket.close()
      }
    }
  }, [token, currentCycle, currentInnings, updateScoreboard, isFan])

  const connectionText = useMemo(() => ({
    connected: 'LIVE CONNECTION',
    connecting: 'CONNECTING',
    reconnecting: 'RECONNECTING',
    issue: 'CONNECTION ISSUE',
  })[connection] || 'CONNECTING', [connection])

  if (loadingMatch && !scoreboard) {
    return (
      <main className="boot-screen" aria-live="polite">
        <span className="brand-mark" aria-hidden="true">K</span>
        <p>Loading the demo match…</p>
      </main>
    )
  }

  if (!scoreboard) {
    return (
      <main className="dashboard-page">
        <header className="site-header dashboard-header">
          <a className="brand" href="/" aria-label="Krikbuzz Live home">
            <span className="brand-mark" aria-hidden="true">K</span>
            <span>KRIKBUZZ <b>LIVE</b></span>
          </a>
          <button className="button button-quiet" onClick={onSignOut} type="button">Sign out</button>
        </header>
        <p className="page-error" role="alert">{matchError || 'The demo match is unavailable.'}</p>
      </main>
    )
  }

  return (
    <main className="dashboard-page">
      <header className="site-header dashboard-header">
        <a className="brand" href="/" aria-label="Krikbuzz Live home">
          <span className="brand-mark" aria-hidden="true">K</span>
          <span>KRIKBUZZ <b>LIVE</b></span>
        </a>
        <div className="header-account">
          <div className="account-identity">
            <span className="account-avatar" aria-hidden="true">{user.name.slice(0, 1).toUpperCase()}</span>
            <span><strong>{user.name}</strong><small>{user.role}</small></span>
          </div>
          <button className="signout-button" onClick={onSignOut} type="button">Sign out</button>
        </div>
      </header>

      <div className="dashboard-shell">
        <div className="page-intro">
          <div>
            <p className="eyebrow"><span className="eyebrow-dot" /> MATCH CENTRE</p>
            <h1>Stay in the game.</h1>
          </div>
          <div className={`connection-pill connection-${connection}`} role="status" aria-live="polite">
            <span className={connection === 'connected' ? 'live-dot' : 'status-dot'} />
            {connectionText}
            <span className="sequence-label">SEQ {lastSequence}</span>
          </div>
        </div>

        {matchError && <p className="inline-error page-inline-error" role="status">{matchError}</p>}
        <Scoreboard scoreboard={scoreboard} simulatorRunning={simulatorRunning} />

        <div className="dashboard-grid">
          <div className="dashboard-column main-column">
            <BallFeed
              balls={balls.filter((ball) =>
                (ball.cycle || 1) === scoreboard.cycle && ball.innings === scoreboard.currentInnings
              )}
              error={ballsError}
            />
            {isFan && (
              <FanChat
                token={token}
                messages={chatMessages}
                setMessages={setChatMessages}
                connection={connection}
              />
            )}
            {isAdmin && (
              <AdminControls
                token={token}
                scoreboard={scoreboard}
                onScoreboard={updateScoreboard}
                onSimulatorRunning={setSimulatorRunning}
              />
            )}
          </div>
          <aside className="dashboard-column side-column" aria-label="Match extras">
            {isFan && (
              <PredictionPanel
                key={`${scoreboard.cycle}-${scoreboard.currentInnings}-${Math.floor(scoreboard.totalLegalBalls / 6) + (scoreboard.totalLegalBalls % 6 > 0 ? 1 : 0)}`}
                scoreboard={scoreboard}
                token={token}
                predictions={predictions}
                onPredictionsChange={setPredictions}
                loadError={predictionsError}
              />
            )}
            <Leaderboard
              leaderboard={leaderboard}
              onRefresh={refreshLeaderboard}
              loading={leaderboardLoading}
              error={leaderboardError}
            />
            <Commentary entries={commentary} />
            <AskMatch token={token} />
          </aside>
        </div>
      </div>
      <footer className="page-footer dashboard-footer">
        <span>© KRIKBUZZ LIVE</span>
        <span>LIVE CRICKET, BUILT AROUND THE FANS</span>
      </footer>
    </main>
  )
}

export default MatchDashboard
