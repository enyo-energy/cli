/**
 * The onboarding surfaces added with SDK 1.82: the `appliance-select` block
 * (picking an appliance that already exists on the site, for dry-contact apps)
 * and connection types (a guide limited to one, and `connectionType` on every
 * request of a run). Each test builds its own small guide against an in-memory
 * app, like `consent-and-new-blocks.test.ts`.
 */
import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {
    EnergyAppPackageConnectionTypeEnum,
    EnyoApplianceTypeEnum,
    EnyoOnboardingV2BlockType,
    EnyoOnboardingV2DynamicKind,
    EnyoOnboardingV2StartVariant,
    EnyoOnboardingV2TargetType,
    EnyoOnboardingV2TransitionSourceKind,
} from '@enyo-energy/energy-app-sdk';
import type {
    EnyoOnboardingV2ApplianceSelectRequest,
    EnyoOnboardingV2Block,
    EnyoOnboardingV2DynamicRequest,
    EnyoOnboardingV2Guide,
    EnyoOnboardingV2Target,
} from '@enyo-energy/energy-app-sdk';
import {createMockSdk} from './mock-sdk.js';
import type {LoadedApp} from './app-loader.js';
import {RunStore} from './run-store.js';
import {SIMULATED_SITE_APPLIANCES, simulatedAppliancesFor} from './simulated-world.js';

const t = (de: string, en = de) => [
    {language: 'de' as const, value: de},
    {language: 'en' as const, value: en},
];

/** A guide whose first step holds `block`, each outcome leading to `after-<id>`. */
const guideAround = (
    block: EnyoOnboardingV2Block,
    outcomeIds: string[],
    extra: Partial<EnyoOnboardingV2Guide> = {}
): EnyoOnboardingV2Guide => ({
    title: t('Test'),
    startVariant: EnyoOnboardingV2StartVariant.ManualSetup,
    requiresNetworkScan: false,
    startStepId: 'ask',
    steps: [
        {
            id: 'ask',
            name: 'ask',
            title: t('Frage'),
            blocks: [block],
            transitions: outcomeIds.map(id => ({
                id: `t-${id}`,
                source: {kind: EnyoOnboardingV2TransitionSourceKind.Outcome, blockId: block.id, outcomeId: id},
                target: {type: EnyoOnboardingV2TargetType.Step, stepId: `after-${id}`},
            })),
        },
        ...outcomeIds.map(id => ({
            id: `after-${id}`,
            name: `after-${id}`,
            title: t(id),
            blocks: [{id: `text-${id}`, type: EnyoOnboardingV2BlockType.Text, text: t(id)}] as EnyoOnboardingV2Block[],
            transitions: [{
                id: `done-${id}`,
                source: {kind: EnyoOnboardingV2TransitionSourceKind.Continue} as const,
                target: {type: EnyoOnboardingV2TargetType.Success} as const,
            }],
        })),
    ],
    ...extra,
} as EnyoOnboardingV2Guide);

/** A one-step guide that shows `blocks` and leaves to `target` on continue. */
const oneStepGuide = (
    blocks: EnyoOnboardingV2Block[],
    target: EnyoOnboardingV2Target,
    extra: Partial<EnyoOnboardingV2Guide> = {}
): EnyoOnboardingV2Guide => ({
    title: t('Test'),
    startVariant: EnyoOnboardingV2StartVariant.ManualSetup,
    requiresNetworkScan: false,
    startStepId: 'only',
    steps: [{
        id: 'only',
        name: 'only',
        title: t('Schritt'),
        blocks,
        transitions: [{id: 'go', source: {kind: EnyoOnboardingV2TransitionSourceKind.Continue}, target}],
    }],
    ...extra,
} as EnyoOnboardingV2Guide);

const appFor = (guides: EnyoOnboardingV2Guide[]): LoadedApp => ({
    packageName: 'test',
    cwd: process.cwd(),
    entryPath: 'dist/index.js',
    files: [],
    consents: [],
    mock: createMockSdk(),
    guides,
    answer: 'guides',
    validation: {result: {ok: true, errors: [], warnings: []}, guides: []},
    logs: [],
    reload: async () => undefined,
} as LoadedApp);

const applianceBlock = (overrides: Record<string, unknown> = {}): EnyoOnboardingV2Block => ({
    id: 'target',
    type: EnyoOnboardingV2BlockType.ApplianceSelect,
    headline: t('Wärmepumpe auswählen', 'Select the heat pump'),
    outcomes: [
        {id: 'ok', value: 'selected', label: t('Ausgewählt')},
        {id: 'none', value: 'not-found', label: t('Nicht dabei')},
    ],
    ...overrides,
} as EnyoOnboardingV2Block);

