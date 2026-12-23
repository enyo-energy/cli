import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {CLIError} from '../utils/error-handler.js';
import {registryRequest} from '../utils/registry-api.js';
import {
    buildKeyCosignature,
    buildKeyRequest,
    generateSigningKey,
    jwkThumbprint,
    loadSigner,
    Signer
} from '../utils/code-signing.js';
import {certifiedKeys, listLocalKeys, type LocalKey, signingKeyDirectory, storeCertificate, writePrivateKey} from '../utils/signing-keys.js';
import {DEFAULT_REGISTRY_URL} from '../constants/defaults.js';
import type {DeveloperKeyRequestResponse, KeysCommandOptions, SigningKeysResponse} from '../types/code-signing.js';

const KEY_NAME = /^[A-Za-z0-9._-]{1,64}$/;

const connection = (options: KeysCommandOptions): {apiKey: string; registry: string} => {
    if (!options.apiKey) {
        throw new CLIError('API key is required. Use --api-key <apiKey> to provide it.');
    }
    return {apiKey: options.apiKey, registry: options.registry || DEFAULT_REGISTRY_URL};
};

const fetchOverview = (registry: string, apiKey: string): Promise<SigningKeysResponse> =>
    registryRequest<SigningKeysResponse>(
        `${registry}/api/package-registry/signing-keys`,
        apiKey,
        {method: 'GET'},
        'Reading the signing keys'
    );

const fetchRequest = (registry: string, apiKey: string, requestId: string): Promise<DeveloperKeyRequestResponse> =>
    registryRequest<DeveloperKeyRequestResponse>(
        `${registry}/api/package-registry/signing-keys/requests/${encodeURIComponent(requestId)}`,
        apiKey,
        {method: 'GET'},
        'Reading the key request'
    );

/**
 * `enyo keys create`: generate a P-256 key locally and ask enyo to certify it.
 * Only the public key leaves the machine, inside a request signed by the new
 * key. When the org already has a certified key here, that key co-signs.
 */
export const keysCreateCommand = async (options: KeysCommandOptions): Promise<void> => {
    const {apiKey, registry} = connection(options);
    if (!options.name || !KEY_NAME.test(options.name)) {
        throw new CLIError('A key name is required: --name <label>, letters, digits, ".", "_" and "-" only (e.g. "ci").');
    }

    const {orgId, orgName} = await fetchOverview(registry, apiKey);
    const directory = signingKeyDirectory(registry);
    const keyPath = path.resolve(options.key ?? path.join(directory, `${options.name}.key.pem`));
    const cosigner = findCosigner(directory, orgId);

    const {privateKey} = generateSigningKey();
    writePrivateKey(keyPath, privateKey.export({type: 'pkcs8', format: 'pem'}) as string);

    const thumbprint = jwkThumbprint(privateKey);
    const iat = Math.floor(Date.now() / 1000);
    const request = buildKeyRequest(privateKey, {orgId, name: options.name, iat});
    const coSignature = cosigner ? buildKeyCosignature(cosigner, {orgId, newKeyThumbprint: thumbprint, iat}) : undefined;

    let response: DeveloperKeyRequestResponse;
    try {
        response = await registryRequest<DeveloperKeyRequestResponse>(
            `${registry}/api/package-registry/signing-keys/requests`,
            apiKey,
            {method: 'POST', body: {request, ...(coSignature ? {coSignature} : {})}},
            'Requesting the certificate'
        );
    } catch (error) {
        // Without a request the key can never be certified; free the name for a retry.
        fs.rmSync(keyPath, {force: true});
        throw error;
    }

    console.log(`🔑 New signing key "${options.name}" for ${orgName} (${orgId})`);
    console.log(`   Key:         ${keyPath}`);
    console.log(`   Fingerprint: ${thumbprint}`);
    console.log(`   Request:     ${response.id} (${response.status})`);
    if (response.firstKey) {
        console.log('');
        console.log('   This is the first key of your org. enyo confirms it out of band: an operator');
        console.log('   contacts your org and compares the fingerprint above. Keep it at hand.');
    } else if (cosigner) {
        console.log(`   Co-signed by your existing key ${path.basename(cosigner.keyPath)}, so no extra check is needed.`);
    }
    console.log('');
    console.log('   Once enyo has issued the certificate, `enyo keys list` stores it next to the key,');
    console.log('   and `enyo release` signs with it. Back up the key file; enyo never sees it.');
};

/** A local key of the org with a valid certificate, to vouch for a new key. */
const findCosigner = (directory: string, orgId: string): Signer | undefined => {
    for (const key of certifiedKeys(directory)) {
        try {
            const signer = loadSigner(key);
            if (signer.orgId === orgId) {
                return signer;
            }
        } catch {
            // A key that cannot sign (no chain, other org) simply does not co-sign.
        }
    }
    return undefined;
};

/**
 * `enyo keys list`: the org's keys and requests, and every issued certificate
 * of a local key stored next to it.
 */
