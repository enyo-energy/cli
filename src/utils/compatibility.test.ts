import {test, describe, mock, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {
    EnergyAppModelFeatureEnum,
    EnergyAppModelRequirementEnum,
    EnergyAppPackageCategory,
    EnergyAppPackageCompatibilityStatus,
    EnergyAppPackageConnectionTypeEnum
} from '@enyo-energy/energy-app-sdk';
import type {EnergyAppPackageConnectionOption, EnergyAppPackageDefinition} from '@enyo-energy/energy-app-sdk';
import {buildCreateReleasePayload} from '../commands/release.js';
import {hashReleaseDefinition} from './fingerprint.js';
import {CLIError} from './error-handler.js';
import {
    declaredConnectionTypes,
    describeCompatibility,
    validateCompatibilityDeclaration
} from './compatibility.js';

afterEach(() => {
    mock.restoreAll();
});

const silenceConsole = () => ({
    log: mock.method(console, 'log', () => {}),
    error: mock.method(console, 'error', () => {}),
});

/**
 * `status` is carried, not interpreted: the CLI never reads it, so what these
 * tests guard is that it reaches the registry at all and that changing it is a
 * release rather than a duplicate.
 */
const definitionWith = (
    compatibility: EnergyAppPackageDefinition['compatibility']
): EnergyAppPackageDefinition => ({
    version: '1',
    packageName: 'test-package',
    sdkVersion: '1.22.0',
    permissions: [],
    categories: [],
    storeEntry: [],
    compatibility
} as unknown as EnergyAppPackageDefinition);

const compatibility = (
    vendorStatus?: EnergyAppPackageCompatibilityStatus,
    modelStatus?: EnergyAppPackageCompatibilityStatus
): EnergyAppPackageDefinition['compatibility'] => [
    {
        vendorName: 'Acme',
        ...(vendorStatus ? {status: vendorStatus} : {}),
        models: [
            {
                modelName: 'AC-22-Pro',
                features: [],
                ...(modelStatus ? {status: modelStatus} : {})
            }
        ]
    }
] as unknown as EnergyAppPackageDefinition['compatibility'];

describe('compatibility status', () => {
    test('vendor and model status reach the create-release payload', () => {
        const definition = definitionWith(
            compatibility(
                EnergyAppPackageCompatibilityStatus.Compatible,
                EnergyAppPackageCompatibilityStatus.NotCompatible
            )
        );

        const payload = buildCreateReleasePayload(definition, undefined, 'production', []);
        const published = payload.compatibility as EnergyAppPackageDefinition['compatibility'];

        assert.equal(published[0].status, EnergyAppPackageCompatibilityStatus.Compatible);
        assert.equal(published[0].models[0].status, EnergyAppPackageCompatibilityStatus.NotCompatible);
    });

    test('omitted status stays omitted rather than being defaulted', () => {
        const payload = buildCreateReleasePayload(definitionWith(compatibility()), undefined, 'production', []);
        const published = payload.compatibility as EnergyAppPackageDefinition['compatibility'];

        assert.equal(published[0].status, undefined);
        assert.equal(published[0].models[0].status, undefined);
    });

    test('flipping a model to not-compatible is a new release, not a duplicate', () => {
        const before = hashReleaseDefinition(
            buildCreateReleasePayload(definitionWith(compatibility()), undefined, 'production', [])
        );
        const after = hashReleaseDefinition(
            buildCreateReleasePayload(
                definitionWith(compatibility(undefined, EnergyAppPackageCompatibilityStatus.NotCompatible)),
                undefined,
                'production',
                []
            )
        );

        assert.notEqual(before, after);
    });
});

/** A heat pump package: Modbus TCP by default (recommended), one series over its local HTTP API. */
const heatpumpDefinition = (overrides: Partial<EnergyAppPackageDefinition> = {}): EnergyAppPackageDefinition => ({
    version: '1',
    packageName: 'test-package',
    sdkVersion: '1.84.0',
    permissions: [],
    categories: [EnergyAppPackageCategory.HeatPump],
    storeEntry: [],
    connectionTypes: [{type: EnergyAppPackageConnectionTypeEnum.ModbusTcp, recommended: true}],
    compatibility: [{
        vendorName: 'Acme',
        models: [
            {modelName: 'HP 3', features: [EnergyAppModelFeatureEnum.HeatpumpDhwBoost]},
            {
                modelName: 'HP 4',
                features: [EnergyAppModelFeatureEnum.HeatpumpDhwBoost],
                connectionTypes: [{type: EnergyAppPackageConnectionTypeEnum.Http}]
            }
        ]
    }],
    ...overrides
} as unknown as EnergyAppPackageDefinition);

describe('validateCompatibilityDeclaration', () => {
    test('passes a package without vendors', () => {
        silenceConsole();
        assert.doesNotThrow(() => validateCompatibilityDeclaration(definitionWith([])));
    });

    test('passes a valid declaration with connection types', () => {
        const {log} = silenceConsole();
        assert.doesNotThrow(() => validateCompatibilityDeclaration(heatpumpDefinition()));
        assert.equal(log.mock.calls.filter(call => String(call.arguments[0]).startsWith('⚠️')).length, 0);
    });

    test('aborts on an unknown connection type and prints every error', () => {
        const {error} = silenceConsole();
        assert.throws(
            () => validateCompatibilityDeclaration(heatpumpDefinition({
                connectionTypes: [{type: 'carrier-pigeon' as EnergyAppPackageConnectionTypeEnum}]
            })),
            CLIError
        );
        assert.ok(error.mock.callCount() >= 2);
    });

    test('aborts on a bare connection type, the list format before SDK 1.84', () => {
        silenceConsole();
        assert.throws(
            () => validateCompatibilityDeclaration(heatpumpDefinition({
                connectionTypes: [EnergyAppPackageConnectionTypeEnum.ModbusTcp] as unknown as EnergyAppPackageConnectionOption[]
            })),
            CLIError
        );
    });

    test('aborts on two recommended options in one list', () => {
        silenceConsole();
        assert.throws(
            () => validateCompatibilityDeclaration(heatpumpDefinition({
                connectionTypes: [
                    {type: EnergyAppPackageConnectionTypeEnum.ModbusTcp, recommended: true},
                    {
                        type: EnergyAppPackageConnectionTypeEnum.Cloud,
                        recommended: true,
                        requirements: [EnergyAppModelRequirementEnum.VendorCloudAccount]
                    }
                ]
            })),
            CLIError
        );
    });

    test('passes a cloud option that carries its own vendor account requirement', () => {
        const {log} = silenceConsole();
        const definition = heatpumpDefinition({
            connectionTypes: [
                {type: EnergyAppPackageConnectionTypeEnum.ModbusTcp, recommended: true},
                {
                    type: EnergyAppPackageConnectionTypeEnum.Cloud,
                    requirements: [EnergyAppModelRequirementEnum.VendorCloudAccount],
                    unsupportedFeatures: [EnergyAppModelFeatureEnum.HeatpumpDhwBoost]
                }
            ]
        });
        delete definition.compatibility[0].models[1].connectionTypes;
        assert.doesNotThrow(() => validateCompatibilityDeclaration(definition));
        assert.equal(log.mock.calls.filter(call => String(call.arguments[0]).startsWith('⚠️')).length, 0);
    });

    test('aborts on a feature declared both supported and unsupported', () => {
        silenceConsole();
        const definition = heatpumpDefinition();
        definition.compatibility[0].models[0].unsupportedFeatures = [EnergyAppModelFeatureEnum.HeatpumpDhwBoost];
        assert.throws(() => validateCompatibilityDeclaration(definition), CLIError);
    });

    test('prints the warning for a package without connection types, without aborting', () => {
        const {log} = silenceConsole();
        const definition = heatpumpDefinition({connectionTypes: undefined});
        delete definition.compatibility[0].models[1].connectionTypes;
        assert.doesNotThrow(() => validateCompatibilityDeclaration(definition));
        assert.ok(log.mock.calls.some(call => String(call.arguments[0]).startsWith('⚠️ Compatibility:')));
    });

    test('prints the warning for cloud without the vendor account requirement', () => {
        const {log} = silenceConsole();
        validateCompatibilityDeclaration(heatpumpDefinition({connectionTypes: [{type: EnergyAppPackageConnectionTypeEnum.Cloud}]}));
        assert.ok(log.mock.calls.some(call => String(call.arguments[0]).includes('⚠️ Compatibility:')));

        mock.restoreAll();
        const quiet = silenceConsole();
        const definition = heatpumpDefinition({connectionTypes: [{type: EnergyAppPackageConnectionTypeEnum.Cloud}]});
        for (const model of definition.compatibility[0].models) {
            model.requirements = [EnergyAppModelRequirementEnum.VendorCloudAccount];
            delete model.connectionTypes;
        }
        validateCompatibilityDeclaration(definition);
        assert.equal(quiet.log.mock.calls.filter(call => String(call.arguments[0]).startsWith('⚠️')).length, 0);
    });

    test('uses the injected validator', () => {
        silenceConsole();
        assert.throws(
            () => validateCompatibilityDeclaration(definitionWith([]), () => ({ok: false, errors: ['boom'], warnings: []})),
            /Compatibility declaration is invalid/
        );
    });
});

describe('describing compatibility', () => {
    test('collects connection types from package, vendor and model, once each', () => {
        assert.deepEqual(declaredConnectionTypes(heatpumpDefinition()), [
            EnergyAppPackageConnectionTypeEnum.ModbusTcp,
            EnergyAppPackageConnectionTypeEnum.Http
        ]);
        assert.deepEqual(declaredConnectionTypes(definitionWith([])), []);
    });

    test('skips bare entries left over from before SDK 1.84', () => {
        assert.deepEqual(
            declaredConnectionTypes(heatpumpDefinition({
                connectionTypes: ['modbus-tcp'] as unknown as EnergyAppPackageConnectionOption[]
            })),
            [EnergyAppPackageConnectionTypeEnum.Http]
        );
    });

    test('summarises the list, or nothing', () => {
        assert.equal(describeCompatibility(definitionWith([])), undefined);
        assert.equal(
            describeCompatibility(heatpumpDefinition()),
            '1 vendor(s), 2 model(s) · connection types: modbus-tcp, http'
        );
        assert.equal(
            describeCompatibility(heatpumpDefinition({connectionTypes: undefined, compatibility: [{vendorName: 'Acme', models: []}]})),
            '1 vendor(s), 0 model(s) · no connection type declared'
        );
    });
});

describe('SDK 1.82+ compatibility fields in the release', () => {
    test('travel in the create-release payload unchanged', () => {
        const definition = heatpumpDefinition();
        const payload = buildCreateReleasePayload(definition, undefined, 'production', []);
        assert.deepEqual(payload.connectionTypes, definition.connectionTypes);
        assert.deepEqual(payload.compatibility, definition.compatibility);
    });

    test('a model gaining a connection type is a new release, not a duplicate', () => {
        const hashOf = (definition: EnergyAppPackageDefinition) =>
            hashReleaseDefinition(buildCreateReleasePayload(definition, undefined, 'production', []));
        const before = heatpumpDefinition();
        const after = heatpumpDefinition();
        after.compatibility[0].models[0].connectionTypes = [
            {type: EnergyAppPackageConnectionTypeEnum.ModbusTcp},
            {type: EnergyAppPackageConnectionTypeEnum.Http}
        ];
        assert.notEqual(hashOf(before), hashOf(after));
    });

    test('moving the recommendation is a new release, not a duplicate', () => {
        const hashOf = (definition: EnergyAppPackageDefinition) =>
            hashReleaseDefinition(buildCreateReleasePayload(definition, undefined, 'production', []));
        const before = heatpumpDefinition();
        const after = heatpumpDefinition({connectionTypes: [{type: EnergyAppPackageConnectionTypeEnum.ModbusTcp}]});
        assert.notEqual(hashOf(before), hashOf(after));
    });
});
