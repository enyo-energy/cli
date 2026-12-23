import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {generateSigningKey, jwkThumbprint} from '../utils/code-signing.js';
import {signingKeyDirectory, writePrivateKey} from '../utils/signing-keys.js';
import {keysFetchCommand} from './keys.js';

/** A registry that answers the signing-key overview with the given requests. */
const withRegistry = async (requests: unknown[], run: (registry: string, home: string) => Promise<void>) => {
    const server = http.createServer((request, response) => {
        if (request.url === '/api/package-registry/signing-keys') {
            response.writeHead(200, {'Content-Type': 'application/json'});
            response.end(JSON.stringify({orgId: 'org-1', orgName: 'Acme', keys: [], requests}));
            return;
        }
        response.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'enyo-keys-'));
    const previousHome = process.env.HOME;
    process.env.HOME = home;
    try {
        await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, home);
    } finally {
        process.env.HOME = previousHome;
        server.close();
        fs.rmSync(home, {recursive: true, force: true});
    }
};

test('keys fetch without a request id stores every issued certificate of a local key', async () => {
    const {privateKey} = generateSigningKey();
    const thumbprint = jwkThumbprint(privateKey);
    const issued = {
        id: 'req-1',
        name: 'laptop',
        status: 'issued',
        keyThumbprint: thumbprint,
        certificatePem: 'CERT',
        chainPem: 'CHAIN',
    };
    const notLocal = {...issued, id: 'req-2', keyThumbprint: 'someone-else'};

    await withRegistry([issued, notLocal], async (registry, home) => {
        const directory = signingKeyDirectory(registry, home);
        writePrivateKey(path.join(directory, 'laptop.key.pem'), privateKey.export({format: 'pem', type: 'pkcs8'}).toString());

        await keysFetchCommand(undefined, {apiKey: 'key', registry});

        assert.equal(fs.readFileSync(path.join(directory, 'laptop.cert.pem'), 'utf8'), 'CERT');
        assert.equal(fs.readFileSync(path.join(directory, 'laptop.chain.pem'), 'utf8'), 'CHAIN');
    });
});
