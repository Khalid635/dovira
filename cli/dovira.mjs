#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JS CLI, no TS types */
/**
 * DOVIRA CLI (v1.8) — drive DOVIRA from scripts via its
 * aria2-compatible JSON-RPC server.
 *
 *   dovira add <url> [--dir DIR] [--out NAME] [--wait]
 *   dovira list [--all]
 *   dovira status <gid>
 *   dovira wait <gid> [--timeout SECONDS]
 *   dovira pause|resume|remove <gid>
 *   dovira version
 *
 * Connection: --url/--token flags, else DOVIRA_RPC_URL /
 * DOVIRA_RPC_TOKEN env, else the rpc.json discovery file DOVIRA
 * writes in its user-data folder while the RPC server runs.
 * Enable the server in DOVIRA > Settings > Automation first.
 *
 * Exit codes: 0 = ok (for wait: completed), 1 = failed/cancelled/
 * RPC error, 2 = usage error / not found / wait timeout.
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const COMMANDS = ['add', 'list', 'status', 'wait', 'pause', 'resume', 'remove', 'version']

/** Parse argv (without node/script). Pure — unit-tested. */
export function parseArgs(argv) {
  const out = { command: null, args: [], flags: {}, error: null }
  const valueFlags = new Set(['--dir', '--out', '--timeout', '--url', '--token'])
  const boolFlags = new Set(['--wait', '--all', '--json'])
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      if (valueFlags.has(a)) {
        const v = argv[i + 1]
        if (v === undefined) {
          out.error = `missing value for ${a}`
          return out
        }
        out.flags[a.slice(2)] = v
        i++
      } else if (boolFlags.has(a)) {
        out.flags[a.slice(2)] = true
      } else {
        out.error = `unknown flag ${a}`
        return out
      }
    } else if (!out.command) {
      out.command = a
    } else {
      out.args.push(a)
    }
  }
  if (!out.command || !COMMANDS.includes(out.command)) {
    out.error = out.command ? `unknown command ${out.command}` : 'no command given'
  }
  return out
}

/** Candidate rpc.json locations (Electron userData per platform). */
export function discoveryCandidates(env = process.env, platform = process.platform) {
  const paths = []
  if (env.DOVIRA_RPC_FILE) paths.push(env.DOVIRA_RPC_FILE)
  if (platform === 'win32') {
    if (env.APPDATA) paths.push(join(env.APPDATA, 'DOVIRA', 'rpc.json'))
  } else if (platform === 'darwin') {
    paths.push(join(homedir(), 'Library', 'Application Support', 'DOVIRA', 'rpc.json'))
  } else {
    paths.push(join(homedir(), '.config', 'DOVIRA', 'rpc.json'))
  }
  return paths
}

/** Resolve {url, token} from flags/env/discovery file. Pure-ish (fs read injectable). */
export function resolveConnection(flags, env = process.env, readFile = readFileSync) {
  let url = flags.url || env.DOVIRA_RPC_URL || null
  let token = flags.token || env.DOVIRA_RPC_TOKEN || null
  if (!url || !token) {
    for (const p of discoveryCandidates(env)) {
      try {
        if (!existsSync(p)) continue
        const data = JSON.parse(readFile(p, 'utf8'))
        if (!url && data.port) url = `http://127.0.0.1:${data.port}/jsonrpc`
        if (!token && data.token) token = data.token
        if (url && token) break
      } catch {
        // Unreadable discovery file — try the next candidate.
      }
    }
  }
  return { url, token }
}

