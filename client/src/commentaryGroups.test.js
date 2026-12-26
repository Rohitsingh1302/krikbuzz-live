import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { groupCommentaryEntries } from './commentaryGroups.js'

describe('commentary entry grouping', () => {
  it('groups consecutive unavailable entries into a sequence range', () => {
    const grouped = groupCommentaryEntries([
      { sequenceNumber: 2540, unavailable: true, reason: 'Commentary is temporarily unavailable.' },
      { sequenceNumber: 2541, unavailable: true, reason: 'Commentary is temporarily unavailable.' },
      { sequenceNumber: 2542, unavailable: true, reason: 'Commentary is temporarily unavailable.' },
    ])

    assert.deepEqual(grouped, [{
      kind: 'unavailable',
      startSequence: 2540,
      endSequence: 2542,
      reason: 'Commentary is temporarily unavailable.',
    }])
  })

  it('retains successful commentary between separate unavailable ranges', () => {
    const success = {
      sequenceNumber: 2541,
      unavailable: false,
      text: 'A generated factual line.',
    }
    const grouped = groupCommentaryEntries([
      { sequenceNumber: 2540, unavailable: true, reason: 'Unavailable.' },
      success,
      { sequenceNumber: 2542, unavailable: true, reason: 'Unavailable.' },
      { sequenceNumber: 2543, unavailable: true, reason: 'Unavailable.' },
    ])

    assert.deepEqual(grouped, [
      {
        kind: 'unavailable',
        startSequence: 2540,
        endSequence: 2540,
        reason: 'Unavailable.',
      },
      { kind: 'commentary', entry: success },
      {
        kind: 'unavailable',
        startSequence: 2542,
        endSequence: 2543,
        reason: 'Unavailable.',
      },
    ])
  })

  it('does not combine unavailable entries across sequence gaps or different reasons', () => {
    const grouped = groupCommentaryEntries([
      { sequenceNumber: 10, unavailable: true, reason: 'First issue.' },
      { sequenceNumber: 11, unavailable: true, reason: 'Second issue.' },
      { sequenceNumber: 13, unavailable: true, reason: 'Second issue.' },
    ])

    assert.equal(grouped.length, 3)
  })
})
