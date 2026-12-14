// Shorter values stay visible on purpose: variables named *KEY*/*TOKEN* often hold '1' or 'true'.
const MIN_SECRET_LENGTH = 8

/** What the stream formatter appends when it shortens a label or line (claude-stream.ts `clip`). */
const ELLIPSIS = '…'

/**
 * Replaces every occurrence of each secret in `text` with `[redacted]`.
 * A multi-line secret (a PEM key, say) is also hidden line by line, because
 * logs are split into lines before they are redacted. Matches are found on
 * the original text, so overlapping secrets cannot expose each other's tails.
 *
 * Labels and long lines are shortened before they reach here, so a key can
 * also arrive cut off just before an ellipsis; its start is hidden too.
 */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  const pieces = secrets.flatMap((secret) => [
    secret,
    ...secret.split(/\r?\n/).map((line) => line.trim())
  ])
  const ordered = [...new Set(pieces)]
    .filter((secret) => secret.length >= MIN_SECRET_LENGTH)
    .sort((a, b) => b.length - a.length)
  const spans: Array<[number, number]> = []
  for (const secret of ordered) {
    for (let at = text.indexOf(secret); at !== -1; at = text.indexOf(secret, at + 1)) {
      spans.push([at, at + secret.length])
    }
  }
  for (let at = text.indexOf(ELLIPSIS); at !== -1; at = text.indexOf(ELLIPSIS, at + 1)) {
    const cut = longestPrefixEndingAt(text, at, ordered)
    if (cut > 0) spans.push([at - cut, at])
  }

  spans.sort((a, b) => a[0] - b[0])
  const merged: Array<[number, number]> = []
  for (const span of spans) {
    const previous = merged[merged.length - 1]
    if (previous && span[0] <= previous[1]) {
      previous[1] = Math.max(previous[1], span[1])
    } else {
      merged.push(span)
    }
  }

  let out = ''
  let from = 0
  for (const [start, end] of merged) {
    out += `${text.slice(from, start)}[redacted]`
    from = end
  }
  return out + text.slice(from)
}

/** Find the longest start of any secret (8+ characters) that ends right at an ellipsis. */
function longestPrefixEndingAt(text: string, at: number, secrets: readonly string[]): number {
  let cut = 0
  for (const secret of secrets) {
    for (let k = Math.min(secret.length - 1, at); k >= MIN_SECRET_LENGTH && k > cut; k--) {
      // Cheap first-character test before the slice, so long lines full of
      // ellipses stay fast even with a large secret such as a PEM key.
      if (text[at - k] === secret[0] && text.startsWith(secret.slice(0, k), at - k)) {
        cut = k
        break
      }
    }
  }
  return cut
}
