import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, basename, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const bundle = join(here, '..')
const repo = join(bundle, '../..')
const scratch = mkdtempSync(join(tmpdir(), 'dsh-skydive-install-'))

after(() => { rmSync(scratch, { recursive: true, force: true }) })

/** Plugin names the patch inserts that belong to this package. */
function ownNames() {
  const patch = readFileSync(join(bundle, 'cordis.patch.yml'), 'utf8')
  const names = [...patch.matchAll(/^\s+name: '?(dsh-skydive[^'\s]*)'?\s*$/gm)].map((match) => match[1])
  return [...new Set(names)]
}

/** The loader resolves a patch row from the profile root, the same as this. */
function resolveFromProfile(profile, specifier) {
  return createRequire(join(profile, 'package.json')).resolve(specifier)
}

function profileWith(install) {
  const profile = mkdtempSync(join(scratch, 'profile-'))
  mkdirSync(join(profile, 'node_modules'), { recursive: true })
  install(join(profile, 'node_modules', 'dsh-skydive'))
  return profile
}

function checkInstalled(profile, root) {
  const names = ownNames()
  assert.deepEqual(names.sort(), [
    'dsh-skydive',
    'dsh-skydive/computer-use/code-agent',
    'dsh-skydive/computer-use/code-agent-registry',
    'dsh-skydive/computer-use/cua-progress-guard',
    'dsh-skydive/computer-use/guide',
    'dsh-skydive/computer-use/lasso-service',
    'dsh-skydive/computer-use/lasso-step',
    'dsh-skydive/computer-use/sky-batch',
    'dsh-skydive/computer-use/sky-browser',
    'dsh-skydive/computer-use/sky-file-dialog',
    'dsh-skydive/computer-use/sky-playbook',
    'dsh-skydive/computer-use/sky-speed-guard',
    'dsh-skydive/computer-use/sky-ui',
    'dsh-skydive/computer-use/tool-mask',
    'dsh-skydive/desktop',
    'dsh-skydive/desktop/cli-path',
    'dsh-skydive/host',
  ])
  for (const specifier of names) {
    const file = resolveFromProfile(profile, specifier)
    assert.ok(existsSync(file), `${specifier} -> ${file}`)
  }

  // dsh-client-modules: nearest manifest carries the package name, declares dsh.client, exports ./client.
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.equal(manifest.name, 'dsh-skydive')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.deepEqual(manifest.dsh.client.inject, ['@deepseek-ai/dsh-client-ui-settings'])
  assert.equal(manifest.exports['./client'], './client.js')
  assert.match(readFileSync(join(root, 'client.js'), 'utf8'), /id: 'dsh-skydive'/)

  // Files the host reaches by relative path.
  for (const rel of [
    'dist/helper/lib/main.js',
    'dist/helper/preload.cjs',
    'dist/helper/selection-preload.cjs',
    // Circle-to-Ask: the overlay page's preload, its sheet/script and the shared geometry module.
    'dist/helper/circle-preload.cjs',
    'dist/helper/assets/circle.html',
    'dist/helper/lib/circle-geometry.js',
    'dist/helper/assets/floating.html',
    'dist/helper/assets/deepseek-whale.svg',
    // The ball's typesetter: the KaTeX bundle plus the sheet and faces it needs.
    'dist/helper/assets/math.js',
    'dist/helper/assets/vendor/katex.js',
    'dist/helper/assets/vendor/katex/katex.min.css',
    'dist/helper/assets/vendor/katex/fonts/KaTeX_Main-Regular.woff2',
    // Every built-in avatar the host can offer has to be in the installed tree.
    ...readdirSync(join(repo, 'packages/helper/assets/avatars')).map((file) => `dist/helper/assets/avatars/${file}`),
    'dist/native-selection/src/index.js',
    'dist/native-selection/prebuilds/darwin-universal/libmacos-selection.dylib',
    'dist/computer-use/macos-sck-capture',
    'dist/computer-use/guide.js',
    'dist/computer-use/sky-batch.js',
    'dist/computer-use/sky-file-dialog.js',
    'dist/computer-use/cua-progress-guard.js',
    'dist/computer-use/sky-browser.js',
    'dist/computer-use/sky-playbook.js',
    'dist/computer-use/sky-ui.js',
    'dist/computer-use/sky-pace.js',
    'dist/computer-use/sky-speed-guard.js',
  ]) {
    assert.ok(existsSync(join(root, rel)), rel)
  }
  const capture = join(root, 'dist/voice/prebuilds/darwin-universal/dsh-skydive-voice-capture')
  // The capture helper is an optional voice prebuild: a checkout built without voice
  // binaries (Skydive MVP keeps voice off) has nothing to copy, so only check it when
  // the source prebuild exists.
  if (existsSync(join(repo, 'packages/voice/prebuilds/darwin-universal/dsh-skydive-voice-capture'))) {
    assert.ok(existsSync(capture), 'dist/voice/prebuilds/darwin-universal/dsh-skydive-voice-capture')
  }
  if (existsSync(capture) && process.platform !== 'win32') {
    assert.equal(statSync(capture).mode & 0o111, 0o111, 'voice capture helper is not executable')
  }
  const host = readFileSync(join(root, 'dist/host/index.js'), 'utf8')
  assert.match(host, /new URL\("\.\.\/helper", import\.meta\.url\)/)
  assert.equal(host.includes('from "@dsh-skydive/native-selection"'), false)
  assert.equal(readdirSync(join(root, 'dist/host')).includes('index.js'), true)
}

