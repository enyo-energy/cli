import {test, describe, before, after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto, {KeyObject, X509Certificate} from 'crypto';
import {execFileSync} from 'child_process';
import {CLIError} from './error-handler.js';
import {
    buildKeyCosignature,
    buildKeyRequest,
    buildReleaseManifest,
    generateSigningKey,
    jwkThumbprint,
    loadSigner,
    signerFromBundle,
    signReleaseManifest
} from './code-signing.js';
import {certificatePaths, resolveSigningKey, signingKeyDirectory, writePrivateKey} from './signing-keys.js';
import {hashFile} from './checksum.js';
import {buildBundle, resolveReleaseSigner, signRelease} from '../commands/release.js';

/**
 * A small PKI like enyo's: root → developer CA → developer org certificate.
 * Node cannot issue certificates, so `openssl` does, like `tar` elsewhere.
 */
let workDir: string;
const ORG_ID = 'org-123';

const openssl = (...args: string[]): void => {
    execFileSync('openssl', args, {cwd: workDir, stdio: 'pipe'});
};

const writeKey = (name: string): KeyObject => {
    const {privateKey} = generateSigningKey();
    fs.writeFileSync(path.join(workDir, `${name}.key.pem`), privateKey.export({type: 'pkcs8', format: 'pem'}) as string);
    return privateKey;
};

/** Issue `<name>.cert.pem` for `<name>.key.pem`, signed by `issuer` (self-signed without one). */
const issue = (name: string, extensions: string, issuer?: string): void => {
    fs.writeFileSync(path.join(workDir, `${name}.ext`), extensions);
    openssl('req', '-new', '-key', `${name}.key.pem`, '-subj', `/CN=${name}`, '-out', `${name}.csr`);
    openssl(
        'x509', '-req', '-in', `${name}.csr`, '-days', '30', '-sha256',
        '-extfile', `${name}.ext`, '-out', `${name}.cert.pem`,
        ...(issuer
            ? ['-CA', `${issuer}.cert.pem`, '-CAkey', `${issuer}.key.pem`, '-CAcreateserial']
            : ['-key', `${name}.key.pem`])
    );
};

const pem = (name: string): string => fs.readFileSync(path.join(workDir, `${name}.cert.pem`), 'utf8');

/** A developer org key with certificate and chain (developer CA + root), named `<name>`. */
const certifiedOrgKey = (name: string, orgId: string = ORG_ID): string => {
    writeKey(name);
    issue(name, `basicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nsubjectAltName=URI:urn:enyo:developer-org:${orgId}\n`, 'devca');
    fs.writeFileSync(path.join(workDir, `${name}.chain.pem`), pem('devca') + pem('root'));
    return path.join(workDir, `${name}.key.pem`);
};

const decodeJws = (jws: string): {header: Record<string, any>; payload: any; signingInput: string; signature: Buffer} => {
    const [header, payload, signature] = jws.split('.');
    return {
        header: JSON.parse(Buffer.from(header, 'base64url').toString('utf8')),
        payload: JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')),
        signingInput: `${header}.${payload}`,
        signature: Buffer.from(signature, 'base64url')
    };
};

const verifyEs256 = (jws: string, key: KeyObject): boolean => {
    const {signingInput, signature} = decodeJws(jws);
    return crypto.verify('sha256', Buffer.from(signingInput), {key, dsaEncoding: 'ieee-p1363'}, signature);
};

const signerPaths = (keyPath: string) => ({keyPath, ...certificatePaths(keyPath)});

before(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enyo-code-signing-test-'));
    writeKey('root');
    issue('root', 'basicConstraints=critical,CA:TRUE,pathlen:1\nkeyUsage=keyCertSign\n');
    writeKey('devca');
    issue('devca', 'basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=keyCertSign\n', 'root');
});

after(() => {
    fs.rmSync(workDir, {recursive: true, force: true});
});

