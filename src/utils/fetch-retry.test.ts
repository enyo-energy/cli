import {test, describe, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {describeFetchError, fetchWithRetry} from './fetch-retry.js';

/**
 * 2026-12-13: two production releases uploaded their bundle and then lost the
 * `finish-release` call to a dropped connection. The log said only "fetch
 * failed", and the packages stayed on their old version.
 */

const realFetch = globalThis.fetch;
const noSleep = async () => undefined;

const networkError = () => {
    const cause = Object.assign(new Error('socket hang up'), {code: 'ECONNRESET'});
    return new TypeError('fetch failed', {cause});
};

/** Answers the queued outcomes in order: a Response, or an error to throw. */
const stubFetch = (outcomes: Array<Response | Error>) => {
    const calls: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
        calls.push(String(url));
        const next = outcomes.shift();
        if (!next) throw new Error('no more stubbed outcomes');
        if (next instanceof Error) throw next;
        return next;
    }) as typeof fetch;
    return calls;
};

describe('fetchWithRetry', () => {
    afterEach(() => {
        globalThis.fetch = realFetch;
    });

    test('sends the call again after a dropped connection', async () => {
        const calls = stubFetch([networkError(), new Response(null, {status: 201})]);

        const response = await fetchWithRetry('https://registry/finish', {method: 'POST'}, {label: 'finish-release', sleep: noSleep});

        assert.equal(response.status, 201);
        assert.equal(calls.length, 2);
    });

    test('retries a 5xx and a 429, not a 4xx', async () => {
        const calls = stubFetch([
            new Response('down', {status: 502}),
            new Response('slow down', {status: 429}),
            new Response(null, {status: 201}),
        ]);
        const ok = await fetchWithRetry('https://registry/finish', {}, {label: 'x', sleep: noSleep});
        assert.equal(ok.status, 201);
        assert.equal(calls.length, 3);

        const rejected = stubFetch([new Response('nope', {status: 404})]);
        const notFound = await fetchWithRetry('https://registry/finish', {}, {label: 'x', sleep: noSleep});
        // A 4xx is an answer, not a hiccup: the caller reports it.
        assert.equal(notFound.status, 404);
        assert.equal(rejected.length, 1);
    });

    test('backs off, doubling the delay', async () => {
        stubFetch([networkError(), networkError(), new Response(null, {status: 201})]);
        const delays: number[] = [];

        await fetchWithRetry('https://registry/finish', {}, {
            label: 'x',
            initialDelayMs: 500,
            sleep: async (ms) => {
                delays.push(ms);
            },
        });

        assert.deepEqual(delays, [500, 1000]);
    });

    test('gives up after the last attempt and names the real cause', async () => {
        const calls = stubFetch([networkError(), networkError(), networkError()]);

        await assert.rejects(
            fetchWithRetry('https://registry/finish', {}, {label: 'finish-release', attempts: 3, sleep: noSleep}),
            /finish-release failed after 3 attempt\(s\): fetch failed: ECONNRESET \(socket hang up\)/,
        );
        assert.equal(calls.length, 3);
    });

    test('hands back the last 5xx instead of throwing, so the caller can print its body', async () => {
        stubFetch([new Response('a', {status: 503}), new Response('b', {status: 503})]);

        const response = await fetchWithRetry('https://registry/finish', {}, {label: 'x', attempts: 2, sleep: noSleep});

        assert.equal(response.status, 503);
        assert.equal(await response.text(), 'b');
    });
});

describe('describeFetchError', () => {
    test('follows the cause chain Node hides behind "fetch failed"', () => {
        assert.equal(describeFetchError(networkError()), 'fetch failed: ECONNRESET (socket hang up)');
    });

    test('leaves a plain error as it is', () => {
        assert.equal(describeFetchError(new Error('boom')), 'boom');
        assert.equal(describeFetchError('text'), 'text');
    });
});
