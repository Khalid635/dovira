import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  dhashFromGray,
  hammingDistance,
  isDuplicateContent,
  majorityHash
} from '../src/main/smart/perceptual.ts'

function grid(fn: (x: number, y: number) => number): number[] {
  const out: number[] = []
  for (let y = 0; y < 8; y++) for (let x = 0; x < 9; x++) out.push(fn(x, y))
  return out
}

describe('dhashFromGray', () => {
  it('descending gradient hashes to all ones, ascending to zeros', () => {
    assert.equal(dhashFromGray(grid((x) => 255 - x * 20)), 'ffffffffffffffff')
    assert.equal(dhashFromGray(grid((x) => x * 20)), '0000000000000000')
  })

  it('produces a 16-char lowercase hex string', () => {
    const h = dhashFromGray(grid((x, y) => (x * 37 + y * 91) % 256))
    assert.match(h, /^[0-9a-f]{16}$/)
  })

  it('rejects a short grid', () => {
    assert.throws(() => dhashFromGray([1, 2, 3]))
  })

  it('same picture at different brightness keeps the hash', () => {
    const a = dhashFromGray(grid((x, y) => 40 + x * 10 + y * 5))
    const b = dhashFromGray(grid((x, y) => 90 + x * 10 + y * 5))
    assert.equal(a, b)
  })
})

describe('hammingDistance / isDuplicateContent', () => {
  it('counts differing bits', () => {
    assert.equal(hammingDistance('ff', 'ff'), 0)
    assert.equal(hammingDistance('ff', '00'), 8)
    assert.equal(hammingDistance('f0', '0f'), 8)
  })

  it('length mismatch is infinitely far', () => {
    assert.equal(hammingDistance('ff', 'ffff'), Number.POSITIVE_INFINITY)
    assert.equal(isDuplicateContent('ff', 'ffff'), false)
  })

  it('threshold boundary at 10 bits', () => {
    // 0x3ff = 10 bits set, 0x7ff = 11 bits.
    assert.equal(isDuplicateContent('00000000000003ff', '0000000000000000'), true)
    assert.equal(isDuplicateContent('00000000000007ff', '0000000000000000'), false)
  })
})

describe('majorityHash', () => {
  it('per-bit majority vote', () => {
    assert.equal(majorityHash(['ff', 'f0', '0f']), 'ff')
    assert.equal(majorityHash(['f0', 'f0', '0f']), 'f0')
  })

  it('single hash passes through, empty/mismatched give null', () => {
    assert.equal(majorityHash(['abcd']), 'abcd')
    assert.equal(majorityHash([]), null)
    assert.equal(majorityHash(['ff', 'ffff']), null)
  })

  it('ties resolve to 0', () => {
    assert.equal(majorityHash(['ff', '00']), '00')
  })
})
