import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'
import { Readable } from 'stream'
import { lstatSync } from 'fs'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import path from 'path'
import { CliRunner, resolveOnPath, withAbsolutePath } from '../../src/main/runners/base'
import { CodexRunner } from '../../src/main/runners/codex'

const cleanupPaths: string[] = []
const extension = process.platform === 'win32' ? '.CMD' : ''

afterEach(async () => {
  for (const file of cleanupPaths.splice(0)) await rm(file, { recursive: true, force: true })
})

async function fixture(): Promise<{ root: string; bin: string }> {
  const root = await mkdtemp(path.join(process.cwd(), '.runner-resolve-'))
  cleanupPaths.push(root)
  const bin = path.join(root, 'bin with space (x86)')
  await mkdir(bin)
  return { root, bin }
}

async function executable(file: string, contents = ''): Promise<string> {
  await writeFile(file, contents, { mode: 0o755 })
  return file
}

// Microsoft Store installs (python, winget) put 0-byte "app execution alias"
// stubs on PATH. Windows refuses to stat them, but they launch normally.
const storeAliases = path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps')
const storePython = path.join(storeAliases, 'python.exe')

describe('resolveOnPath', () => {
  it.skipIf(process.platform !== 'win32' || !lstatSync(storePython, { throwIfNoEntry: false }))(
    'finds a Microsoft Store app execution alias',
    async () => {
      // Windows paths are case-insensitive; the extension comes from PATHEXT.
      const found = await resolveOnPath('python', { PATH: storeAliases, PATHEXT: '.EXE' })
      expect(found?.toLowerCase()).toBe(storePython.toLowerCase())
    }
  )

  it('skips empty and relative PATH entries and accepts quoted absolute directories', async () => {
    const { bin } = await fixture()
    const file = await executable(path.join(bin, `agent${extension}`))
    const env = { Path: ['.', '', 'relative', `"${bin}"`].join(path.delimiter), Pathext: '.CMD' }

    expect(await resolveOnPath('agent', env)).toBe(file)
  })

  it('never finds a command that exists only in the current directory', async () => {
    const { root, bin } = await fixture()
    // A unique name that is not the fixture folder itself: without an
    // extension (macOS, Linux) the folder's own name would collide with it.
    const command = `${path.basename(root)}-agent`
    const file = path.join(process.cwd(), `${command}${extension}`)
    cleanupPaths.push(file)
    await executable(file)

    expect(await resolveOnPath(command, { PATH: bin, PATHEXT: '.CMD' })).toBeNull()
  })

  it.each(['./agent', '.\\agent', 'relative/agent', 'relative\\agent'])(
    'rejects the relative command %s',
    async (command) => {
      expect(await resolveOnPath(command, { PATH: process.cwd() })).toBeNull()
    }
  )

  it('accepts an absolute executable and rejects a directory or missing file', async () => {
    const { bin } = await fixture()
    const file = await executable(path.join(bin, `agent${extension}`))

    expect(await resolveOnPath(file, { PATH: '', PATHEXT: '.CMD' })).toBe(file)
    expect(await resolveOnPath(bin, { PATH: '', PATHEXT: '.CMD' })).toBeNull()
    expect(await resolveOnPath(path.join(bin, 'missing'), { PATH: '' })).toBeNull()
  })

  it('uses PATH directory order', async () => {
    const { root, bin } = await fixture()
    const other = path.join(root, 'other')
    await mkdir(other)
    const first = await executable(path.join(bin, `agent${extension}`))
    await executable(path.join(other, `agent${extension}`))

    expect(
      await resolveOnPath('agent', { PATH: [bin, other].join(path.delimiter), PATHEXT: '.CMD' })
    ).toBe(first)
  })

  it('rejects an empty command', async () => {
    expect(await resolveOnPath('', { PATH: process.cwd() })).toBeNull()
  })

  it.skipIf(process.platform !== 'win32')(
    'rejects drive-relative commands and skips PATH entries rooted on the current drive',
    async () => {
      const { bin } = await fixture()
      await executable(path.join(bin, 'agent.cmd'))
      const rooted = bin.slice(path.parse(bin).root.length - 1)

      expect(await resolveOnPath('agent', { PATH: rooted, PATHEXT: '.CMD' })).toBeNull()
      expect(await resolveOnPath(path.join(rooted, 'agent.cmd'))).toBeNull()
      expect(await resolveOnPath('C:agent.cmd', { PATH: bin, PATHEXT: '.CMD' })).toBeNull()
    }
  )

  it.skipIf(process.platform !== 'win32')(
    'uses only PATHEXT files, in extension order, including for absolute commands',
    async () => {
      const { bin } = await fixture()
      const base = await executable(path.join(bin, 'agent'))
      const cmd = await executable(`${base}.CMD`)
      const exe = await executable(`${base}.EXE`)

      expect(await resolveOnPath('agent', { PATH: bin, PATHEXT: '.CMD;.EXE' })).toBe(cmd)
      expect(await resolveOnPath(base, { PATHEXT: '.EXE;.CMD' })).toBe(exe)
      expect(await resolveOnPath('agent.CMD', { PATH: bin, PATHEXT: '.CMD' })).toBe(
        path.join(bin, 'agent.CMD')
      )
      expect(await resolveOnPath('agent', { PATH: bin, PATHEXT: '.BAT' })).toBeNull()
      expect(await resolveOnPath(base, { PATHEXT: '.BAT' })).toBeNull()
    }
  )

  it.skipIf(process.platform === 'win32')('requires executable files on POSIX', async () => {
    const { bin } = await fixture()
    const file = await executable(path.join(bin, 'agent'))
    await chmod(file, 0o644)
    expect(await resolveOnPath('agent', { PATH: bin })).toBeNull()
    expect(await resolveOnPath(file, { PATH: bin })).toBeNull()
  })
})