describe('key requests', () => {
    test('the request carries the new key as jwk and is signed by it', () => {
        const {privateKey, publicKey} = generateSigningKey();
        const jws = buildKeyRequest(privateKey, {orgId: ORG_ID, name: 'ci', iat: 1700000000});
        const {header, payload} = decodeJws(jws);

        assert.equal(header.alg, 'ES256');
        assert.equal(header.typ, 'enyo-developer-key-request');
        assert.deepEqual(Object.keys(header.jwk).sort(), ['crv', 'kty', 'x', 'y']);
        assert.deepEqual(payload, {orgId: ORG_ID, name: 'ci', iat: 1700000000});
        assert.ok(verifyEs256(jws, crypto.createPublicKey({key: header.jwk, format: 'jwk'})));
        assert.ok(verifyEs256(jws, publicKey));
    });

    test('the thumbprint follows RFC 7638', () => {
        // RFC 7638 needs the members crv, kty, x, y in this order without whitespace.
        const {privateKey} = generateSigningKey();
        const jwk = crypto.createPublicKey(privateKey).export({format: 'jwk'});
        const expected = crypto.createHash('sha256')
            .update(`{"crv":"P-256","kty":"EC","x":"${jwk.x}","y":"${jwk.y}"}`)
            .digest('base64url');
        assert.equal(jwkThumbprint(privateKey), expected);
    });

    test('the co-signature is made by the existing org key and names the new key', () => {
        const existing = loadSigner(signerPaths(certifiedOrgKey('existing')));
        const {privateKey: newKey} = generateSigningKey();
        const thumbprint = jwkThumbprint(newKey);

        const jws = buildKeyCosignature(existing, {orgId: ORG_ID, newKeyThumbprint: thumbprint, iat: 1700000000});
        const {header, payload} = decodeJws(jws);

        assert.equal(header.typ, 'enyo-developer-key-cosign');
        assert.equal(header.x5c.length, 2);
        const [leaf, issuer] = header.x5c.map((der: string) => new X509Certificate(Buffer.from(der, 'base64')));
        assert.ok(leaf.verify(issuer.publicKey));
        assert.equal(issuer.subject, new X509Certificate(pem('devca')).subject);
        assert.deepEqual(payload, {orgId: ORG_ID, newKeyThumbprint: thumbprint, iat: 1700000000});
        assert.ok(verifyEs256(jws, leaf.publicKey));
    });
});

/** Key, certificate and chain in one PEM — what `enyo keys export` prints. */
const bundleOf = (keyPath: string): string => {
    const paths = certificatePaths(keyPath);
    return [keyPath, paths.certPath, paths.chainPath].map((file) => fs.readFileSync(file, 'utf8').trim()).join('\n');
};

describe('signing bundle (CI secret)', () => {
    test('signs from one PEM with key, certificate and chain', () => {
        const signer = signerFromBundle(bundleOf(certifiedOrgKey('bundled')), 'ENYO_SIGNING_KEY');
        assert.equal(signer.orgId, ORG_ID);
        assert.equal(signer.issuer.subject, new X509Certificate(pem('devca')).subject);
    });

    test('refuses a bundle whose certificate belongs to another key', () => {
        const mine = certifiedOrgKey('bundle-mine');
        const other = certifiedOrgKey('bundle-other');
        const mixed = [fs.readFileSync(mine, 'utf8'), ...bundleOf(other).split(/(?=-----BEGIN CERTIFICATE-----)/).slice(1)].join('\n');
        assert.throws(() => signerFromBundle(mixed, 'ENYO_SIGNING_KEY'), (error: unknown) =>
            error instanceof CLIError && /no certificate for its key/.test(error.message));
    });

    test('enyo release takes the bundle from ENYO_SIGNING_KEY, or a bundle file from --signing-key', () => {
        const keyPath = certifiedOrgKey('ci');
        const fromEnv = resolveReleaseSigner({}, 'https://api.example', {ENYO_SIGNING_KEY: bundleOf(keyPath)});
        assert.equal(fromEnv?.orgId, ORG_ID);

        const bundleFile = path.join(workDir, 'ci.bundle.pem');
        fs.writeFileSync(bundleFile, bundleOf(keyPath));
        assert.equal(resolveReleaseSigner({signingKey: bundleFile}, 'https://api.example', {})?.orgId, ORG_ID);

        assert.equal(resolveReleaseSigner({sign: false}, 'https://api.example', {ENYO_SIGNING_KEY: bundleOf(keyPath)}), undefined);
    });
});

