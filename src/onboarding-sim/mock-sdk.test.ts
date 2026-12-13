import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {EnergyAppStateEnum} from '@enyo-energy/energy-app-sdk/dist/enyo-energy-app-sdk.js';
import {createMockSdk} from './mock-sdk.js';
import {SIMULATED_NETWORK_DEVICE, SIMULATED_NETWORK_DEVICES} from './simulated-world.js';

describe('createMockSdk', () => {
    it('answers every unstubbed package method with an empty list', async () => {
        const {instance, state} = createMockSdk();

        assert.deepEqual(await instance.useAppliances().getAppliances(), []);
        assert.deepEqual(await instance.useNetworkDevices().getNetworkDevices(), []);
        assert.ok(state.calls.some(call => call.method === 'useNetworkDevices().getNetworkDevices'));
    });

    it('answers single-appliance lookups with null — the app owns no appliance', async () => {
        const {instance, state} = createMockSdk();

        assert.equal(await instance.useAppliances().getById('sim-heatpump'), null);
        assert.equal(await instance.useAppliances().getDryContactLink('shelly-ch-0'), null);
        assert.deepEqual(await instance.useAppliances().listDryContactLinks(), []);
        assert.ok(state.calls.some(call => call.method === 'useAppliances().getDryContactLink'));
    });

    it('reports an uncongested grid and hands back a working unsubscribe', async () => {
        const {instance, state} = createMockSdk();
        const bottlenecks = instance.useGridBottlenecks();

        assert.deepEqual(await bottlenecks.getGridBottlenecks(), []);
        const unsubscribe = bottlenecks.onGridBottleneckChanged(() => undefined);
        assert.equal(typeof unsubscribe, 'function');
        unsubscribe();
        assert.ok(state.calls.some(call => call.method === 'useGridBottlenecks().unsubscribe'));
    });

    it('accepts forecast accuracy on both the new and the deprecated API', () => {
        const {instance, state} = createMockSdk();
        assert.doesNotThrow(() => instance.useDiagnostics().publishForecastAccuracy({mode: 'daily-summary', scores: []} as never));
        assert.doesNotThrow(() => instance.useForecastAccuracy().publishDayScores([]));
        assert.ok(state.calls.some(call => call.method === 'useDiagnostics().publishForecastAccuracy'));
        assert.ok(state.calls.some(call => call.method === 'useForecastAccuracy().publishDayScores'));
    });

    it('hands out OCPP connection details in both flavours', async () => {
        const {instance} = createMockSdk();
        const details = await instance.useOcpp().getAvailableConnectionDetails();

        // An installer types one of these into a charger, so both have to be a
        // complete, plausible URL — half a URL is worse than none.
        assert.match(details.cloud!.url, /^wss:\/\/[^/]+\/ocpp\/[^/]+\/[^/]+$/);
        assert.equal(details.cloud!.secure, true);
        assert.match(details.local!.url, /^ws:\/\/\d+\.\d+\.\d+\.\d+\/ocpp\/[^/]+$/);
        assert.equal(details.local!.port, 80);
    });

    it('answers OCPP\'s synchronous reads inline rather than with a promise', () => {
        const {instance} = createMockSdk();
        assert.deepEqual(instance.useOcpp().getConnectedChargePoints(), []);
        assert.equal(instance.useOcpp().getChargePoint('cp-1'), undefined);
    });

    it('serves the simulated LAN, findable by the ids the host hands out', async () => {
        const {instance} = createMockSdk();
        const devices = await instance.useNetworkDevices().getDevices();

        // More than one, because a device-select block is a screen for telling
        // one entry from another — a LAN of one can only demonstrate the skip.
        assert.equal(devices.length, SIMULATED_NETWORK_DEVICES.length);
        assert.ok(devices.length > 1);
        devices.forEach(device => assert.match(device.ipAddress, /^\d+\.\d+\.\d+\.\d+$/));
        assert.equal(
            await instance.useNetworkDevices().getDevice(SIMULATED_NETWORK_DEVICE.id),
            SIMULATED_NETWORK_DEVICE
        );
        assert.equal(await instance.useNetworkDevices().getDevice('someone-else'), null);
    });

    it('filters the device list by access status the way the real one does', async () => {
        const {instance} = createMockSdk();
        assert.equal(
            (await instance.useNetworkDevices().getDevices({accessStatus: 'granted'})).length,
            SIMULATED_NETWORK_DEVICES.length
        );
        assert.equal((await instance.useNetworkDevices().getDevices({accessStatus: 'denied'})).length, 0);
    });

    it('grants device access, so a run never stalls on a permission dialog', async () => {
        const {instance} = createMockSdk();
        assert.deepEqual(
            await instance.useNetworkDevices().requestDeviceAccess(SIMULATED_NETWORK_DEVICE.id),
            {status: 'granted'}
        );
    });

    it('keeps the onboarding v2 handlers the app registers', async () => {
        const {instance, state} = createMockSdk();
        const handler = async () => null;

        await instance.useOnboardingV2().registerOnboardingGuidesHandler(handler);
        assert.equal(state.guidesHandler, handler);

        await instance.useOnboardingV2().deregisterOnboardingGuidesHandler();
        assert.equal(state.guidesHandler, undefined);
    });

    it('keeps the two picker handlers apart — a peer is not a network device', async () => {
        const {instance, state} = createMockSdk();
        const onDevices = async () => ({requestId: 'r', applianceIds: ['a-1']});
        const onPeer = async () => ({requestId: 'r', applianceIds: ['a-2']});

        await instance.useOnboardingV2().registerDeviceSelectHandler(onDevices);
        await instance.useOnboardingV2().registerEebusDeviceSelectHandler(onPeer);
        assert.equal(state.deviceSelectHandler, onDevices);
        assert.equal(state.eebusDeviceSelectHandler, onPeer);

        // Deregistering one leaves the other registered: an app that onboards
        // both kinds registers both, and neither is a fallback for the other.
        await instance.useOnboardingV2().deregisterDeviceSelectHandler();
        assert.equal(state.deviceSelectHandler, undefined);
        assert.equal(state.eebusDeviceSelectHandler, onPeer);
    });

    it('records the run actions an app asks for', async () => {
        const {instance, state} = createMockSdk();
        await instance.useOnboardingV2().completeOnboardingRun('a-guide', {applianceId: 'appliance-1'});
        assert.deepEqual(state.runActions, [
            {action: 'completeOnboardingRun', args: ['a-guide', {applianceId: 'appliance-1'}]},
        ]);
    });

    it('stores what the app saved so a reload of the same run sees it', async () => {
        const {instance} = createMockSdk();
        await instance.useStorage().save('state', {setupCompleted: true});
        assert.deepEqual(await instance.useStorage().load('state'), {setupCompleted: true});
        assert.deepEqual(await instance.useStorage().listKeys(), ['state']);
        assert.equal(await instance.useStorage().load('never-written'), null);
    });

    it('blocks the network unless the simulator was started with --allow-network', async () => {
        const {instance} = createMockSdk();
        await assert.rejects(
            () => instance.useFetch()('https://example.invalid'),
            /Network access is blocked/
        );
    });

    it('swallows intervals so a booted app does not keep polling', () => {
        const {instance, state} = createMockSdk();
        let ticks = 0;
        instance.useInterval().createInterval('1s', () => {
            ticks += 1;
        });
        assert.equal(ticks, 0);
        assert.ok(state.calls.some(call => call.method === 'useInterval().createInterval'));
    });

    it('keeps the app state the app reported', () => {
        const {instance, state} = createMockSdk();
        instance.updateEnergyAppState(EnergyAppStateEnum.Running);
        assert.equal(state.energyAppState, EnergyAppStateEnum.Running);
    });

    it("hands out eebus' sub-packages, not functions, so a listener registers", async () => {
        const {instance, state} = createMockSdk();
        const eebus = instance.useEebus();
        const id = eebus.devices.listenForConnectionStatusChange(() => {});
        assert.equal(typeof id, 'string');
        eebus.devices.removeListener(id);
        assert.deepEqual(await eebus.devices.getPairedDevices(), []);
        assert.equal(typeof eebus.useCases.lpc('ski').setLimit, 'function');
        assert.ok(
            state.calls.some(call => call.method === 'useEebus().devices.listenForConnectionStatusChange')
        );
    });

    it('never looks like a thenable, so awaiting a package does not hang', async () => {
        const {instance} = createMockSdk();
        const settings = await instance.useSettings();
        assert.equal(typeof settings, 'object');
    });
});
