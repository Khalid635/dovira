import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  BYTES_PER_GB,
  budgetHoldReason,
  dayKey,
  estimateCostTaka,
  gbToBytes,
  isLocalHost,
  isPrivateIp,
  monthKey,
  nightWindowState
} from '../src/main/smart/dataCost.ts'

describe('estimateCostTaka', () => {
  it('prices bytes at the taka/GB rate (1 GB = 1e9)', () => {
    assert.equal(estimateCostTaka(BYTES_PER_GB, 50), 50)
    assert.equal(estimateCostTaka(2_500_000_000, 40), 100)
    assert.equal(estimateCostTaka(500_000_000, 30), 15)
  })

  it('returns 0 when the rate or size is off/invalid', () => {
    assert.equal(estimateCostTaka(1_000_000_000, 0), 0)
    assert.equal(estimateCostTaka(0, 50), 0)
    assert.equal(estimateCostTaka(-5, 50), 0)
    assert.equal(estimateCostTaka(Number.NaN, 50), 0)
  })
})

describe('gbToBytes', () => {
  it('converts GB settings to bytes, 0 stays off', () => {
    assert.equal(gbToBytes(5), 5_000_000_000)
    assert.equal(gbToBytes(0.5), 500_000_000)
    assert.equal(gbToBytes(0), 0)
    assert.equal(gbToBytes(-1), 0)
  })
})

describe('isPrivateIp', () => {
  it('recognizes private, loopback, link-local and CGNAT ranges', () => {
    for (const ip of [
      '10.0.0.5',
      '127.0.0.1',
      '172.16.1.1',
      '172.31.255.255',
      '192.168.0.1',
      '169.254.1.1',
      '100.64.0.1',
      '100.121.14.19',
      '0.0.0.0',
      '::1',
      'fe80::1',
      'fd12::1'
    ]) {
      assert.equal(isPrivateIp(ip), true, ip)
    }
  })

  it('rejects public addresses and non-IPs', () => {
    for (const ip of [
      '8.8.8.8',
      '1.1.1.1',
      '172.32.0.1',
      '100.128.0.1',
      'example.com',
      '999.1.1.1'
    ]) {
      assert.equal(isPrivateIp(ip), false, ip)
    }
  })
})

describe('isLocalHost', () => {
  it('matches localhost, mDNS and private IPs', () => {
    assert.equal(isLocalHost('localhost'), true)
    assert.equal(isLocalHost('my-pc.local'), true)
    assert.equal(isLocalHost('192.168.1.20'), true)
    assert.equal(isLocalHost('example.com'), false)
    assert.equal(isLocalHost(null), false)
    assert.equal(isLocalHost(''), false)
  })

  it('suffix-matches the user local-host list', () => {
    assert.equal(isLocalHost('cdn.bdix.example', ['bdix.example']), true)
    assert.equal(isLocalHost('bdix.example', ['bdix.example']), true)
    assert.equal(isLocalHost('notbdix.example', ['bdix.example']), false)
    assert.equal(isLocalHost('bdix.example.evil.com', ['bdix.example']), false)
  })
})

describe('dayKey / monthKey', () => {
  it('formats local calendar keys', () => {
    const d = new Date(2026, 11, 6, 23, 30)
    assert.equal(dayKey(d), '2026-12-06')
    assert.equal(monthKey(d), '2026-12')
  })
})

describe('nightWindowState', () => {
  const w = { start: '02:00', end: '06:00' }

  it('is inside during the window, keyed by the start day', () => {
    const s = nightWindowState(new Date(2026, 11, 6, 3, 30), w)
    assert.equal(s.inside, true)
    assert.equal(s.windowKey, '2026-12-06')
    assert.deepEqual(s.days, ['2026-12-06'])
    assert.equal(s.nextBoundaryAt, new Date(2026, 11, 6, 6, 0).getTime())
  })

  it('is outside before the window; next boundary is tonight\u2019s start', () => {
    const s = nightWindowState(new Date(2026, 11, 6, 1, 0), w)
    assert.equal(s.inside, false)
    assert.equal(s.nextBoundaryAt, new Date(2026, 11, 6, 2, 0).getTime())
  })

  it('after the window, the next window starts tomorrow', () => {
    const s = nightWindowState(new Date(2026, 11, 6, 12, 0), w)
    assert.equal(s.inside, false)
    assert.equal(s.windowKey, '2026-12-07')
    assert.equal(s.nextBoundaryAt, new Date(2026, 11, 7, 2, 0).getTime())
  })

  it('crossing-midnight windows key by the start day', () => {
    const cw = { start: '23:00', end: '05:00' }
    const afterMidnight = nightWindowState(new Date(2026, 11, 7, 1, 30), cw)
    assert.equal(afterMidnight.inside, true)
    assert.equal(afterMidnight.windowKey, '2026-12-06')
    assert.deepEqual(afterMidnight.days, ['2026-12-06', '2026-12-07'])
    const beforeMidnight = nightWindowState(new Date(2026, 11, 6, 23, 30), cw)
    assert.equal(beforeMidnight.inside, true)
    assert.equal(beforeMidnight.windowKey, '2026-12-06')
    const daytime = nightWindowState(new Date(2026, 11, 6, 12, 0), cw)
    assert.equal(daytime.inside, false)
    assert.equal(daytime.nextBoundaryAt, new Date(2026, 11, 6, 23, 0).getTime())
  })

  it('start == end means always inside', () => {
    assert.equal(
      nightWindowState(new Date(2026, 11, 6, 12, 0), { start: '02:00', end: '02:00' }).inside,
      true
    )
  })
})

describe('budgetHoldReason', () => {
  const base = {
    budgetBytes: 0,
    monthBytes: 0,
    nightEnabled: false,
    inNightWindow: false,
    nightCapBytes: 0,
    nightBytes: 0
  }

  it('open when nothing constrains', () => {
    assert.equal(budgetHoldReason(base), null)
  })

  it('window holds first, even with budget to spare', () => {
    assert.equal(
      budgetHoldReason({
        ...base,
        nightEnabled: true,
        inNightWindow: false,
        budgetBytes: 100,
        monthBytes: 999
      }),
      'outside-window'
    )
  })

  it('monthly budget holds at the limit', () => {
    assert.equal(budgetHoldReason({ ...base, budgetBytes: 100, monthBytes: 99 }), null)
    assert.equal(
      budgetHoldReason({ ...base, budgetBytes: 100, monthBytes: 100 }),
      'budget-exhausted'
    )
  })

  it('night cap holds inside the window', () => {
    assert.equal(
      budgetHoldReason({
        ...base,
        nightEnabled: true,
        inNightWindow: true,
        nightCapBytes: 50,
        nightBytes: 50
      }),
      'night-cap'
    )
    assert.equal(
      budgetHoldReason({
        ...base,
        nightEnabled: true,
        inNightWindow: true,
        nightCapBytes: 50,
        nightBytes: 49
      }),
      null
    )
  })

  it('budget beats night cap when both trip', () => {
    assert.equal(
      budgetHoldReason({
        budgetBytes: 100,
        monthBytes: 100,
        nightEnabled: true,
        inNightWindow: true,
        nightCapBytes: 50,
        nightBytes: 60
      }),
      'budget-exhausted'
    )
  })
})
