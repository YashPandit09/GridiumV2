import assert from 'node:assert/strict'
import { readdirSync, statSync } from 'node:fs'

const assets = new URL('../dist/assets/', import.meta.url)
const chunks = readdirSync(assets).filter(file => file.endsWith('.js'))
assert.ok(chunks.length, 'Build the frontend before checking its chunks')
for (const file of chunks) {
    const bytes = statSync(new URL(file, assets)).size
    assert.ok(bytes <= 500_000, file + ' exceeds the 500 kB JavaScript budget at ' + bytes + ' bytes')
}
console.log('Checked', chunks.length, 'frontend JavaScript chunks')
