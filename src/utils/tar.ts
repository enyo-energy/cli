import fs from 'fs';
import crypto from 'crypto';
import zlib from 'zlib';
import {CLIError} from './error-handler.js';

const BLOCK = 512;

/**
 * SHA-256 (hex) of every regular file in a `.tar.gz`, keyed by its path in the
 * archive — read from the tarball itself, so the release manifest describes
 * exactly the bytes the enyo Box unpacks.
 *
 * Understands ustar (with `prefix`), pax extended headers (`path`) and GNU long
 * names, which covers what GNU tar and bsdtar write. Directories, links and
 * other entries carry no content of their own and are left out.
 */
export const hashTarGzFiles = (bundlePath: string): Record<string, string> => {
    const archive = zlib.gunzipSync(fs.readFileSync(bundlePath));
    const files: Record<string, string> = {};

    let offset = 0;
    let longName: string | undefined;
    while (offset + BLOCK <= archive.length) {
        const header = archive.subarray(offset, offset + BLOCK);
        if (header.every((byte) => byte === 0)) {
            break;
        }

        const size = readOctal(header.subarray(124, 136));
        const type = String.fromCharCode(header[156] || 0x30);
        const dataStart = offset + BLOCK;
        const data = archive.subarray(dataStart, dataStart + size);
        if (data.length < size) {
            throw new CLIError(`The bundle ${bundlePath} is truncated.`);
        }
        offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;

        if (type === 'x') {
            longName = readPaxPath(data) ?? longName;
            continue;
        }
        if (type === 'L') {
            longName = readString(data);
            continue;
        }
        if (type === 'g') {
            continue;
        }

        const name = longName ?? joinUstarName(readString(header.subarray(345, 500)), readString(header.subarray(0, 100)));
        longName = undefined;
        if (type === '0' || type === '7') {
            files[name] = crypto.createHash('sha256').update(data).digest('hex');
        }
    }

    return files;
};

const readString = (field: Buffer): string => {
    const end = field.indexOf(0);
    return field.subarray(0, end === -1 ? field.length : end).toString('utf8');
};

const readOctal = (field: Buffer): number => {
    if (field[0] & 0x80) {
        // Base-256 sizes only appear beyond 8 GiB — never in an app bundle.
        throw new CLIError('The bundle contains a file too large to sign.');
    }
    const text = readString(field).trim();
    return text ? parseInt(text, 8) : 0;
};

const joinUstarName = (prefix: string, name: string): string => (prefix ? `${prefix}/${name}` : name);

/** The `path` record of a pax header (`"<len> path=<value>\n"` records). */
const readPaxPath = (data: Buffer): string | undefined => {
    let position = 0;
    let path: string | undefined;
    while (position < data.length) {
        const space = data.indexOf(0x20, position);
        if (space === -1) {
            break;
        }
        const length = parseInt(data.subarray(position, space).toString('utf8'), 10);
        if (!length) {
            break;
        }
        const record = data.subarray(space + 1, position + length - 1).toString('utf8');
        const equals = record.indexOf('=');
        if (record.slice(0, equals) === 'path') {
            path = record.slice(equals + 1);
        }
        position += length;
    }
    return path;
};
