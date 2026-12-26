export function groupCommentaryEntries(entries) {
  const groups = []

  for (const entry of entries) {
    const previous = groups[groups.length - 1]
    if (entry.unavailable) {
      if (previous?.kind === 'unavailable'
        && previous.endSequence + 1 === entry.sequenceNumber
        && previous.reason === entry.reason) {
        groups[groups.length - 1] = {
          ...previous,
          endSequence: entry.sequenceNumber,
        }
      } else {
        groups.push({
          kind: 'unavailable',
          startSequence: entry.sequenceNumber,
          endSequence: entry.sequenceNumber,
          reason: entry.reason,
        })
      }
      continue
    }

    groups.push({ kind: 'commentary', entry })
  }

  return groups
}
