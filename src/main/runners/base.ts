import { spawn as nodeSpawn, ChildProcess } from 'child_process'
import { constants } from 'fs'
import { access, lstat, stat } from 'fs/promises'
import path from 'path'
import { StringDecoder } from 'string_decoder'
import crossSpawn from 'cross-spawn'
import type { Runner, RunnerSpawnOptions, SpawnResult, RunnerChunk } from './types'
import type { StreamTransform } from './claude-stream'
import { killProcessTree } from './process-tree'

/**
 * Shared plumbing for CLI-backed runners (Claude/Codex/Kimi/Gemini).
 * cross-spawn resolves Windows .cmd/.bat shims and handles argument
 * escaping; plain child_process.spawn cannot launch npm shims with
 * shell: false. Prompts are delivered through stdin because they combine
 * soul.md, memory.md, and task text: arbitrary content that can exceed
 * Windows' ~32k argv ceiling and would require shell quoting through
 * cmd.exe. stdin avoids both limits while keeping shell: false.
 *
 * HermesRunner doesn't use this base — it runs a non-CLI backend.
 */

export interface CliRunnerDeps {
  which: (cmd: string) => Promise<string | null>
  spawnProcess?: typeof nodeSpawn
  /** Defaults to process.platform. Lets tests pin Windows-only flags. */
  platform?: NodeJS.Platform
  /** Extra argv a runner inserts before its model flag. Used by acceptance tests to ignore the user's own CLI config. */
  profileArgs?: string[]
  /** Ends the child and everything it started. Defaults to killProcessTree. */
  killTree?: (child: ChildProcess) => Promise<void>
  /** How long finding the CLI on PATH may take before the launch fails. */
  lookupTimeoutMs?: number
}

/**
 * Finding a CLI reads each PATH folder; one on an unreachable network drive
 * can stall for a long time. A launch fails after this instead, so a mission
 * recalled meanwhile does not hold its mech until the lookup returns.
 */
export const LOOKUP_TIMEOUT_MS = 10_000

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((key) => key.toUpperCase() === name)
  return key === undefined ? undefined : env[key]
}

// A Windows path without a drive or share still depends on the current drive.
function isAbsoluteDir(file: string, platform: NodeJS.Platform): boolean {
  const win = platform === 'win32'
  const p = win ? path.win32 : path.posix
  return p.isAbsolute(file) && (!win || p.parse(file).root.length > 1)
}

const unquote = (dir: string): string => dir.replace(/^"(.*)"$/, '$1')

/**
 * The child's environment with empty and relative PATH entries removed. An
 * agent's own shims run bare names (npm's run `node`), and an entry like '.'
 * would find those in the project folder.
 */
export function withAbsolutePath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const sep = platform === 'win32' ? ';' : ':'
  const safe = { ...env }
  for (const key of Object.keys(safe)) {
    if (key.toUpperCase() !== 'PATH' || safe[key] === undefined) continue
    safe[key] = safe[key]
      .split(sep)
      .filter((raw) => {
        const dir = unquote(raw)
        return dir !== '' && isAbsoluteDir(dir, platform)
      })
      .join(sep)
  }
  return safe
}

