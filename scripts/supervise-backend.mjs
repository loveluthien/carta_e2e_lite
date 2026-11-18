// Runs the CARTA backend and starts it again when it dies, so that one crash does not fail every
// later test with ERR_CONNECTION_REFUSED. The open pages of the test that was running still lose
// their session; the next page.goto() connects to the new backend.
//
// Usage: node supervise-backend.mjs <backend executable> [backend arguments...]
//
// The backend is started again when it ends by a signal that this script did not send (such as
// SIGSEGV or SIGABRT) or with an exit code that is not 0. It is not started again when it exits with
// 0, when this script is asked to stop (SIGINT, SIGTERM, SIGHUP), or when it dies too soon after it
// started too many times in a row (for example when the port is taken).
import { spawn } from 'node:child_process';

const [executable, ...args] = process.argv.slice(2);
if (!executable) {
    console.error('Usage: node supervise-backend.mjs <executable> [args...]');
    process.exit(2);
}

const maxRestarts = Number.parseInt(
    process.env.CARTA_BACKEND_MAX_RESTARTS ?? '50',
    10,
);
const restartDelayMs = 500;
// A backend that dies sooner than this after it started counts as a failed start.
const minUptimeMs = 5000;
const maxFailedStartsInARow = 3;

const log = (message) =>
    console.error(`[supervisor ${new Date().toISOString()}] ${message}`);

let child;
let stopping = false;
let restarts = 0;
let failedStartsInARow = 0;

function start() {
    const startedAt = Date.now();
    child = spawn(executable, args, { stdio: 'inherit' });
    log(`started CARTA backend, pid ${child.pid}`);
    child.once('error', (error) => {
        log(`could not start CARTA backend: ${error.message}`);
        process.exit(1);
    });
    child.once('exit', (code, signal) => {
        child = undefined;
        if (stopping) {
            process.exit(code ?? 0);
        }
        const how = signal ? `signal ${signal}` : `exit code ${code}`;
        if (!signal && code === 0) {
            log('CARTA backend exited with code 0; not restarting');
            process.exit(0);
        }
        failedStartsInARow =
            Date.now() - startedAt < minUptimeMs ? failedStartsInARow + 1 : 0;
        if (failedStartsInARow >= maxFailedStartsInARow) {
            log(
                `CARTA backend died (${how}) ${failedStartsInARow} times in a row right after it started; giving up`,
            );
            process.exit(1);
        }
        if (restarts >= maxRestarts) {
            log(
                `CARTA backend died (${how}); restart limit ${maxRestarts} reached`,
            );
            process.exit(1);
        }
        restarts += 1;
        log(
            `CARTA backend died (${how}); restarting (${restarts}/${maxRestarts})`,
        );
        setTimeout(() => {
            if (!stopping) start();
        }, restartDelayMs);
    });
}

function stop(signal) {
    stopping = true;
    if (!child) process.exit(0);
    child.kill(signal);
    // Do not leave the backend running when it does not stop.
    setTimeout(() => child?.kill('SIGKILL'), 5000).unref();
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => stop(signal));
}
// When the parent goes away without a signal, stop the backend too.
process.on('exit', () => child?.kill('SIGKILL'));

start();
