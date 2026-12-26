const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000')
  .replace(/\/+$/, '')

export const AUTH_STORAGE_KEY = 'krikbuzz-live-token'

export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

export async function apiRequest(path, { method = 'GET', body, token, signal } = {}) {
  let response
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    })
  } catch (error) {
    if (error.name === 'AbortError') throw error
    throw new ApiError('Unable to reach the Krikbuzz server. Check that the backend is running.')
  }

  let data
  try {
    data = await response.json()
  } catch {
    throw new ApiError('The server returned an unreadable response.', response.status)
  }

  if (!response.ok) {
    const message = data?.message || `Request failed with status ${response.status}.`
    if (response.status === 401 && token) {
      window.dispatchEvent(new CustomEvent('auth:expired', { detail: { message } }))
    }
    throw new ApiError(message, response.status)
  }

  return data
}

export function createMatchSocketUrl({
  token,
  matchId,
  innings,
  since,
  chatSinceId,
  chatSinceAt,
}) {
  const url = new URL(`${API_BASE_URL}/ws`)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('token', token)
  url.searchParams.set('matchId', matchId)
  url.searchParams.set('innings', String(innings))
  url.searchParams.set('since', String(since))
  if (chatSinceId && chatSinceAt) {
    url.searchParams.set('chatSinceId', chatSinceId)
    url.searchParams.set('chatSinceAt', chatSinceAt)
  }
  return url.toString()
}