describe('appliance-select', () => {
    it('lists the site appliances, narrowed by applianceTypes', () => {
        assert.equal(simulatedAppliancesFor().length, SIMULATED_SITE_APPLIANCES.length);
        assert.deepEqual(simulatedAppliancesFor([EnyoApplianceTypeEnum.Heatpump]).map(a => a.id), ['sim-heatpump']);
        assert.equal(simulatedAppliancesFor([EnyoApplianceTypeEnum.Heatpump, EnyoApplianceTypeEnum.Charger]).length, 2);
        // An empty filter offers nothing — it is not "every type".
        assert.equal(simulatedAppliancesFor([]).length, 0);
    });

    it('is the step\'s picker, and the render model carries its filter', async () => {
        const app = appFor([guideAround(applianceBlock({applianceTypes: [EnyoApplianceTypeEnum.Heatpump]}), ['ok', 'none'])]);
        const store = new RunStore(app);
        const run = store.createRun(0);

        const view = await store.view(run.id);
        assert.equal(view.decisionBlockId, 'target');
        const input = view.renderModel.input;
        assert.equal(input.kind, 'picker');
        assert.ok(input.kind === 'picker');
        assert.equal(input.picker, 'appliance-select');
        assert.deepEqual(input.applianceTypes, ['Heatpump']);
        assert.equal(input.includeOwnAppliances, false);

        const picker = view.pickers.target;
        assert.equal(picker.kind, 'appliance-select');
        assert.deepEqual(picker.candidates.map(candidate => candidate.key), ['sim-heatpump']);
        assert.equal(picker.candidates[0].title, 'Wärmepumpe');
        assert.deepEqual(picker.candidates[0].badges, ['Heatpump']);
        // The lone match is highlighted, never committed.
        assert.equal(picker.preselectedKey, 'sim-heatpump');
    });

    it('hands the picked appliance to the handler, binds the run to the answer and takes `selected`', async () => {
        const app = appFor([guideAround(applianceBlock({applianceTypes: [EnyoApplianceTypeEnum.Heatpump]}), ['ok', 'none'])]);
        let request: EnyoOnboardingV2ApplianceSelectRequest | undefined;
        await app.mock.instance.useOnboardingV2().registerApplianceSelectHandler(async received => {
            request = received;
            // A handler edits the appliance it saves; the site must not change under the simulator.
            received.appliance.customName = 'mutated by the app';
            return {requestId: received.requestId, applianceIds: ['shelly-sg-ready-0']};
        });
        const store = new RunStore(app);
        const run = store.createRun(0, {connectionType: EnergyAppPackageConnectionTypeEnum.DryContact});

        const resolution = await store.pick(run.id, 'target', 'sim-heatpump', true);

        assert.equal(request?.appliance.id, 'sim-heatpump');
        assert.equal(request?.appliance.type, EnyoApplianceTypeEnum.Heatpump);
        assert.equal(request?.blockId, 'target');
        assert.equal(request?.stepName, 'ask');
        assert.equal(request?.autoSelected, true);
        assert.equal(request?.connectionType, EnergyAppPackageConnectionTypeEnum.DryContact);
        assert.equal(SIMULATED_SITE_APPLIANCES[0].customName, undefined);

        assert.equal(resolution.source, 'app');
        assert.deepEqual(resolution.applianceIds, ['shelly-sg-ready-0']);
        const after = await store.view(run.id);
        assert.equal(after.step?.name, 'after-ok');
        assert.equal(after.context.applianceId, 'shelly-sg-ready-0');
        assert.equal(after.context.pickedApplianceId, 'sim-heatpump');
        // Recorded as the block's input value, as the host does.
        assert.equal(after.inputs.target, 'sim-heatpump');
    });

    it('still takes `selected` without a handler, linking nothing', async () => {
        const app = appFor([guideAround(applianceBlock(), ['ok', 'none'])]);
        const store = new RunStore(app);
        const run = store.createRun(0);

        const resolution = await store.pick(run.id, 'target', 'sim-wallbox');

        assert.equal(resolution.source, 'no-handler');
        assert.deepEqual(resolution.applianceIds, []);
        assert.match(resolution.note ?? '', /links nothing/);
        const after = await store.view(run.id);
        assert.equal(after.step?.name, 'after-ok');
        assert.equal(after.context.applianceId, undefined);
        assert.equal(after.inputs.target, 'sim-wallbox');
    });

    it('treats a rejecting handler as an empty answer', async () => {
        const app = appFor([guideAround(applianceBlock(), ['ok', 'none'])]);
        await app.mock.instance.useOnboardingV2().registerApplianceSelectHandler(async () => {
            throw new Error('relay offline');
        });
        const store = new RunStore(app);
        const run = store.createRun(0);

        const resolution = await store.pick(run.id, 'target', 'sim-heatpump');

        assert.equal(resolution.source, 'rejected');
        assert.equal((await store.view(run.id)).step?.name, 'after-ok');
    });

    it('refuses an appliance its filter leaves out', async () => {
        const app = appFor([guideAround(applianceBlock({applianceTypes: [EnyoApplianceTypeEnum.Charger]}), ['ok', 'none'])]);
        const store = new RunStore(app);
        const run = store.createRun(0);
        await assert.rejects(() => store.pick(run.id, 'target', 'sim-heatpump'), /filter leaves it out/);
    });

    it('records register and deregister in the mock SDK', async () => {
        const mock = createMockSdk();
        const onboarding = mock.instance.useOnboardingV2();
        await onboarding.registerApplianceSelectHandler(async request => ({requestId: request.requestId, applianceIds: []}));
        assert.ok(mock.state.applianceSelectHandler);
        await onboarding.deregisterApplianceSelectHandler();
        assert.equal(mock.state.applianceSelectHandler, undefined);
        assert.deepEqual(
            mock.state.calls.map(call => call.method).filter(method => method.includes('ApplianceSelect')),
            ['useOnboardingV2().registerApplianceSelectHandler', 'useOnboardingV2().deregisterApplianceSelectHandler']
        );
    });
});