export function formatBytes(n) {
  const v = Number(n) || 0
  if (v < 1024) return `${v} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let x = v / 1024
  let u = 0
  while (x >= 1024 && u < units.length - 1) {
    x /= 1024
    u++
  }
  return `${x.toFixed(x >= 100 ? 0 : 1)} ${units[u]}`
}

/** One-line status for list/status output. Pure — unit-tested. */
export function formatStatusLine(s) {
  const total = Number(s.totalLength) || 0
  const done = Number(s.completedLength) || 0
  const pct = total > 0 ? ` ${Math.floor((done / total) * 100)}%` : ''
  const name = s.files?.[0]?.path ? s.files[0].path.split(/[\\/]/).pop() : s.gid
  return `${s.gid}  ${s.status}${pct}  ${formatBytes(done)}/${formatBytes(total)}  ${name}`
}

let rpcId = 0
async function rpc(conn, method, params) {
  const res = await fetch(conn.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${conn.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params })
  })
  const body = await res.json().catch(() => null)
  if (!body || body.error) {
    throw new Error(body?.error?.message ?? `RPC failed (HTTP ${res.status})`)
  }
  return body.result
}

async function waitFor(conn, gid, timeoutSec) {
  const deadline = Date.now() + timeoutSec * 1000
  for (;;) {
    const s = await rpc(conn, 'aria2.tellStatus', [gid])
    if (s.status === 'complete') return 0
    if (s.status === 'error' || s.status === 'removed') return 1
    if (Date.now() >= deadline) return 2
    await new Promise((r) => setTimeout(r, 1000))
  }
}

const USAGE = `DOVIRA CLI — drive DOVIRA via its RPC server (Settings > Automation).

  dovira add <url> [--dir DIR] [--out NAME] [--wait]
  dovira list [--all]
  dovira status <gid>
  dovira wait <gid> [--timeout SECONDS]
  dovira pause|resume|remove <gid>
  dovira version

Connection: --url/--token, DOVIRA_RPC_URL/DOVIRA_RPC_TOKEN, or the
rpc.json file DOVIRA writes while its RPC server runs.
Exit codes: 0 ok/complete, 1 failed/error, 2 usage/not-found/timeout.`

async function main() {
  const parsed = parseArgs(process.argv.slice(2))
  if (parsed.error) {
    console.error(`dovira: ${parsed.error}\n\n${USAGE}`)
    process.exit(2)
  }
  const conn = resolveConnection(parsed.flags)
  if (!conn.url || !conn.token) {
    console.error(
      'dovira: cannot find the DOVIRA RPC server. Start DOVIRA and enable ' +
        'Settings > Automation > RPC server, or pass --url/--token.'
    )
    process.exit(2)
  }
  const { command, args, flags } = parsed
  try {
    if (command === 'version') {
      const v = await rpc(conn, 'aria2.getVersion', [])
      console.log(`DOVIRA RPC ${v.version} (${(v.enabledFeatures ?? []).join(', ')})`)
      return
    }
    if (command === 'add') {
      const url = args[0]
      if (!url) {
        console.error('dovira: add needs a URL')
        process.exit(2)
      }
      const options = {}
      if (flags.dir) options.dir = flags.dir
      if (flags.out) options.out = flags.out
      const gid = await rpc(conn, 'aria2.addUri', [[url], options])
      console.log(gid)
      if (flags.wait) {
        const code = await waitFor(conn, gid, Number(flags.timeout) || 3600)
        process.exit(code)
      }
      return
    }
    if (command === 'list') {
      const active = await rpc(conn, 'aria2.tellActive', [])
      const waiting = await rpc(conn, 'aria2.tellWaiting', [0, 1000])
      const rows = [...active, ...waiting]
      if (flags.json) {
        console.log(JSON.stringify(rows, null, 2))
        return
      }
      if (rows.length === 0) console.log('No active or waiting downloads.')
      for (const s of rows) console.log(formatStatusLine(s))
      return
    }
    const gid = args[0]
    if (!gid) {
      console.error(`dovira: ${command} needs a gid`)
      process.exit(2)
    }
    if (command === 'status') {
      const s = await rpc(conn, 'aria2.tellStatus', [gid])
      console.log(flags.json ? JSON.stringify(s, null, 2) : formatStatusLine(s))
      return
    }
    if (command === 'wait') {
      const code = await waitFor(conn, gid, Number(flags.timeout) || 3600)
      if (code === 2) console.error(`dovira: timed out waiting for ${gid}`)
      process.exit(code)
    }
    const method = { pause: 'aria2.pause', resume: 'aria2.unpause', remove: 'aria2.remove' }[
      command
    ]
    await rpc(conn, method, [gid])
    console.log('OK')
  } catch (err) {
    console.error(`dovira: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}

const isMain =
  process.argv[1] &&
  import.meta.url === new URL(`file://${process.argv[1].replaceAll('\\', '/')}`).href
if (isMain) void main()
