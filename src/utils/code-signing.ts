import fs from 'fs';
import crypto, {KeyObject, X509Certificate} from 'crypto';
import {CLIError} from './error-handler.js';
import {hashFile} from './checksum.js';
import {hashTarGzFiles} from './tar.js';
import {
    CodeSigningJwsTypeEnum,
    DEVELOPER_ORG_URN_PREFIX,
    DeveloperKeyCosignClaims,
    DeveloperKeyRequestClaims,
    ReleaseManifest,
    ReleaseManifestTypeEnum
} from '../types/code-signing.js';

/**
 * A developer org key with its certificate, ready to sign: the key matches the
 * certificate, the certificate is valid now and names the org.
 */
export interface Signer {
    keyPath: string;
    privateKey: KeyObject;
    certificate: X509Certificate;
    /** The developer CA that issued {@link certificate}. */
    issuer: X509Certificate;
    orgId: string;
}

const base64url = (value: Buffer | string): string => Buffer.from(value).toString('base64url');

/** A new P-256 key pair. */
export const generateSigningKey = (): {privateKey: KeyObject; publicKey: KeyObject} =>
    crypto.generateKeyPairSync('ec', {namedCurve: 'P-256'});

/** The public JWK of an EC key, with only the members RFC 7638 hashes. */
export const publicJwk = (key: KeyObject): {kty: string; crv: string; x: string; y: string} => {
    const jwk = crypto.createPublicKey(key).export({format: 'jwk'});
    return {kty: jwk.kty as string, crv: jwk.crv as string, x: jwk.x as string, y: jwk.y as string};
};

/** RFC 7638 JWK thumbprint (SHA-256, base64url) of an EC key — the key's fingerprint. */
export const jwkThumbprint = (key: KeyObject): string => {
    const {crv, kty, x, y} = publicJwk(key);
    // Required members only, in lexicographic order, no whitespace.
    return base64url(crypto.createHash('sha256').update(JSON.stringify({crv, kty, x, y})).digest());
};

/** A compact JWS, ES256 with the raw r||s signature JOSE expects. */
export const signCompactJws = (header: Record<string, unknown>, payload: string, privateKey: KeyObject): string => {
    const signingInput = `${base64url(JSON.stringify({alg: 'ES256', ...header}))}.${base64url(payload)}`;
    const signature = crypto.sign('sha256', Buffer.from(signingInput), {key: privateKey, dsaEncoding: 'ieee-p1363'});
    return `${signingInput}.${base64url(signature)}`;
};

/** The request for a certificate, signed by the new key itself. */
export const buildKeyRequest = (privateKey: KeyObject, claims: DeveloperKeyRequestClaims): string =>
    signCompactJws(
        {typ: CodeSigningJwsTypeEnum.DeveloperKeyRequest, jwk: publicJwk(privateKey)},
        JSON.stringify(claims),
        privateKey
    );

/** An existing key of the org vouching for a new one. */
export const buildKeyCosignature = (signer: Signer, claims: DeveloperKeyCosignClaims): string =>
    signCompactJws(
        {typ: CodeSigningJwsTypeEnum.DeveloperKeyCosign, x5c: x5c(signer)},
        JSON.stringify(claims),
        signer.privateKey
    );

/** The release manifest, hashed from the exact bundle file that is uploaded. */
export const buildReleaseManifest = async (input: {
    bundlePath: string;
    packageName: string;
    orgId: string;
    versionNumber: number;
    channel: string;
}): Promise<ReleaseManifest> => ({
    typ: ReleaseManifestTypeEnum.App,
    packageName: input.packageName,
    orgId: input.orgId,
    versionNumber: input.versionNumber,
    channel: input.channel,
    bundleSha256: await hashFile(input.bundlePath),
    files: hashTarGzFiles(input.bundlePath)
});

export const signReleaseManifest = (manifest: ReleaseManifest, signer: Signer): string =>
    signCompactJws({typ: CodeSigningJwsTypeEnum.ReleaseSignature, x5c: x5c(signer)}, JSON.stringify(manifest), signer.privateKey);

/** [org cert, developer CA] as base64 DER. */
const x5c = (signer: Signer): string[] => [signer.certificate.raw.toString('base64'), signer.issuer.raw.toString('base64')];

/** Every certificate in a PEM file or string. */
export const parseCertificates = (pem: string): X509Certificate[] =>
    (pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []).map(
        (block) => new X509Certificate(block)
    );

