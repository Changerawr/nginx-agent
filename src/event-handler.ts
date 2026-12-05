import { AgentEvent } from './types'
import { fetchCertBundle, writeCerts, removeCerts } from './cert-manager'
import { writeNginxConfig, removeNginxConfig, reloadNginx, nginxConfigExists, writeIpWhitelistConfig } from './nginx-manager'
import { log } from './config'

// Single DNS label, dot-separated, 1-63 chars per label, no leading/trailing hyphen.
// Rejects anything containing path separators, whitespace, or nginx-config
// metacharacters (';', '{', '}', etc.), which otherwise flow unvalidated into
// filesystem paths (cert-manager, nginx-manager) and the nginx config template.
const DOMAIN_RE = /^(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))+$/

function assertValidDomain(domain: string): void {
    if (typeof domain !== 'string' || !DOMAIN_RE.test(domain)) {
        throw new Error(`Invalid domain: ${JSON.stringify(domain)}`)
    }
}

export async function handleEvent(event: AgentEvent): Promise<void> {
    const context = 'domain' in event ? event.domain : event.event
    log(`${event.event} ${context}`)

    if ('domain' in event) {
        assertValidDomain(event.domain)
    }

    switch (event.event) {
        case 'cert.issued':
        case 'cert.renewed': {
            log(`Fetching cert bundle for domain: ${event.domain}`)
            const bundle = await fetchCertBundle(event.domain)
            log(`Received bundle: domain=${bundle.domain}, expiresAt=${bundle.expiresAt}`)

            log(`Step 1: Writing certificates...`)
            await writeCerts(bundle)
            log(`Step 1: Complete`)

            log(`Step 2: Writing nginx config...`)
            await writeNginxConfig(event.domain, 'active')
            log(`Step 2: Complete`)

            log(`Step 3: Reloading nginx...`)
            await reloadNginx()
            log(`Step 3: Complete`)

            log(`All steps completed successfully for ${event.domain}`)
            break
        }

        case 'domain.added': {
            if (!nginxConfigExists(event.domain)) {
                await writeNginxConfig(event.domain, 'pending')
                await reloadNginx()
            }
            break
        }

        case 'domain.removed':
        case 'cert.revoked': {
            await removeNginxConfig(event.domain)
            await removeCerts(event.domain)
            await reloadNginx()
            break
        }

        case 'ip_whitelist.updated': {
            await writeIpWhitelistConfig(event.enabled, event.whitelist)
            await reloadNginx()
            break
        }
    }
}
