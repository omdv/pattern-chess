import { useState } from 'react'
import type { FormEvent } from 'react'
import './sets.css'

export function SetCreator({ onCreate }: { onCreate: (minRating: number, maxRating: number, size: number) => Promise<void> }) {
  const [minRating, setMinRating] = useState('600')
  const [maxRating, setMaxRating] = useState('999')
  const [size, setSize] = useState('100')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    setError('')
    setSuccess('')
    const min = Number(minRating)
    const max = Number(maxRating)
    const count = Number(size)
    if (!minRating.trim() || !maxRating.trim() || !Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max) {
      setError('Enter a valid integer rating range with the minimum no greater than the maximum.')
      return
    }
    if (!size.trim() || !Number.isSafeInteger(count) || count < 1 || count > 100) {
      setError('Enter a whole-number set size from 1 to 100.')
      return
    }
    setPending(true)
    try {
      await onCreate(min, max, count)
      setSuccess(`Created a set of ${count} puzzles rated ${min}–${max}.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPending(false)
    }
  }

  return <section className="set-creator" aria-labelledby="set-creator-heading">
    <h2 id="set-creator-heading">Create a set</h2>
    <form onSubmit={event => void submit(event)} noValidate aria-busy={pending}>
      <div className="set-creator-fields">
        <label className="field">Minimum puzzle rating<input type="number" inputMode="numeric" step="1" required value={minRating} disabled={pending} onChange={event => { setMinRating(event.target.value); setSuccess('') }} /></label>
        <label className="field">Maximum puzzle rating<input type="number" inputMode="numeric" step="1" required value={maxRating} disabled={pending} onChange={event => { setMaxRating(event.target.value); setSuccess('') }} /></label>
        <label className="field">Set size<input type="number" inputMode="numeric" min="1" max="100" step="1" required value={size} disabled={pending} onChange={event => { setSize(event.target.value); setSuccess('') }} /></label>
      </div>
      <button className="button" type="submit" disabled={pending}>{pending ? 'Creating…' : 'Create set'}</button>
    </form>
    {pending && <p role="status">Creating set and downloading catalog puzzles if needed…</p>}
    {error && <p className="error" role="alert">Could not create set: {error}</p>}
    {success && <p role="status">{success}</p>}
  </section>
}
