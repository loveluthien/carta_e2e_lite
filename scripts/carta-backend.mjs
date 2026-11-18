import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
);
dotenv.config({ path: path.join(projectRoot, 'setting.env') });

const cartaPort = Number.parseInt(process.env.CARTA_PORT ?? '3102', 10);
if (!Number.isInteger(cartaPort) || cartaPort < 1 || cartaPort > 65535) {
    throw new Error(`Invalid CARTA_PORT: ${process.env.CARTA_PORT}`);
}

const backendDirectory = process.env.backend_dir;
const frontendDirectory = process.env.frontend_dir;
const fixtureDirectory = path.join(projectRoot, 'test_data');
if (!backendDirectory || !frontendDirectory) {
    throw new Error(
        'Set backend_dir and frontend_dir in setting.env before starting CARTA',
    );
}

const cartaUrl = `http://localhost:${cartaPort}`;
const backendExecutable = path.join(backendDirectory, 'carta_backend');
const backendLogPath = path.join(projectRoot, 'backend.log');
const backendArguments = [
    fixtureDirectory,
    '--top_level_folder',
    process.env.CARTA_TOP_LEVEL_FOLDER ?? path.resolve(projectRoot, '../..'),
    '--frontend_folder',
    frontendDirectory,
    '--no_browser',
    '--port',
    String(cartaPort),
    '--debug_no_auth',
    '--omp_threads',
    '8',
    // For example CARTA_BACKEND_EXTRA_ARGS="--verbosity 5 --log_protocol_messages".
    ...(process.env.CARTA_BACKEND_EXTRA_ARGS ?? '')
        .split(/\s+/)
        .filter(Boolean),
];
// The backend runs under a supervisor that starts it again when it crashes. Set
// CARTA_BACKEND_SUPERVISE=0 to run the backend directly.
const supervise = process.env.CARTA_BACKEND_SUPERVISE !== '0';
const supervisorScript = path.join(
    projectRoot,
    'scripts',
    'supervise-backend.mjs',
);
const backendCommand = supervise ? process.execPath : backendExecutable;
const backendCommandArguments = supervise
    ? [supervisorScript, backendExecutable, ...backendArguments]
    : backendArguments;
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const cartaBackendServer = {
    command: `${[backendCommand, ...backendCommandArguments].map(quote).join(' ')} > ${quote(backendLogPath)} 2>&1`,
    url: `${cartaUrl}/`,
    reuseExistingServer: true,
    stdout: 'pipe',
    stderr: 'pipe',
};

export {
    backendArguments,
    backendCommand,
    backendCommandArguments,
    backendExecutable,
    backendLogPath,
    cartaBackendServer,
    cartaPort,
    cartaUrl,
};
