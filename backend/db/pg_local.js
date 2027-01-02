// Locate and manage an isolated portable PostgreSQL 17 instance for local lab & tests.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

function findBin(name) {
    const exe = process.platform === 'win32' ? `${name}.exe` : name
    const portableDir = process.env.PG_BIN_DIR
        || (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Gridium', 'pgsql', 'bin') : '')
    if (portableDir) {
        const candidate = path.join(portableDir, exe)
        if (fs.existsSync(candidate)) return candidate
    }
    const pathDirs = (process.env.PATH || '').split(path.delimiter)
    for (const dir of pathDirs) {
        if (!dir) continue
        const candidate = path.join(dir, exe)
        if (fs.existsSync(candidate)) return candidate
    }
    return null
}

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer()
        srv.once('error', reject)
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address()
            srv.close(() => resolve(addr.port))
        })
    })
}

async function startTempPostgres({ dbName = 'gridium_test', password = null } = {}) {
    const initdb = findBin('initdb')
    const pgCtl = findBin('pg_ctl')
    const psql = findBin('psql')
    const pgDump = findBin('pg_dump')
    const pgRestore = findBin('pg_restore')
    const createdb = findBin('createdb')
    if (!initdb || !pgCtl || !psql || !pgDump || !pgRestore || !createdb) {
        throw new Error('PostgreSQL binaries (initdb, pg_ctl, psql, pg_dump, pg_restore, createdb) not found. Set PG_BIN_DIR or install portable PostgreSQL.')
    }

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gridium-pg-'))
    const dataDir = path.join(tmpRoot, 'data')
    const logFile = path.join(tmpRoot, 'pg.log')
    const port = await getFreePort()
    const env = { ...process.env, LC_ALL: 'C' }

    const pwFile = path.join(tmpRoot, 'init-password')
    const auth = password ? ['-A', 'scram-sha-256', '--pwfile', pwFile] : ['-A', 'trust']
    if (password) fs.writeFileSync(pwFile, password + '\n', { mode: 0o600, flag: 'wx' })
    try {
        execFileSync(initdb, [
            '-D', dataDir, '-U', 'postgres', ...auth,
            '--encoding=UTF8', '--no-locale',
        ], { stdio: 'pipe', env })
    } finally {
        if (password) fs.unlinkSync(pwFile)
    }
    if (password) env.PGPASSWORD = password

    const unixSock = process.platform === 'win32' ? '' : ` -k ${tmpRoot}`
    const opts = `-p ${port} -h 127.0.0.1${unixSock} -c max_connections=50`
    // Use stdio: 'ignore' so background postgres daemon does not hold Node pipe handles open on Windows.
    execFileSync(pgCtl, ['-D', dataDir, '-l', logFile, '-o', opts, '-w', 'start'], { stdio: 'ignore', env })
    execFileSync(createdb, ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', dbName], { stdio: 'ignore', env })

    const login = password ? 'postgres:' + encodeURIComponent(password) : 'postgres'
    const urlFor = name => `postgresql://${login}@127.0.0.1:${port}/${name}`
    const connectionString = urlFor(dbName)

    function createDatabase(name) {
        execFileSync(createdb, ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', name], { stdio: 'pipe', env })
        return urlFor(name)
    }

    function dumpCustom(name, outFile) {
        execFileSync(pgDump, ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-Fc', '-f', outFile, name], { stdio: 'pipe', env })
    }

    function restoreCustom(name, dumpFile) {
        execFileSync(pgRestore, ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', name, '--no-owner', '--no-acl', '--exit-on-error', dumpFile], { stdio: 'pipe', env })
    }

    function suspend() {
        execFileSync(pgCtl, ['-D', dataDir, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore', env })
    }

    function resume() {
        execFileSync(pgCtl, ['-D', dataDir, '-l', logFile, '-o', opts, '-w', 'start'], { stdio: 'ignore', env })
    }

    function stop() {
        try {
            execFileSync(pgCtl, ['-D', dataDir, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore', env })
        } catch {
            // Best-effort cleanup.
        }
        try {
            fs.rmSync(tmpRoot, { recursive: true, force: true })
        } catch {
            // Ignore locked temp files on Windows teardown.
        }
    }

    return {
        port,
        dbName,
        tmpRoot,
        dataDir,
        logFile,
        connectionString,
        urlFor,
        createDatabase,
        dumpCustom,
        restoreCustom, suspend, resume,
        stop,
    }
}

module.exports = { findBin, startTempPostgres }