/** The org id of a developer certificate, from its SAN URI `urn:enyo:developer-org:<orgId>`. */
export const orgIdOfCertificate = (certificate: X509Certificate): string | undefined =>
    (certificate.subjectAltName ?? '')
        .split(/,\s*/)
        .map((entry) => entry.replace(/^URI:/, ''))
        .find((uri) => uri.startsWith(DEVELOPER_ORG_URN_PREFIX))
        ?.slice(DEVELOPER_ORG_URN_PREFIX.length);

export const isCertificateValidAt = (certificate: X509Certificate, now: Date): boolean =>
    now >= new Date(certificate.validFrom) && now <= new Date(certificate.validTo);

/**
 * Load a key and its certificate and refuse anything that would produce a
 * signature the registry or the Box rejects.
 *
 * @throws {CLIError} If a file is missing, the certificate is not valid now,
 *   does not belong to the key, names no org, or the chain lacks its issuer.
 */
export const loadSigner = (
    paths: {keyPath: string; certPath: string; chainPath: string},
    now: Date = new Date()
): Signer => {
    const read = (file: string, what: string): string => {
        if (!fs.existsSync(file)) {
            throw new CLIError(`${what} not found at ${file}. Fetch it with \`enyo keys list\` once enyo has issued it.`);
        }
        return fs.readFileSync(file, 'utf8');
    };

    if (!fs.existsSync(paths.keyPath)) {
        throw new CLIError(`Signing key not found at ${paths.keyPath}.`);
    }
    const privateKey = crypto.createPrivateKey(fs.readFileSync(paths.keyPath, 'utf8'));
    const [certificate] = parseCertificates(read(paths.certPath, 'Certificate'));
    if (!certificate) {
        throw new CLIError(`${paths.certPath} contains no certificate.`);
    }
    const chain = parseCertificates(read(paths.chainPath, 'Certificate chain'));
    return checkedSigner(paths.keyPath, privateKey, certificate, chain, now, {
        certificate: paths.certPath,
        chain: paths.chainPath,
        key: paths.keyPath,
    });
};

/**
 * A signer from one PEM text holding the private key, its certificate and the
 * chain (what `enyo keys export` prints) — for CI, where it comes from a single
 * secret in `ENYO_SIGNING_KEY`.
 */
export const signerFromBundle = (bundle: string, source: string, now: Date = new Date()): Signer => {
    const keyBlock = bundle.match(/-----BEGIN (?:EC )?PRIVATE KEY-----[\s\S]+?-----END (?:EC )?PRIVATE KEY-----/)?.[0];
    if (!keyBlock) {
        throw new CLIError(`${source} contains no private key. Create it with \`enyo keys export <name>\`.`);
    }
    const privateKey = crypto.createPrivateKey(keyBlock);
    const certificates = parseCertificates(bundle);
    const certificate = certificates.find((candidate) => candidate.checkPrivateKey(privateKey));
    if (!certificate) {
        throw new CLIError(`${source} contains no certificate for its key. Create it with \`enyo keys export <name>\`.`);
    }
    return checkedSigner(source, privateKey, certificate, certificates.filter((other) => other !== certificate), now, {
        certificate: source,
        chain: source,
        key: source,
    });
};

/** PEM text of a signing bundle: key, certificate and chain, in that order. */
export const isSigningBundle = (value: string): boolean => value.trimStart().startsWith('-----BEGIN');

const checkedSigner = (
    keyPath: string,
    privateKey: KeyObject,
    certificate: X509Certificate,
    chain: X509Certificate[],
    now: Date,
    names: {certificate: string; chain: string; key: string}
): Signer => {
    if (!certificate.checkPrivateKey(privateKey)) {
        throw new CLIError(`The certificate ${names.certificate} does not belong to the key ${names.key}.`);
    }
    if (!isCertificateValidAt(certificate, now)) {
        throw new CLIError(
            `The certificate ${names.certificate} is not valid now (valid ${certificate.validFrom} – ${certificate.validTo}). ` +
            'Create a new key with `enyo keys create`, or release unsigned with --no-sign.'
        );
    }
    const orgId = orgIdOfCertificate(certificate);
    if (!orgId) {
        throw new CLIError(`The certificate ${names.certificate} is no developer org certificate (no ${DEVELOPER_ORG_URN_PREFIX} SAN).`);
    }
    const issuer = chain.find(
        (candidate) => certificate.checkIssued(candidate) && certificate.verify(candidate.publicKey)
    );
    if (!issuer) {
        throw new CLIError(`The chain ${names.chain} does not contain the issuer of ${names.certificate}.`);
    }
    return {keyPath, privateKey, certificate, issuer, orgId};
};