describe('loadSigner', () => {
    test('reads the org id from the certificate and picks the issuer, not the root', () => {
        const signer = loadSigner(signerPaths(certifiedOrgKey('valid')));
        assert.equal(signer.orgId, ORG_ID);
        assert.equal(signer.issuer.subject, new X509Certificate(pem('devca')).subject);
    });

    test('refuses an expired certificate', () => {
        const paths = signerPaths(certifiedOrgKey('expiring'));
        const later = new Date(Date.now() + 60 * 24 * 3600 * 1000);
        assert.throws(() => loadSigner(paths, later), (error: unknown) =>
            error instanceof CLIError && /not valid now/.test(error.message));
    });

    test('refuses a certificate of another key', () => {
        const paths = signerPaths(certifiedOrgKey('mine'));
        const other = certifiedOrgKey('other');
        assert.throws(() => loadSigner({...paths, keyPath: other}), (error: unknown) =>
            error instanceof CLIError && /does not belong to the key/.test(error.message));
    });

    test('refuses a key without certificate', () => {
        const keyPath = path.join(workDir, 'uncertified.key.pem');
        writeKey('uncertified');
        assert.throws(() => loadSigner(signerPaths(keyPath)), (error: unknown) =>
            error instanceof CLIError && /Certificate not found/.test(error.message));
    });
});

describe('release manifest and signature', () => {
    let projectDir: string;
    let bundlePath: string;
    const longPath = `dist/${'nested-directory/'.repeat(8)}module.js`;
    const cwd = process.cwd();

    before(() => {
        projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enyo-release-sign-test-'));
        const write = (relative: string, contents: string): void => {
            fs.mkdirSync(path.join(projectDir, path.dirname(relative)), {recursive: true});
            fs.writeFileSync(path.join(projectDir, relative), contents);
        };
        write('dist/index.js', 'console.log("app")');
        write('dist/assets/logo.svg', '<svg/>');
        write('dist/empty.txt', '');
        write(longPath, 'export {}');
        process.chdir(projectDir);
        bundlePath = buildBundle([]);
    });

    after(() => {
        process.chdir(cwd);
        fs.rmSync(projectDir, {recursive: true, force: true});
    });

    const sha256 = (contents: string): string => crypto.createHash('sha256').update(contents).digest('hex');

    test('hashes every regular file of the real bundle by its tar path', async () => {
        const manifest = await buildReleaseManifest({
            bundlePath, packageName: 'my-app', orgId: ORG_ID, versionNumber: 7, channel: 'production'
        });

        assert.equal(manifest.typ, 'enyo-app-release');
        assert.equal(manifest.packageName, 'my-app');
        assert.equal(manifest.orgId, ORG_ID);
        assert.equal(manifest.versionNumber, 7);
        assert.equal(manifest.channel, 'production');
        assert.equal(manifest.bundleSha256, await hashFile(bundlePath));
        assert.deepEqual(manifest.files, {
            'dist/index.js': sha256('console.log("app")'),
            'dist/assets/logo.svg': sha256('<svg/>'),
            'dist/empty.txt': sha256(''),
            [longPath]: sha256('export {}')
        });
    });

    test('the release signature verifies against the org certificate and carries the manifest', async () => {
        const signer = loadSigner(signerPaths(certifiedOrgKey('release')));
        const jws = await signRelease(bundlePath, 'my-app', 7, 'production', signer);
        const {header, payload} = decodeJws(jws);

        assert.equal(header.alg, 'ES256');
        assert.equal(header.typ, 'enyo-release-signature');
        const [leaf, issuer] = header.x5c.map((der: string) => new X509Certificate(Buffer.from(der, 'base64')));
        assert.ok(leaf.verify(issuer.publicKey));
        assert.ok(issuer.verify(new X509Certificate(pem('root')).publicKey));
        assert.ok(verifyEs256(jws, leaf.publicKey));
        assert.equal(payload.orgId, ORG_ID);
        assert.equal(payload.bundleSha256, await hashFile(bundlePath));
        assert.equal(Object.keys(payload.files).length, 4);
    });

    test('a manifest signed by hand verifies the same way', async () => {
        const signer = loadSigner(signerPaths(certifiedOrgKey('by-hand')));
        const manifest = await buildReleaseManifest({
            bundlePath, packageName: 'my-app', orgId: signer.orgId, versionNumber: 1, channel: 'staging'
        });
        const jws = signReleaseManifest(manifest, signer);
        assert.ok(verifyEs256(jws, signer.certificate.publicKey));
        assert.deepEqual(decodeJws(jws).payload, manifest);
    });
});

