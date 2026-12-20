import { chmod, copyFile, mkdir } from 'node:fs/promises'

await mkdir('lib', { recursive: true })
await copyFile('native/macos-sck-capture', 'lib/macos-sck-capture')
await copyFile('native/libmacos-sck-capture.dylib', 'lib/libmacos-sck-capture.dylib')
await chmod('lib/macos-sck-capture', 0o755)
// Optional local text grounding: ship the trusted worker beside the bundled
// sky-ui/sky-ocr code. Its Python dependencies are intentionally a separate
// opt-in runtime, not vendored into npm package tarballs.
await mkdir('lib/python', { recursive: true })
await copyFile('python/sky_ocr_worker.py', 'lib/python/sky_ocr_worker.py')