/** A link a test can create: junctions need no privilege on Windows, symlinks do. */
function linkDir(target, link) {
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
}

describe('dsh-skydive install layout', () => {
  // Assembled into a scratch folder so a linked desktop install is never rewritten while it runs.
  const assembled = join(scratch, 'assembled')
  before(() => {
    const built = spawnSync(process.execPath, [join(bundle, 'scripts/assemble.mjs'), '--out', assembled], { stdio: 'pipe', encoding: 'utf8' })
    assert.equal(built.status, 0, built.stderr)
    // A real link resolves dependencies from the package's own folder; give the copy the same view.
    linkDir(join(bundle, 'node_modules'), join(assembled, 'node_modules'))
  })

  it('resolves every patch row from the profile root when the folder is linked', async () => {
    const profile = profileWith((target) => linkDir(assembled, target))
    checkInstalled(profile, join(profile, 'node_modules', 'dsh-skydive'))
    const host = await import(pathToFileURL(resolveFromProfile(profile, 'dsh-skydive/host')).href)
    assert.equal(typeof host.apply, 'function')
    assert.equal(host.name, 'skydive-host')
  })

  it('keeps the repository client.js in step with the settings source', () => {
    // A `link:` install reads this copy directly; assemble only rewrites it during a build.
    // A fresh clone has none until then, and the assembled copy is checked below, so an
    // absent file is not a failure here.
    const linked = join(bundle, 'client.js')
    if (!existsSync(linked)) return
    const source = readFileSync(join(repo, 'packages/client-settings/client.js'), 'utf8')
    const text = readFileSync(linked, 'utf8')
    assert.match(text, /update\.deferred/, 'the deferred-install banner is missing')
    assert.match(text, /updateDeferred/)
    // Only the module id differs from the source it is assembled from.
    assert.equal(text, source.replace("id: '@dsh-skydive/client-ui-settings-skydive'", "id: 'dsh-skydive'"))
  })

  it('carries the deferred-install banner in the assembled settings page', () => {
    const text = readFileSync(join(assembled, 'client.js'), 'utf8')
    assert.match(text, /update\.deferred/)
    assert.match(text, /updateDeferred/)
  })

  it('ships the grouped Skydive settings page and none of the retired skydive widgets', () => {
    const text = readFileSync(join(bundle, 'client.js'), 'utf8')
    for (const kept of [
      'dsh-skydive-set-group',
      '/.dsh-skydive/voice/download', '/.dsh-skydive/voice/cancel', '/.dsh-skydive/voice/mic',
      // 0.9.4: the Skydive-only observation-frame switch is retired (official CUA animations
      // own border + pointer); the server route stays for old clients but the page no longer wires it.
      '/.dsh-skydive/indicator-size', '/.dsh-skydive/annotation-duration',
      '/.dsh-skydive/overlay-model', '/.dsh-skydive/background-model', '/.dsh-skydive/workspace', '/.dsh-skydive/tcc',
    ]) assert.equal(text.includes(kept), true, `the shipped settings page still wires ${kept}`)
    for (const retired of [
      '/.dsh-skydive/avatar', '/.dsh-skydive/selection', '/.dsh-skydive/millifraction', '/.dsh-skydive/lasso-satellite',
      '/.dsh-skydive/history', '/.dsh-skydive/mesh', '/.dsh-skydive/whats-new', 'dsh-skydive-set-presets',
    ]) assert.equal(text.includes(retired), false, `the shipped settings page no longer calls ${retired}`)
    for (const label of ['语音唤醒', '启用语音', '使用千分比坐标', '启用划词工具栏', '启用圈选截图', '空闲后取消固定']) {
      assert.equal(text.includes(label), false, `no retired control: ${label}`)
    }
  })

  it('resolves every patch row when the tarball is unpacked into the profile', () => {
    // A test-only version keeps the pack away from a release tarball waiting in the
    // repository root: the pack writes `dsh-skydive-<version>.tgz` there and this test deletes it.
    const testVersion = '0.0.0-test'
    const packed = spawnSync(process.execPath, [join(bundle, 'scripts/pack.mjs'), '--version', testVersion], { cwd: repo, stdio: 'pipe', encoding: 'utf8' })
    assert.equal(packed.status, 0, packed.stderr)
    const tarball = join(repo, `dsh-skydive-${testVersion}.tgz`)
    assert.ok(existsSync(tarball))
    try {
      const profile = profileWith((target) => {
        mkdirSync(target, { recursive: true })
        // Extract by bare name beside the cwd: GNU tar (Git for Windows) reads a
        // drive-letter path in `-f` or `-C` as a remote host, so no absolute
        // path may reach tar.
        const local = join(target, basename(tarball))
        copyFileSync(tarball, local)
        try {
          const untar = spawnSync('tar', ['-xzf', basename(tarball), '--strip-components=1'], { cwd: target, encoding: 'utf8' })
          assert.equal(untar.status, 0, untar.stderr)
        } finally {
          rmSync(local, { force: true })
        }
      })
      const root = join(profile, 'node_modules', 'dsh-skydive')
      checkInstalled(profile, root)
      const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
      assert.equal(manifest.devDependencies, undefined)
      assert.equal(manifest.scripts, undefined)
      // Self-contained: no dependency resolves from a registry. The runtime deps ship
      // inside the package (koffi with its platform prebuilds, scriptless so pnpm has
      // nothing to gate); the @deepseek-ai peers stay declared for the host's check.
      assert.equal(manifest.dependencies, undefined)
      assert.deepEqual(Object.keys(manifest.peerDependencies ?? {}).length > 0, true)
      for (const rel of [
        'node_modules/koffi/package.json',
        'node_modules/zod/package.json',
        'node_modules/@koromix/koffi-darwin-arm64/darwin_arm64/koffi.node',
        'node_modules/@koromix/koffi-darwin-x64/darwin_x64/koffi.node',
        'node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node',
        'dist/voice/child.js',
        'dist/voice/decode-worker.mjs',
        'dist/voice/tts-worker.js',
        'node_modules/sherpa-onnx-node/package.json',
        'node_modules/sherpa-onnx-darwin-arm64/sherpa-onnx.node',
        'node_modules/sherpa-onnx-darwin-x64/sherpa-onnx.node',
        'node_modules/sherpa-onnx-win-x64/sherpa-onnx.node',
        'node_modules/node-cpal/bin/darwin-arm64/index.node',
        'node_modules/node-cpal/bin/darwin-x64/index.node',
        'node_modules/node-cpal/bin/win32-x64/index.node',
        'node_modules/pinyin-pro/package.json',
      ]) {
        assert.ok(existsSync(join(root, rel)), rel)
      }
      if (existsSync(join(repo, 'packages/voice/prebuilds/darwin-universal/dsh-skydive-voice-capture'))) {
        assert.ok(existsSync(join(root, 'dist/voice/prebuilds/darwin-universal/dsh-skydive-voice-capture')))
      }
      // The child and the TTS worker share a hashed speak-text chunk. A missing one only
      // shows up when the voice child is forked, so resolve every relative import here.
      for (const entry of ['child.js', 'tts-worker.js']) {
        const source = readFileSync(join(root, 'dist/voice', entry), 'utf8')
        for (const match of source.matchAll(/from "\.\/([^"]+)"/g)) {
          assert.ok(existsSync(join(root, 'dist/voice', match[1])), `${entry} imports ${match[1]}`)
        }
      }
      const koffi = JSON.parse(readFileSync(join(root, 'node_modules/koffi/package.json'), 'utf8'))
      assert.equal(koffi.scripts, undefined, 'no install script for pnpm to gate')
    } finally {
      rmSync(tarball, { force: true })
    }
  })
})