describe('withAbsolutePath', () => {
  it('drops empty, relative and drive-relative PATH entries on Windows, whatever the key case', () => {
    const env = withAbsolutePath(
      {
        Path: String.raw`.;C:\nodejs;;bin;C:tools;"C:\Program Files\Git\cmd";\\server\share\bin`,
        HOME: 'kept'
      },
      'win32'
    )
    expect(env).toEqual({
      Path: String.raw`C:\nodejs;"C:\Program Files\Git\cmd";\\server\share\bin`,
      HOME: 'kept'
    })
  })
  it('drops relative PATH entries on macOS and Linux', () => {
    expect(
      withAbsolutePath({ PATH: '.:/usr/local/bin::node_modules/.bin:/usr/bin' }, 'linux')
    ).toEqual({
      PATH: '/usr/local/bin:/usr/bin'
    })
  })
  it('leaves an environment without PATH alone', () => {
    expect(withAbsolutePath({ HOME: '/home/pilot' }, 'linux')).toEqual({ HOME: '/home/pilot' })
  })
})

describe('resolved CLI launch', () => {
  it('spawns the resolved absolute path and protects nested Windows shim lookups', async () => {
    const child = new EventEmitter() as EventEmitter & { stdout: Readable; stderr: Readable }
    child.stdout = Readable.from([])
    child.stderr = Readable.from([])
    const spawnProcess = vi.fn(() => child)
    const which = vi.fn().mockResolvedValue('C:\\bin\\codex.cmd')
    const runner = new CodexRunner({
      which,
      spawnProcess: spawnProcess as never,
      platform: 'win32'
    })

    expect(await runner.isAvailable()).toBe(true)
    await runner.spawn('C:\\project', 'task', {
      env: { MECHBAY_TEST: 'kept', NoDefaultCurrentDirectoryInExePath: '0' }
    })

    expect(which.mock.calls).toEqual([['codex'], ['codex']])
    expect(spawnProcess).toHaveBeenCalledWith(
      'C:\\bin\\codex.cmd',
      [
        'exec',
        '--sandbox',
        'workspace-write',
        '--skip-git-repo-check',
        '-c',
        'windows.sandbox=unelevated',
        '-'
      ],
      {
        cwd: 'C:\\project',
        shell: false,
        detached: false,
        env: withAbsolutePath(
          { ...process.env, MECHBAY_TEST: 'kept', NoDefaultCurrentDirectoryInExePath: '1' },
          'win32'
        )
      }
    )
  })

  it('fails a launch whose PATH lookup stalls, and never spawns when it answers late', async () => {
    let answer!: (file: string) => void
    const which = vi.fn(() => new Promise<string | null>((resolve) => (answer = resolve)))
    const spawnProcess = vi.fn(() => new EventEmitter())
    const runner = new CodexRunner({
      which,
      spawnProcess: spawnProcess as never,
      lookupTimeoutMs: 20
    })

    await expect(runner.spawn(process.cwd(), 'task')).rejects.toThrow(
      'Finding codex on PATH took too long'
    )
    answer(String.raw`C:\bin\codex.cmd`)
    await new Promise((r) => setTimeout(r, 10))
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('rejects a missing command instead of spawning the bare name', async () => {
    const spawnProcess = vi.fn(() => new EventEmitter())
    const runner = new CodexRunner({ which: async () => null, spawnProcess: spawnProcess as never })

    expect(await runner.isAvailable()).toBe(false)
    await expect(runner.spawn(process.cwd(), 'task')).rejects.toThrow('codex was not found on PATH')
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform !== 'win32').each(['PATH', 'absolute', 'dot-first PATH'] as const)(
    'ignores project-local agent and node shims with the inherited protection unset (%s)',
    async (lookup) => {
      const { root, bin } = await fixture()
      const project = path.join(root, 'project')
      await mkdir(project)
      await executable(
        path.join(bin, 'agent.cmd'),
        '@echo off\r\nnode -e "process.stdout.write(\'REAL\')"\r\n'
      )
      await executable(path.join(project, 'agent.cmd'), '@echo HIJACK-AGENT\r\n')
      await executable(path.join(project, 'node.cmd'), '@echo HIJACK-NODE\r\n')

      class AgentRunner extends CliRunner {
        protected command = lookup === 'absolute' ? path.join(bin, 'agent.cmd') : 'agent'
        protected buildArgs(): string[] {
          return []
        }
      }

      const previousPath = process.env.PATH
      const previousProtection = process.env.NoDefaultCurrentDirectoryInExePath
      delete process.env.NoDefaultCurrentDirectoryInExePath
      // A relative entry such as '.' points the shim's bare `node` at the project.
      const first = lookup === 'dot-first PATH' ? `.${path.delimiter}` : ''
      process.env.PATH = `${first}${bin}${path.delimiter}${previousPath ?? ''}`
      let result: Awaited<ReturnType<AgentRunner['spawn']>> | undefined
      try {
        const runner = new AgentRunner(lookup === 'absolute' ? { which: async (cmd) => cmd } : {})
        expect(await runner.isAvailable()).toBe(true)
        result = await runner.spawn(project, 'task')
        let output = ''
        for await (const chunk of result.stream) output += chunk.text

        expect(output.replace(/\r\n/g, '\n')).toBe('REAL')
        expect(output).not.toContain('HIJACK')
        expect(await result.exit).toBe(0)
      } finally {
        await result?.abort()
        if (previousPath === undefined) delete process.env.PATH
        else process.env.PATH = previousPath
        if (previousProtection === undefined) delete process.env.NoDefaultCurrentDirectoryInExePath
        else process.env.NoDefaultCurrentDirectoryInExePath = previousProtection
      }
    }
  )
})