/** Resolve installed tools without searching the project's current directory. */
export async function resolveOnPath(
  cmd: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<string | null> {
  if (!cmd) return null
  const win = platform === 'win32'
  const p = win ? path.win32 : path.posix
  const exts = win
    ? (envValue(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : ['']
  const isAbsolute = (file: string): boolean => isAbsoluteDir(file, platform)
  const firstRunnable = async (base: string): Promise<string | null> => {
    const candidates =
      win && !exts.some((ext) => base.toLowerCase().endsWith(ext.toLowerCase()))
        ? exts.map((ext) => base + ext)
        : [base]
    for (const file of candidates) {
      if (await isRunnable(file)) return file
    }
    return null
  }
  const isRunnable = async (file: string): Promise<boolean> => {
    try {
      if (!(await stat(file)).isFile()) return false
      if (!win) await access(file, constants.X_OK)
      return true
    } catch (err) {
      // A Microsoft Store install (python, winget) puts an "app execution
      // alias" on PATH: Windows refuses to stat it, but it launches normally,
      // and lstat reports it as a link.
      if (!win || (err as NodeJS.ErrnoException).code !== 'EACCES') return false
      return lstat(file).then(
        (link) => link.isSymbolicLink(),
        () => false
      )
    }
  }

  if (isAbsolute(cmd)) return firstRunnable(cmd)
  if (/[\\/]/.test(cmd) || (win && cmd.includes(':'))) return null
  for (const raw of (envValue(env, 'PATH') ?? '').split(win ? ';' : ':')) {
    const dir = unquote(raw)
    if (!dir || !isAbsolute(dir)) continue
    const file = await firstRunnable(p.join(dir, cmd))
    if (file) return file
  }
  return null
}

export abstract class CliRunner implements Runner {
  protected which: (cmd: string) => Promise<string | null>
  protected spawnProcess: typeof nodeSpawn
  protected platform: NodeJS.Platform
  protected profileArgs: string[]
  protected killTree: (child: ChildProcess) => Promise<void>
  protected lookupTimeoutMs: number

  constructor(deps: Partial<CliRunnerDeps> = {}) {
    this.platform = deps.platform ?? process.platform
    this.which = deps.which ?? ((cmd) => resolveOnPath(cmd, process.env, this.platform))
    this.spawnProcess = deps.spawnProcess ?? (crossSpawn as typeof nodeSpawn)
    this.profileArgs = deps.profileArgs ?? []
    this.lookupTimeoutMs = deps.lookupTimeoutMs ?? LOOKUP_TIMEOUT_MS
    this.killTree =
      deps.killTree ?? ((child) => killProcessTree(child, { platform: this.platform }))
  }

  /** The executable to look up on PATH and invoke. */
  protected abstract command: string
  /** Turn a user prompt and the spawn options (model, Autonomy level) into argv for the CLI. */
  protected abstract buildArgs(prompt: string, options: RunnerSpawnOptions): string[]
  /**
   * Optionally pipe content to the child's stdin and close it.
   * Default: no stdin writes — the runner relies purely on argv.
   * Override to return the prompt string (or a derived payload) when
   * argv is impractical (e.g. multi-KB prompts that risk the Windows
   * ~32k argv ceiling, or a CLI that only accepts stdin).
   */
  protected stdinInput(_prompt: string): string | null {
    return null
  }

  /** Rewrite stdout before it reaches the log (for CLIs that print structured events). */
  protected createStdoutTransform(): StreamTransform | null {
    return null
  }

  async isAvailable(): Promise<boolean> {
    return (await this.which(this.command)) !== null
  }

  async spawn(cwd: string, prompt: string, options?: RunnerSpawnOptions): Promise<SpawnResult> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(
              `Finding ${this.command} on PATH took too long. A folder on PATH may be on a drive that is not responding.`
            )
          ),
        this.lookupTimeoutMs
      )
    })
    let file: string | null
    try {
      // A lookup that answers after the deadline is ignored: nothing spawns.
      file = await Promise.race([this.which(this.command), timedOut])
    } finally {
      clearTimeout(timer)
    }
    if (file === null) throw new Error(`${this.command} was not found on PATH`)
    const spawnOptions = {
      cwd,
      shell: false,
      // POSIX: the child leads its own process group, so abort can signal
      // everything it started. Windows keeps the default (no extra console
      // window); taskkill /T finds the tree there.
      detached: this.platform !== 'win32',
      env: withAbsolutePath(
        {
          ...process.env,
          ...options?.env,
          // npm shims invoke bare node, which must not resolve inside the project.
          ...(this.platform === 'win32' ? { NoDefaultCurrentDirectoryInExePath: '1' } : {})
        },
        this.platform
      )
    }
    const child = this.spawnProcess(file, this.buildArgs(prompt, options ?? {}), spawnOptions)

    const stdinPayload = this.stdinInput(prompt)
    if (stdinPayload !== null && child.stdin) {
      // EPIPE can fire if the child exits before we finish writing
      // (ENOENT, permission error, immediate crash). Swallow silently —
      // the child's exit/error events will surface the real failure
      // through the stream already.
      child.stdin.on('error', () => {})
      try {
        child.stdin.write(stdinPayload)
        child.stdin.end()
      } catch {
        /* already closed */
      }
    }

    // Every call shares the first stop, so a second click never starts a second kill.
    let stopping: Promise<void> | null = null
    const abort = (): Promise<void> =>
      (stopping ??= this.killTree(child).catch((err) => {
        // abort() must never reject; an injected killTree might.
        console.error('[runner] stopping the process tree failed:', err)
      }))

    const exit = new Promise<number>((resolve) => {
      child.on('exit', (code) => resolve(code ?? -1))
      child.on('error', () => resolve(-1))
    })

    const transform = this.createStdoutTransform()
    const output = this.toAsyncStream(child, transform)
    return {
      stream: output.stream,
      detachOutput: output.detach,
      abort,
      exit,
      pid: child.pid,
      ...(transform ? { report: () => transform.report() } : {})
    }
  }

  private toAsyncStream(
    child: ChildProcess,
    transform: StreamTransform | null
  ): { stream: AsyncIterable<RunnerChunk>; detach: () => void } {
    const queue: RunnerChunk[] = []
    let resolveNext: (() => void) | null = null
    let done = false

    const wake = (): void => {
      const r = resolveNext
      resolveNext = null
      r?.()
    }

    // One decoder per stream, so a multi-byte character split across two
    // chunks is not garbled.
    const outDecoder = new StringDecoder('utf8')
    const errDecoder = new StringDecoder('utf8')

    const pushStdout = (text: string): void => {
      const shown = transform ? transform.push(text) : text
      if (shown) queue.push({ stream: 'stdout', text: shown })
    }

    const onStdout = (d: Buffer): void => {
      pushStdout(outDecoder.write(d))
      wake()
    }
    const onStderr = (d: Buffer): void => {
      const text = errDecoder.write(d)
      if (text) queue.push({ stream: 'stderr', text })
      wake()
    }
    child.stdout?.on('data', onStdout)
    child.stdout?.on('error', (err) => {
      queue.push({ stream: 'stderr', text: `[stream error] ${err.message}\n` })
      done = true
      wake()
    })
    child.stderr?.on('data', onStderr)
    child.stderr?.on('error', (err) => {
      queue.push({ stream: 'stderr', text: `[stream error] ${err.message}\n` })
      done = true
      wake()
    })
    child.on('close', () => {
      pushStdout(outDecoder.end())
      if (transform) {
        const tail = transform.end()
        if (tail) queue.push({ stream: 'stdout', text: tail })
      }
      const errTail = errDecoder.end()
      if (errTail) queue.push({ stream: 'stderr', text: errTail })
      done = true
      wake()
    })
    child.on('error', (err) => {
      queue.push({ stream: 'stderr', text: `[spawn error] ${err.message}\n` })
      done = true
      wake()
    })

    // Stop collecting, but keep the pipes flowing: a process that still
    // holds them must never block on a full pipe, and its output is dropped.
    const detach = (): void => {
      child.stdout?.off('data', onStdout)
      child.stderr?.off('data', onStderr)
      child.stdout?.resume()
      child.stderr?.resume()
      queue.length = 0
      done = true
      wake()
    }

    async function* stream(): AsyncGenerator<RunnerChunk> {
      while (!done || queue.length > 0) {
        while (queue.length > 0) yield queue.shift()!
        if (done) break
        await new Promise<void>((r) => (resolveNext = r))
      }
    }
    return { stream: stream(), detach }
  }
}
