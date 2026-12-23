/**
 * Signed energy-app releases. Mirrors `lib/src/code-signing/code-signing.ts`
 * in connect-core (the CLI cannot import `@connect/library`) plus the
 * developer endpoints of the registry around signing keys.
 */

/** `urn:enyo:developer-org:<orgId>` — the SAN URI of a developer org certificate. */
export const DEVELOPER_ORG_URN_PREFIX = 'urn:enyo:developer-org:';

export enum ReleaseManifestTypeEnum {
    Core = 'enyo-core-release',
    App = 'enyo-app-release',
}

export enum CodeSigningJwsTypeEnum {
    /** A signature over a release manifest; the JWS payload is the manifest. */
    ReleaseSignature = 'enyo-release-signature',
    /** A developer org asks for a certificate for a new key. */
    DeveloperKeyRequest = 'enyo-developer-key-request',
    /** An existing key of the org vouches for a new key of the same org. */
    DeveloperKeyCosign = 'enyo-developer-key-cosign',
}

/**
 * What gets signed: the payload of the release signature JWS
 * (`typ: enyo-release-signature`, ES256, `x5c` = [org cert, developer CA]).
 */
export interface ReleaseManifest {
    typ: ReleaseManifestTypeEnum;
    packageName: string;
    /** The developer org (must match the org certificate and own the package). */
    orgId?: string;
    versionNumber: number;
    channel: string;
    commit?: string;
    /** SHA-256 (hex) of the uploaded bundle.tar.gz. */
    bundleSha256: string;
    /** SHA-256 (hex) of every regular file in the bundle, by its path in the tarball. */
    files: Record<string, string>;
}

/** Payload of a `DeveloperKeyRequest` JWS (header carries the new key's `jwk`). */
export interface DeveloperKeyRequestClaims {
    orgId: string;
    /** A label for the key, e.g. "ci" or "laptop-anna". */
    name: string;
    iat: number;
}

/** Payload of a `DeveloperKeyCosign` JWS (header carries `x5c` of an existing org key). */
export interface DeveloperKeyCosignClaims {
    orgId: string;
    /** RFC 7638 thumbprint of the new key. */
    newKeyThumbprint: string;
    iat: number;
}

/** `POST /api/package-registry/signing-keys/requests`, `GET .../requests/:id`. */
export interface DeveloperKeyRequestResponse {
    id: string;
    name: string;
    keyThumbprint: string;
    status: 'pending' | 'issued' | 'rejected';
    firstKey: boolean;
    reason?: string;
    createdAt: string;
    certificateId?: string;
    certificatePem?: string;
    chainPem?: string;
}

export interface SigningKeyResponse {
    id: string;
    name: string;
    keyThumbprint: string;
    status: 'valid' | 'revoked';
    notAfter: string;
    certificatePem: string;
    chainPem: string;
}

/** `GET /api/package-registry/signing-keys`. */
export interface SigningKeysResponse {
    /** The developer org the API key belongs to. */
    orgId: string;
    orgName: string;
    keys: SigningKeyResponse[];
    requests: DeveloperKeyRequestResponse[];
}

export interface KeysCommandOptions {
    apiKey?: string;
    registry?: string;
    /** `create`: the key's label. */
    name?: string;
    /** `create`: where to write the new key; `fetch`: the key the certificate belongs to. */
    key?: string;
    /** `revoke`: why. */
    reason?: string;
}
