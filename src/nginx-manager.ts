import fs from 'fs/promises'
import { existsSync } from 'fs'
import { exec } from 'child_process'
import { promisify } from 'util'
import path from 'node:path'
import { isIP } from 'node:net'
import { renderPending, renderActive } from '../nginx-template'
import { config, log } from './config'

const execAsync = promisify(exec)

// Each whitelist entry is written verbatim into `allow <entry>;` in an nginx
// config, so it must be a plain IP or CIDR — otherwise an attacker-controlled
// string could inject arbitrary nginx directives.
function isValidIpOrCidr(entry: string): boolean {
    const [addr, prefix] = entry.split('/')
    const family = isIP(addr)
    if (family === 0) return false
    if (prefix === undefined) return true
    if (!/^\d{1,3}$/.test(prefix)) return false
    const bits = Number(prefix)
    return family === 4 ? bits <= 32 : bits <= 128
}

export async function writeNginxConfig(domain: string, mode: 'pending' | 'active'): Promise<void> {
    if (config.sandboxMode) {
        log(`[SANDBOX] would write nginx config [${mode}] for ${domain}`)
        return
    }

    const configPath = path.join(config.nginxSitesDir, `${domain}.conf`)
    const opts = { domain, upstream: config.upstream, certDir: config.certDir }
    const content = mode === 'active' ? renderActive(opts) : renderPending(opts)
    await fs.writeFile(configPath, content, { mode: 0o644 })
    log(`wrote nginx config [${mode}] for ${domain}`)
}

export async function removeNginxConfig(domain: string): Promise<void> {
    if (config.sandboxMode) {
        log(`[SANDBOX] would remove nginx config for ${domain}`)
        return
    }

    const configPath = path.join(config.nginxSitesDir, `${domain}.conf`)
    try {
        await fs.unlink(configPath)
        log(`removed nginx config for ${domain}`)
    } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
}

export function nginxConfigExists(domain: string): boolean {
    const configPath = path.join(config.nginxSitesDir, `${domain}.conf`)
    return existsSync(configPath)
}

export async function writeIpWhitelistConfig(enabled: boolean, whitelist: string[]): Promise<void> {
    const invalid = whitelist.filter(ip => !isValidIpOrCidr(ip))
    if (invalid.length > 0) {
        throw new Error(`Invalid IP whitelist entries: ${invalid.join(', ')}`)
    }

    if (config.sandboxMode) {
        log(`[SANDBOX] would write IP whitelist config (enabled=${enabled}, ${whitelist.length} entries)`)
        return
    }

    let content: string
    if (!enabled) {
        content = `# chr-nginx-agent: IP WHITELIST (DISABLED)
# Generated: ${new Date().toISOString()}
# IP whitelisting is currently disabled — all IPs are permitted.
# This file is managed by Changerawr; do not edit manually.
`
    } else if (whitelist.length === 0) {
        content = `# chr-nginx-agent: IP WHITELIST (ENABLED — NO ENTRIES)
# Generated: ${new Date().toISOString()}
# IP whitelisting is enabled but no IPs are configured — all traffic is denied.
# This file is managed by Changerawr; do not edit manually.
deny all;
`
    } else {
        const allowLines = whitelist.map(ip => `allow ${ip};`).join('\n')
        content = `# chr-nginx-agent: IP WHITELIST
# Generated: ${new Date().toISOString()}
# This file is managed by Changerawr; do not edit manually.
# Include this file inside a server {} or location {} block, e.g.:
#   include ${config.ipWhitelistFile};
${allowLines}
deny all;
`
    }

    await fs.writeFile(config.ipWhitelistFile, content, { mode: 0o644 })
    log(`wrote IP whitelist config (enabled=${enabled}, ${whitelist.length} entries) → ${config.ipWhitelistFile}`)
}

export async function reloadNginx(): Promise<void> {
    if (config.sandboxMode) {
        log(`[SANDBOX] would reload nginx`)
        return
    }

    log(`reloading nginx`)
    try {
        const { stdout, stderr } = await execAsync(config.nginxReloadCmd)
        if (stdout) log(stdout.trim())
        if (stderr) log(stderr.trim())
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err)
        throw new Error(`nginx reload failed: ${message}`)
    }
}
