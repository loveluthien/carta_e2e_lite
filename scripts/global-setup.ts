import { request } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import {
    backendLogDirectory,
    controllerPasswordFile,
    controllerStatePath,
    controllerUsername,
    externalBackendUrl,
} from './carta-backend';

/**
 * Signs in to carta-controller and saves the Refresh-Token cookie for the
 * browsers. It also starts the user's backend here, once: workers that each
 * start one at the same time can make the controller start two.
 */
async function signInToController() {
    const api = await request.newContext({
        baseURL: externalBackendUrl,
        ignoreHTTPSErrors: process.env.CARTA_IGNORE_HTTPS_ERRORS === '1',
    });
    try {
        const password = readFileSync(controllerPasswordFile!, 'utf8').trim();
        const login = await api.post('/api/auth/login', {
            data: { username: controllerUsername, password },
        });
        if (!login.ok())
            throw new Error(
                `Controller sign-in failed: HTTP ${login.status()}`,
            );
        const headers = {
            Authorization: `Bearer ${(await login.json()).access_token}`,
        };
        const status = await api.get('/api/server/status', { headers });
        if (!(await status.json()).running) {
            const start = await api.post('/api/server/start', { headers });
            if (!start.ok() || !(await start.json()).success)
                throw new Error(
                    `Controller did not start a backend: HTTP ${start.status()}`,
                );
        }
        await api.storageState({ path: controllerStatePath });
    } finally {
        await api.dispose();
    }
}

export default async function globalSetup() {
    // Start each run with empty per-worker backend logs.
    await rm(backendLogDirectory, { recursive: true, force: true });
    if (controllerUsername) await signInToController();
}