describe('resolveSigningKey', () => {
    let keyDir: string;

    before(() => {
        keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enyo-signing-keys-test-'));
    });

    after(() => {
        fs.rmSync(keyDir, {recursive: true, force: true});
    });

    /** Copy a certified key of the test PKI into the key directory under `label`. */
    const installKey = (label: string, source: string, withCertificate = true): string => {
        const target = path.join(keyDir, `${label}.key.pem`);
        fs.copyFileSync(source, target);
        if (withCertificate) {
            fs.copyFileSync(certificatePaths(source).certPath, certificatePaths(target).certPath);
            fs.copyFileSync(certificatePaths(source).chainPath, certificatePaths(target).chainPath);
        }
        return target;
    };

    test('signs with nothing when there is no key', () => {
        assert.equal(resolveSigningKey({directory: keyDir, env: {}}), undefined);
    });

    test('ignores a key without certificate', () => {
        installKey('pending', certifiedOrgKey('pending-src'), false);
        assert.equal(resolveSigningKey({directory: keyDir, env: {}}), undefined);
    });

    test('picks the single certified key', () => {
        const keyPath = installKey('ci', certifiedOrgKey('ci-src'));
        assert.deepEqual(resolveSigningKey({directory: keyDir, env: {}}), {keyPath, ...certificatePaths(keyPath)});
    });

    test('ignores a key whose certificate has expired', () => {
        const later = new Date(Date.now() + 60 * 24 * 3600 * 1000);
        assert.equal(resolveSigningKey({directory: keyDir, env: {}, now: later}), undefined);
    });

    test('refuses to guess between several certified keys', () => {
        installKey('laptop', certifiedOrgKey('laptop-src'));
        assert.throws(() => resolveSigningKey({directory: keyDir, env: {}}), (error: unknown) =>
            error instanceof CLIError && /--signing-key/.test(error.message));
    });

    test('--signing-key wins over ENYO_SIGNING_KEY, which wins over the directory', () => {
        const option = path.join(keyDir, 'laptop.key.pem');
        const env = path.join(keyDir, 'ci.key.pem');
        assert.equal(resolveSigningKey({directory: keyDir, signingKey: option, env: {ENYO_SIGNING_KEY: env}})?.keyPath, option);
        assert.equal(resolveSigningKey({directory: keyDir, env: {ENYO_SIGNING_KEY: env}})?.keyPath, env);
    });

    test('ENYO_SIGNING_CERT and ENYO_SIGNING_CHAIN replace the files next to the key', () => {
        const selected = resolveSigningKey({
            directory: keyDir,
            env: {ENYO_SIGNING_KEY: '/ci/key.pem', ENYO_SIGNING_CERT: '/ci/cert.pem', ENYO_SIGNING_CHAIN: '/ci/chain.pem'}
        });
        assert.deepEqual(selected, {keyPath: '/ci/key.pem', certPath: '/ci/cert.pem', chainPath: '/ci/chain.pem'});
    });

    test('--no-sign signs with nothing, even with a key configured', () => {
        assert.equal(resolveSigningKey({directory: keyDir, sign: false, signingKey: '/ci/key.pem', env: {}}), undefined);
    });

    test('keys live per registry host', () => {
        assert.equal(
            signingKeyDirectory('http://localhost:3000', '/home/dev'),
            path.join('/home/dev', '.enyo', 'signing', 'localhost_3000')
        );
    });

    test('a new key is written 0600 in a 0700 directory and never overwritten', () => {
        const keyPath = path.join(keyDir, 'fresh', 'new.key.pem');
        writePrivateKey(keyPath, 'secret');
        assert.equal(fs.statSync(keyPath).mode & 0o777, 0o600);
        assert.equal(fs.statSync(path.dirname(keyPath)).mode & 0o777, 0o700);
        assert.throws(() => writePrivateKey(keyPath, 'other'), CLIError);
    });
});
