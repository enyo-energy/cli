import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import {CLIError} from './error-handler.js';
import {isCertificateValidAt, jwkThumbprint, parseCertificates} from './code-signing.js';

/**
 * Where `enyo keys` keeps the keys for one registry:
 * `~/.enyo/signing/<registry host>/<label>.key.pem`, with the issued
 * `<label>.cert.pem` and `<label>.chain.pem` next to each key.
 *
 * By registry host rather than org: `enyo release` finds its key without
 * asking the registry anything, and the org a key belongs to is in its certificate.
 */
export const signingKeyDirectory = (registryUrl: string, home: string = os.homedir()): string =>
    path.join(home, '.enyo', 'signing', new URL(registryUrl).host.replace(/:/g, '_'));

const KEY_SUFFIX = '.key.pem';

/** The certificate and chain files that belong next to a key. */
export const certificatePaths = (keyPath: string): {certPath: string; chainPath: string} => {
    const base = keyPath.endsWith(KEY_SUFFIX) ? keyPath.slice(0, -KEY_SUFFIX.length) : keyPath.replace(/\.pem$/, '');
    return {certPath: `${base}.cert.pem`, chainPath: `${base}.chain.pem`};
};

export interface LocalKey {
    keyPath: string;
    certPath: string;
    chainPath: string;
    thumbprint: string;
    hasCertificate: boolean;
}

/** Every key in a key directory. */
export const listLocalKeys = (directory: string): LocalKey[] => {
    if (!fs.existsSync(directory)) {
        return [];
    }
    return fs.readdirSync(directory)
        .filter((file) => file.endsWith(KEY_SUFFIX))
        .sort()
        .map((file) => {
            const keyPath = path.join(directory, file);
            const {certPath, chainPath} = certificatePaths(keyPath);
            return {
                keyPath,
                certPath,
                chainPath,
                thumbprint: jwkThumbprint(crypto.createPrivateKey(fs.readFileSync(keyPath, 'utf8'))),
                hasCertificate: fs.existsSync(certPath)
            };
        });
};

/** The keys whose certificate is valid now. */
export const certifiedKeys = (directory: string, now: Date = new Date()): LocalKey[] =>
    listLocalKeys(directory).filter((key) => {
        if (!key.hasCertificate) {
            return false;
        }
        const [certificate] = parseCertificates(fs.readFileSync(key.certPath, 'utf8'));
        return certificate !== undefined && isCertificateValidAt(certificate, now);
    });

export interface SigningKeySelection {
    /** `false` from `--no-sign`. */
    sign?: boolean;
    /** `--signing-key <path>`. */
    signingKey?: string;
    /** The key directory of the registry, see {@link signingKeyDirectory}. */
    directory: string;
    env?: NodeJS.ProcessEnv;
    now?: Date;
}

/**
 * Which key `enyo release` signs with, if any:
 * 1. none with `--no-sign`;
 * 2. `--signing-key <path>`, else `ENYO_SIGNING_KEY`;
 * 3. else the single key in the registry's key directory with a valid
 *    certificate — several are ambiguous and must be named.
 *
 * Certificate and chain are `ENYO_SIGNING_CERT` / `ENYO_SIGNING_CHAIN` when
 * set (CI), else the files next to the key.
 *
 * @returns The files to load, or `undefined` to release unsigned.
 */
export const resolveSigningKey = (
    selection: SigningKeySelection
): {keyPath: string; certPath: string; chainPath: string} | undefined => {
    if (selection.sign === false) {
        return undefined;
    }
    const env = selection.env ?? process.env;

    const configured = selection.signingKey ?? env.ENYO_SIGNING_KEY;
    let keyPath: string;
    if (configured) {
        keyPath = path.resolve(configured);
    } else {
        const candidates = certifiedKeys(selection.directory, selection.now);
        if (candidates.length === 0) {
            return undefined;
        }
        if (candidates.length > 1) {
            throw new CLIError(
                `Several signing keys with a valid certificate in ${selection.directory}: ` +
                `${candidates.map((key) => path.basename(key.keyPath)).join(', ')}. Choose one with --signing-key <path>.`
            );
        }
        keyPath = candidates[0].keyPath;
    }

    const files = certificatePaths(keyPath);
    return {
        keyPath,
        certPath: env.ENYO_SIGNING_CERT ? path.resolve(env.ENYO_SIGNING_CERT) : files.certPath,
        chainPath: env.ENYO_SIGNING_CHAIN ? path.resolve(env.ENYO_SIGNING_CHAIN) : files.chainPath
    };
};

/** Write a new private key: the file 0600, its directory 0700. Never overwrites. */
export const writePrivateKey = (keyPath: string, pem: string): void => {
    if (fs.existsSync(keyPath)) {
        throw new CLIError(`${keyPath} already exists. Choose another --name or --key.`);
    }
    const directory = path.dirname(keyPath);
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    fs.chmodSync(directory, 0o700);
    fs.writeFileSync(keyPath, pem, {mode: 0o600, flag: 'wx'});
};

/** Store an issued certificate and its chain next to the key. */
export const storeCertificate = (keyPath: string, certificatePem: string, chainPem: string): {certPath: string; chainPath: string} => {
    const paths = certificatePaths(keyPath);
    fs.writeFileSync(paths.certPath, certificatePem);
    fs.writeFileSync(paths.chainPath, chainPem);
    return paths;
};