describe('connection types', () => {
    const dynamicBlock = {id: 'ip', type: EnyoOnboardingV2BlockType.Dynamic, kind: EnyoOnboardingV2DynamicKind.DeviceIp} as EnyoOnboardingV2Block;
    const success = {type: EnyoOnboardingV2TargetType.Success} as EnyoOnboardingV2Target;

    it('passes the run\'s connection type on every request', async () => {
        const app = appFor([oneStepGuide([dynamicBlock], success)]);
        let request: EnyoOnboardingV2DynamicRequest | undefined;
        await app.mock.instance.useOnboardingV2().registerDynamicValueHandler(async received => {
            request = received;
            return {requestId: received.requestId, kind: received.kind, value: '192.168.178.20'};
        });
        const store = new RunStore(app);
        const run = store.createRun(0, {connectionType: EnergyAppPackageConnectionTypeEnum.ModbusTcp});

        await store.view(run.id);

        assert.equal(request?.connectionType, EnergyAppPackageConnectionTypeEnum.ModbusTcp);
    });

    it('leaves connectionType out when the run has none', async () => {
        const app = appFor([oneStepGuide([dynamicBlock], success)]);
        let request: EnyoOnboardingV2DynamicRequest | undefined;
        await app.mock.instance.useOnboardingV2().registerDynamicValueHandler(async received => {
            request = received;
            return null;
        });
        const store = new RunStore(app);
        await store.view(store.createRun(0).id);
        assert.ok(request);
        assert.equal(request.connectionType, undefined);
    });

    it('lets a guide limited to one connection type fix it, and refuses another', () => {
        const app = appFor([oneStepGuide([], success, {connectionType: EnergyAppPackageConnectionTypeEnum.Cloud})]);
        const store = new RunStore(app);

        assert.equal(store.createRun(0).context.connectionType, EnergyAppPackageConnectionTypeEnum.Cloud);
        assert.equal(store.summaries()[0].connectionType, EnergyAppPackageConnectionTypeEnum.Cloud);
        assert.throws(
            () => store.createRun(0, {connectionType: EnergyAppPackageConnectionTypeEnum.ModbusTcp}),
            /covers connection type 'cloud' only/
        );
    });

    it('hands off to the guide for the run\'s connection type', async () => {
        const handoff = {type: EnyoOnboardingV2TargetType.StartVariant, variant: EnyoOnboardingV2StartVariant.DeviceNotFound} as EnyoOnboardingV2Target;
        const forVariant = (connectionType?: EnergyAppPackageConnectionTypeEnum) =>
            oneStepGuide([], success, {startVariant: EnyoOnboardingV2StartVariant.DeviceNotFound, ...(connectionType ? {connectionType} : {})});
        const app = appFor([
            oneStepGuide([], handoff),
            forVariant(EnergyAppPackageConnectionTypeEnum.Cloud),
            forVariant(),
            forVariant(EnergyAppPackageConnectionTypeEnum.ModbusTcp),
        ]);
        const store = new RunStore(app);
        const ended = async (connectionType?: EnergyAppPackageConnectionTypeEnum) => {
            const run = store.createRun(0, connectionType ? {connectionType} : undefined);
            store.answer(run.id, {kind: EnyoOnboardingV2TransitionSourceKind.Continue});
            return store.view(run.id);
        };

        assert.equal((await ended(EnergyAppPackageConnectionTypeEnum.ModbusTcp)).handoffGuideIndex, 3);
        assert.equal((await ended(EnergyAppPackageConnectionTypeEnum.Cloud)).handoffGuideIndex, 1);
        // No guide for http: the one for every type.
        assert.equal((await ended(EnergyAppPackageConnectionTypeEnum.Http)).handoffGuideIndex, 2);
        // Without a chosen type, a guide limited to one is never offered.
        assert.equal((await ended()).handoffGuideIndex, 2);
    });
});