export const keysListCommand = async (options: KeysCommandOptions): Promise<void> => {
    const {apiKey, registry} = connection(options);
    const overview = await fetchOverview(registry, apiKey);
    const directory = signingKeyDirectory(registry);
    const localKeys = listLocalKeys(directory);
    const localByThumbprint = new Map(localKeys.map((key) => [key.thumbprint, key]));

    console.log(`🔑 Signing keys of ${overview.orgName} (${overview.orgId})`);
    if (overview.keys.length === 0) {
        console.log('   No certified keys yet.');
    }
    for (const key of overview.keys) {
        const local = localByThumbprint.has(key.keyThumbprint) ? ', local' : '';
        console.log(`   • ${key.name} [${key.status}${local}] ${key.keyThumbprint} — valid until ${key.notAfter} (id ${key.id})`);
    }

    const open = overview.requests.filter((request) => request.status !== 'issued');
    if (open.length > 0) {
        console.log('\n📝 Requests');
        for (const request of open) {
            const reason = request.reason ? ` — ${request.reason}` : '';
            console.log(`   • ${request.name} [${request.status}] ${request.keyThumbprint} (id ${request.id})${reason}`);
        }
    }

    await storeIssuedCertificates(registry, apiKey, overview.requests, localByThumbprint);

    // Read again: the loop above may just have stored certificates.
    const afterwards = listLocalKeys(directory);
    console.log(`\n📁 Local keys in ${directory}${afterwards.length === 0 ? ': none' : ''}`);
    for (const key of afterwards) {
        console.log(`   • ${path.basename(key.keyPath)} ${key.thumbprint}${key.hasCertificate ? ' (certified)' : ''}`);
    }
};

/** Stores the certificate of every issued request whose key is local and has none yet; returns how many. */
const storeIssuedCertificates = async (
    registry: string,
    apiKey: string,
    requests: DeveloperKeyRequestResponse[],
    localByThumbprint: Map<string, LocalKey>,
): Promise<number> => {
    let stored = 0;
    for (const request of requests) {
        const local = localByThumbprint.get(request.keyThumbprint);
        if (request.status !== 'issued' || !local || local.hasCertificate) {
            continue;
        }
        const issued = request.certificatePem ? request : await fetchRequest(registry, apiKey, request.id);
        saveIssuedCertificate(issued, local.keyPath);
        stored++;
    }
    return stored;
};

/**
 * `enyo keys fetch [requestId]`: store the certificate of one request next to
 * its key — without an id, every issued certificate of a local key.
 */
export const keysFetchCommand = async (requestId: string | undefined, options: KeysCommandOptions): Promise<void> => {
    const {apiKey, registry} = connection(options);
    if (!requestId) {
        const overview = await fetchOverview(registry, apiKey);
        const localKeys = listLocalKeys(signingKeyDirectory(registry));
        const stored = await storeIssuedCertificates(
            registry,
            apiKey,
            overview.requests,
            new Map(localKeys.map((key) => [key.thumbprint, key])),
        );
        if (stored === 0) {
            const waiting = overview.requests.filter((request) => request.status === 'pending').length;
            console.log(
                waiting > 0
                    ? `📝 Nothing new: ${waiting} request(s) still wait for enyo.`
                    : '✅ Nothing new: every local key that was issued has its certificate.'
            );
        }
        return;
    }
    const request = await fetchRequest(registry, apiKey, requestId);
    if (request.status !== 'issued') {
        const reason = request.reason ? `: ${request.reason}` : '';
        console.log(`📝 Request ${request.id} for "${request.name}" is ${request.status}${reason}.`);
        return;
    }

    const keyPath = options.key
        ? path.resolve(options.key)
        : listLocalKeys(signingKeyDirectory(registry)).find((key) => key.thumbprint === request.keyThumbprint)?.keyPath;
    if (!keyPath) {
        throw new CLIError(
            `No local key with fingerprint ${request.keyThumbprint} in ${signingKeyDirectory(registry)}. Point to it with --key <path>.`
        );
    }
    const thumbprint = jwkThumbprint(crypto.createPrivateKey(fs.readFileSync(keyPath, 'utf8')));
    if (thumbprint !== request.keyThumbprint) {
        throw new CLIError(`${keyPath} has fingerprint ${thumbprint}, but request ${request.id} is for ${request.keyThumbprint}.`);
    }
    saveIssuedCertificate(request, keyPath);
};

const saveIssuedCertificate = (request: DeveloperKeyRequestResponse, keyPath: string): void => {
    if (!request.certificatePem || !request.chainPem) {
        throw new CLIError(`Request ${request.id} is issued, but the registry sent no certificate.`);
    }
    const {certPath} = storeCertificate(keyPath, request.certificatePem, request.chainPem);
    console.log(`📥 Certificate for "${request.name}" stored at ${certPath}`);
};

/**
 * `enyo keys export <name>`: key, certificate and chain of a local key as one
 * PEM on stdout — the value of the CI secret `ENYO_SIGNING_KEY`, e.g.
 * `enyo keys export ci | gh secret set ENYO_SIGNING_KEY`.
 */
export const keysExportCommand = (name: string, options: {registry?: string}): void => {
    const directory = signingKeyDirectory(options.registry || DEFAULT_REGISTRY_URL);
    const key = listLocalKeys(directory).find((candidate) => path.basename(candidate.keyPath) === `${name}.key.pem`);
    if (!key) {
        throw new CLIError(`No local key "${name}" in ${directory}.`);
    }
    // Fails here, not in CI, when the certificate is missing, expired or for another key.
    loadSigner(key);
    const pem = [key.keyPath, key.certPath, key.chainPath]
        .map((file) => fs.readFileSync(file, 'utf8').trim())
        .join('\n');
    process.stdout.write(`${pem}\n`);
    console.error(`🔐 Exported "${name}" with its private key — store it only as a secret, then delete it here.`);
};

/** `enyo keys revoke <id>`: revoke a certified key; only releases it signed are affected. */
export const keysRevokeCommand = async (keyId: string, options: KeysCommandOptions): Promise<void> => {
    const {apiKey, registry} = connection(options);
    if (!options.reason) {
        throw new CLIError('A reason is required: --reason <text>.');
    }
    await registryRequest<void>(
        `${registry}/api/package-registry/signing-keys/${encodeURIComponent(keyId)}/revoke`,
        apiKey,
        {method: 'POST', body: {reason: options.reason}},
        'Revoking the key'
    );
    console.log(`🗑️ Key ${keyId} revoked.`);
};
