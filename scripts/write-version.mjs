// Writes site/version.json ({ commit, builtAt }) so the project dashboard can tell which commit the
// live landing page serves. wrangler.jsonc runs it as the build step before every `wrangler deploy`.
// It never fails the deploy: without a full commit sha it skips the file and says so.
import { execFileSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const target = fileURLToPath(new URL('../site/version.json', import.meta.url))

// The commit being built: the CI's own value first, else the checkout's.
let sha =
  process.env.WORKERS_CI_COMMIT_SHA || process.env.CF_PAGES_COMMIT_SHA || process.env.GITHUB_SHA
if (!sha) {
  try {
    sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  } catch {
    sha = ''
  }
}

if (/^[0-9a-f]{40}$/i.test(sha)) {
  const commit = sha.toLowerCase()
  writeFileSync(target, JSON.stringify({ commit, builtAt: new Date().toISOString() }) + '\n')
  console.log(`version.json written for ${commit.slice(0, 7)}`)
} else {
  // A file left by an earlier run would otherwise be deployed with the wrong commit.
  rmSync(target, { force: true })
  console.warn('version.json skipped: no commit sha found')
}
