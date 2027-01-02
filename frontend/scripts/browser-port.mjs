import { randomInt } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'

// Windows may assign Chrome-blocked ports (e.g. 6665) when listening on port 0.
// Bind before reporting success and retry only collisions or reserved ranges.
export async function listenBrowser(server) {
    for (let attempt = 0; attempt < 20; attempt++) {
        try {
            server.listen(randomInt(20000, 60000), '127.0.0.1')
            await once(server, 'listening')
            return String(server.address().port)
        } catch (error) {
            if (!['EADDRINUSE', 'EACCES'].includes(error.code)) throw error
        }
    }
    throw Error('No available loopback browser port')
}

export async function port(exclude) {
    const probe = createServer()
    let number
    do {
        number = await listenBrowser(probe)
        probe.close()
        await once(probe, 'close')
    } while (number === exclude)
    return number
}
