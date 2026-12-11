import { afterEach, describe, expect, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const SCRIPT = resolve(import.meta.dir, '..', 'scripts', 'install.sh')
const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main']
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function git(cwd: string, ...args: string[]): Promise<string> {
  const proc = Bun.spawn(['git', ...IDENTITY, ...args], { cwd, stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(`git ${args.join(' ')}: ${err}`)
  return out.trim()
}

async function executable(path: string, body: string): Promise<void> {
  await writeFile(path, `#!/usr/bin/env bash\n${body}\n`)
  await chmod(path, 0o755)
}

type Options = { bunVersion?: string | null; running?: boolean; os?: string }

async function sandbox({ bunVersion = '1.3.0', running = false, os = 'Linux' }: Options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'skd-install-'))
  dirs.push(root)
  const home = join(root, 'home'), bin = join(root, 'bin'), log = join(root, 'calls.log'), remote = join(root, 'remote.git'), seed = join(root, 'seed')
  await Promise.all([mkdir(home), mkdir(bin)])
  await git(root, 'init', '-q', '--bare', remote)
  await git(root, 'clone', '-q', remote, seed)
  await writeFile(join(seed, 'package.json'), '{"name":"shiki"}\n')
  await git(seed, 'add', 'package.json')
  await git(seed, 'commit', '-q', '-m', 'first')
  await git(seed, 'push', '-q', 'origin', 'HEAD:main')
  if (running) await writeFile(join(root, 'up'), '')

  const fakeBun = `
case "$1" in
  --version) cat "${root}/bun-version" ;;
  upgrade) echo "bun upgrade" >> "${log}"; printf '1.3.0\\n' > "${root}/bun-version" ;;
  start) echo "bun start pwd=$PWD fake=\${SKD_FAKE_ENGINES:-} config=\${SKD_CONFIG_DIR:-}" >> "${log}"; touch "${root}/up" ;;
  *) echo "bun $* pwd=$PWD" >> "${log}" ;;
esac`
  if (bunVersion !== null) {
    await writeFile(join(root, 'bun-version'), `${bunVersion}\n`)
    await executable(join(bin, 'bun'), fakeBun)
  }
  await executable(join(bin, 'curl'), `
for arg in "$@"; do
  case "$arg" in
    */api/health) if [[ -e "${root}/up" ]]; then printf 200; else printf 000; fi; exit 0 ;;
    https://bun.sh/install)
      cat <<'INSTALLER'
mkdir -p "$HOME/.bun/bin"
cat > "$HOME/.bun/bin/bun" <<'BUN'
#!/usr/bin/env bash
${fakeBun}
BUN
chmod +x "$HOME/.bun/bin/bun"
INSTALLER
      echo "bun installer fetched" >> "${log}"; printf '1.3.0\\n' > "${root}/bun-version"; exit 0 ;;
  esac
done
echo "unexpected curl $*" >> "${log}"; exit 1`)
  await executable(join(bin, 'uname'), `echo ${os}`)
  await executable(join(bin, 'xdg-open'), `echo "xdg-open $*" >> "${log}"`)
  await executable(join(bin, 'open'), `echo "open $*" >> "${log}"`)
  await executable(join(bin, 'sleep'), '/bin/sleep 0.05')

  const run = async (...args: string[]) => {
    const proc = Bun.spawn(['bash', SCRIPT, ...args], {
      cwd: root,
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, SHIKIDAN_REPO: remote, GIT_CONFIG_NOSYSTEM: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    const calls = existsSync(log) ? await readFile(log, 'utf8') : ''
    return { out, err, code, calls }
  }
  return { root, home, remote, seed, run }
}

describe('scripts/install.sh', () => {
  test('a fresh install downloads Shikidan, installs it, starts it and opens the browser', async () => {
    const box = await sandbox()
    const r = await box.run()
    expect(r.code).toBe(0)
    const dir = join(box.home, 'shiki')
    expect(await readFile(join(dir, 'package.json'), 'utf8')).toContain('shiki')
    expect(r.calls).toContain(`bun install pwd=${dir}`)
    expect(r.calls).toContain(`bun link pwd=${dir}`)
    expect(r.calls).toContain(`bun start pwd=${dir} fake= config=`)
    expect(r.calls).toContain('xdg-open http://127.0.0.1:7777')
    expect(r.out).toContain('http://127.0.0.1:7777')
  })

  test('an existing install is updated instead of cloned again', async () => {
    const box = await sandbox()
    await box.run('--no-start')
    await writeFile(join(box.seed, 'NEW.md'), 'new\n')
    await git(box.seed, 'add', 'NEW.md')
    await git(box.seed, 'commit', '-q', '-m', 'second')
    await git(box.seed, 'push', '-q', 'origin', 'HEAD:main')
    const r = await box.run('--no-start')
    expect(r.code).toBe(0)
    expect(existsSync(join(box.home, 'shiki', 'NEW.md'))).toBe(true)
  })

  test('a running Shikidan is not started twice, only opened', async () => {
    const box = await sandbox({ running: true })
    const r = await box.run()
    expect(r.code).toBe(0)
    expect(r.calls).not.toContain('bun start')
    expect(r.calls).toContain('xdg-open http://127.0.0.1:7777')
  })

  test('--demo starts with stand-in AIs and a throwaway config folder', async () => {
    const box = await sandbox()
    const r = await box.run('--demo')
    expect(r.code).toBe(0)
    expect(r.calls).toMatch(/bun start pwd=\S+ fake=1 config=\S+/)
    expect(r.calls).not.toContain(`config=${join(box.home, '.config')}`)
  })

  test('--no-start installs without starting or opening anything', async () => {
    const box = await sandbox()
    const r = await box.run('--no-start')
    expect(r.code).toBe(0)
    expect(r.calls).toContain('bun install')
    expect(r.calls).not.toContain('bun start')
    expect(r.calls).not.toContain('xdg-open')
  })

  test('Bun is installed when it is missing', async () => {
    const box = await sandbox({ bunVersion: null })
    const r = await box.run('--no-start')
    expect(r.code).toBe(0)
    expect(r.calls).toContain('bun installer fetched')
    expect(r.calls).toContain('bun install')
  })

  test('a Bun older than 1.2.23 is upgraded', async () => {
    const box = await sandbox({ bunVersion: '1.2.5' })
    const r = await box.run('--no-start')
    expect(r.code).toBe(0)
    expect(r.calls).toContain('bun upgrade')
  })

  test('macOS opens the browser with open', async () => {
    const box = await sandbox({ os: 'Darwin' })
    const r = await box.run()
    expect(r.code).toBe(0)
    expect(r.calls).toContain('open http://127.0.0.1:7777')
    expect(r.calls).not.toContain('xdg-open')
  })

  test('Windows outside WSL is sent to the Windows guide', async () => {
    const box = await sandbox({ os: 'MINGW64_NT-10.0' })
    const r = await box.run()
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('install-windows.md')
  })

  test('a folder outside the home folder is refused', async () => {
    const box = await sandbox()
    const r = await box.run('--dir', join(box.root, 'elsewhere'))
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('home folder')
  })

  test('a folder that is not a Shikidan checkout is left alone', async () => {
    const box = await sandbox()
    await mkdir(join(box.home, 'shiki'))
    await writeFile(join(box.home, 'shiki', 'notes.txt'), 'mine\n')
    const r = await box.run()
    expect(r.code).not.toBe(0)
    expect(await readFile(join(box.home, 'shiki', 'notes.txt'), 'utf8')).toBe('mine\n')
  })

  test('an unknown option stops before anything is installed', async () => {
    const box = await sandbox()
    const r = await box.run('--bogus')
    expect(r.code).not.toBe(0)
    expect(r.calls).toBe('')
  })

  test('the script only runs once it has fully downloaded', async () => {
    const lines = (await readFile(SCRIPT, 'utf8')).trimEnd().split('\n')
    expect(lines.at(-1)).toBe('main "$@"')
  })
})
