import {test, describe, mock, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {EnergyAppModelFeatureEnum, EnyoApplianceTypeEnum} from '@enyo-energy/energy-app-sdk';
import type {EnergyAppPackageDefinition} from '@enyo-energy/energy-app-sdk';
import {buildCreateReleasePayload} from '../commands/release.js';
import {hashReleaseDefinition} from './fingerprint.js';
import {CLIError} from './error-handler.js';
import {describeVisuals, validateVisualsDeclaration} from './visuals.js';

afterEach(() => {
    mock.restoreAll();
});

const silenceConsole = () => ({
    log: mock.method(console, 'log', () => {}),
    error: mock.method(console, 'error', () => {}),
});

/** A heat pump app with one scene visual (default + winter) and one model image, all declared cleanly. */
const withVisuals = (): EnergyAppPackageDefinition => ({
    version: '1',
    packageName: 'test-package',
    sdkVersion: '1.95.0',
    permissions: [],
    categories: [],
    storeEntry: [],
    files: [
        {name: 'acme-hp', path: './assets/scene/acme-hp.webp'},
        {name: 'acme-hp-winter', path: './assets/scene/acme-hp-winter.webp'},
        {name: 'acme-hp3-front', path: './assets/models/acme-hp3-front.webp'}
    ],
    compatibility: [{
        vendorName: 'Acme',
        models: [
            {
                modelName: 'HP 3',
                features: [EnergyAppModelFeatureEnum.HeatpumpSgReady],
                modelImage: {file: 'acme-hp3-front', renderKit: 'enyo-model-v1'}
            },
            {modelName: 'HP 4', features: [EnergyAppModelFeatureEnum.HeatpumpSgReady]}
        ]
    }],
    sceneVisuals: [{
        name: 'acme-hp',
        applianceType: EnyoApplianceTypeEnum.Heatpump,
        match: [{vendorName: 'Acme', modelNames: ['HP 3', 'HP 4']}],
        images: {default: 'acme-hp', winter: 'acme-hp-winter'},
        anchor: {x: 107, y: 270},
        renderKit: 'enyo-scene-v1'
    }]
} as unknown as EnergyAppPackageDefinition);

describe('validateVisualsDeclaration', () => {
    test('passes a package without scene visuals or model images', () => {
        silenceConsole();
        const definition = withVisuals();
        delete definition.sceneVisuals;
        delete definition.compatibility[0].models[0].modelImage;
        assert.doesNotThrow(() => validateVisualsDeclaration(definition));
    });

    test('passes scene visuals and model images that name declared WebP files', () => {
        const {log} = silenceConsole();
        assert.doesNotThrow(() => validateVisualsDeclaration(withVisuals()));
        assert.deepEqual(log.mock.calls.filter(call => String(call.arguments[0]).startsWith('⚠️')), []);
    });

    test('aborts on a scene image that is not declared in files', () => {
        silenceConsole();
        const definition = withVisuals();
        definition.sceneVisuals![0].images.winter = 'missing';
        assert.throws(() => validateVisualsDeclaration(definition), CLIError);
    });

    test('aborts on a scene visual for a type without a spot in the scene', () => {
        silenceConsole();
        const definition = withVisuals();
        definition.sceneVisuals![0].applianceType = EnyoApplianceTypeEnum.Meter;
        assert.throws(() => validateVisualsDeclaration(definition), CLIError);
    });

    test('aborts on a match naming a model the compatibility list does not have', () => {
        silenceConsole();
        const definition = withVisuals();
        definition.sceneVisuals![0].match = [{vendorName: 'Acme', modelNames: ['HP 9']}];
        assert.throws(() => validateVisualsDeclaration(definition), CLIError);
    });

    test('aborts on a model image that is not WebP', () => {
        silenceConsole();
        const definition = withVisuals();
        definition.files![2] = {name: 'acme-hp3-front', path: './assets/models/acme-hp3-front.png'};
        assert.throws(() => validateVisualsDeclaration(definition), CLIError);
    });

    test('lists the errors of both validators before aborting', () => {
        const {error} = silenceConsole();
        assert.throws(() => validateVisualsDeclaration(withVisuals(), {
            sceneVisuals: () => ({ok: false, errors: ['bad anchor'], warnings: ['scene hint']}),
            modelImages: () => ({ok: false, errors: ['bad kit'], warnings: []})
        }), CLIError);
        const lines = error.mock.calls.map(call => String(call.arguments[0]));
        assert.ok(lines.some(line => line.includes('Scene visuals: bad anchor')));
        assert.ok(lines.some(line => line.includes('Model images: bad kit')));
    });

    test('prints warnings without blocking', () => {
        const {log} = silenceConsole();
        assert.doesNotThrow(() => validateVisualsDeclaration(withVisuals(), {
            sceneVisuals: () => ({ok: true, errors: [], warnings: ['scene hint']}),
            modelImages: () => ({ok: true, errors: [], warnings: ['model hint']})
        }));
        const lines = log.mock.calls.map(call => String(call.arguments[0]));
        assert.ok(lines.includes('⚠️ Scene visuals: scene hint'));
        assert.ok(lines.includes('⚠️ Model images: model hint'));
    });
});

describe('describeVisuals', () => {
    test('summarises scene visuals by type and counts model images', () => {
        assert.equal(describeVisuals(withVisuals()), '1 scene visual(s) (Heatpump) · 1 model image(s)');
    });

    test('is undefined when neither is declared', () => {
        const definition = withVisuals();
        delete definition.sceneVisuals;
        delete definition.compatibility[0].models[0].modelImage;
        assert.equal(describeVisuals(definition), undefined);
    });
});

describe('device visuals in the release', () => {
    const hashOf = (definition: EnergyAppPackageDefinition) =>
        hashReleaseDefinition(buildCreateReleasePayload(definition, undefined, 'production', []));

    test('travel in the create-release payload and change the fingerprint', () => {
        const before = withVisuals();
        const payload = buildCreateReleasePayload(before, undefined, 'production', []);
        assert.deepEqual(payload.sceneVisuals, before.sceneVisuals);
        assert.deepEqual(payload.compatibility, before.compatibility);

        const moved = withVisuals();
        moved.sceneVisuals![0].anchor = {x: 110, y: 270};
        assert.notEqual(hashOf(before), hashOf(moved));

        const withoutImage = withVisuals();
        delete withoutImage.compatibility[0].models[0].modelImage;
        assert.notEqual(hashOf(before), hashOf(withoutImage));
    });
});
