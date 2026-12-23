# Enyo CLI
The Enyo CLI is a npm-based cli to publish and deploy your Enyo Energy Apps to our store.

## Authorization
You need a Developer Org to use the Enyo CLI. Reach out to info@enyo-energy.de to get your Developer Org.
If you own a verified Developer Org, you can create a new API key and use this one by providing the `--api-key <API KEY>` argument to your call.

## Installation
To install the Enyo CLI, run:
```bash
npm install -g @enyo-energy/cli
```

To install the Enyo CLI locally in your project, run:
```bash
npm run build
npm link
```

## Usage
To see all available commands, run:
```bash
enyo --help
```
## Releasing

```bash
npx rsbuild build
enyo release --api-key <API KEY>
```

The CLI refuses a release that would change nothing. Before it asks for release notes
it fingerprints two things and compares them with what the channel already carries:

- the **contents** of `dist` — every file's path and digest, not the tarball, which
  carries timestamps and differs on every build;
- the **package definition** as it goes over the wire, minus the release notes and the
  internal description.

Both equal to the latest release on that channel means the release is skipped and the
command exits non-zero — in CI too, which is where a no-op release is most likely to
go unnoticed. It matters because a new version number is all a device compares: the
whole fleet would download and reinstall identical bytes and restart your app for it.

Changing only the release note counts as unchanged. Publish anyway with `--force`,
which is also what you want after an upload died halfway, for a rollback reissue, and
when promoting the same build to another channel.

| Option | Meaning |
| --- | --- |
| `--channel <channel>` | `production` (default) or `staging` |
| `--release-notes <file>` | JSON file with `{"de": "…", "en": "…"}`, skipping the prompt |
| `--force` | Publish even when nothing changed |
| `--signing-key <path>` | Sign with this org key (see [Signing releases](#signing-releases)) |
| `--no-sign` | Release unsigned even when a signing key is configured |
| `-f, --file <file>` | Release one specific config instead of every `*.package.ts` |

With several `*.package.ts` files, an unchanged one is skipped and the others are still
released; the command reports which were skipped and exits non-zero.

### Manual setup guide (`onboardingGuide`)

A package can declare one static onboarding v2 guide in its definition, used for
pre-app onboarding; it is not one of the guides your app returns at
runtime, and the host never offers it. Before anything reaches the registry the CLI
checks it with the SDK's `validatePackageOnboardingGuide()` and aborts on errors:
`startVariant: 'manual-setup'`, an explicit `requiresNetworkScan: false`, no scans,
device pickers, device tests or dynamic blocks, no `start-variant` targets, no
`applianceId` / `vendorId` / `modelIds`, plain JSON only, and every image block's `file`
declared in `files`. The guide is part of the package definition fingerprint, so a
release that only changes the guide is not refused as unchanged.

Walk it before you release with `enyo onboarding-sim` (see below).

### Subscription plans (`subscriptionPlans`)

A package can declare paid plans (SDK ≥ 1.36); enyo sells them from the release on —
the app's offer screen, checkout and renewals. Before anything reaches the registry the
CLI checks them with the SDK's `validatePackageSubscriptionPlans()` — the same check the
API runs — and aborts on errors: unique kebab-case `planKey`s, at least one positive net
price per plan with at most two decimals and one price per currency, a positive whole
`trialDays` and none on a `one-time` plan, a `de` and an `en` store entry with `title`
and `shortDescription`, and the `Subscriptions` permission. The release then lists each
plan, e.g. `💳 premium — yearly, 83.19 EUR net, 30 days trial`.

- **Prices are net** (`amountWithoutTax`). Customers are shown gross, i.e. +19 % VAT.
- **Plans are sold per hub** (device): each purchase covers the app on one device.
- **Per-unit plans** (`pricingModel: 'per-unit'`) are billed per unit the app reports at
  runtime with `useSubscriptions().setUnits()`, and cannot be bought before the app has
  reported one.
- **Dropping all plans** in a later release makes the app free for new purchases;
  existing subscriptions keep running.

Plans are part of the package definition fingerprint, so a release that only changes a
price is not refused as unchanged. A price change applies to new purchases only.

#### Offer screen (SDK ≥ 1.45)

How enyo presents the plans is declared next to them and sent with the release:

- `subscriptionFeatures` — the feature catalog: a kebab-case `featureKey`, an optional
  icon from `EnyoSubscriptionOfferIconEnum` and a translated title and description.
- `includedFeatures` on each plan — feature keys, or `{featureKey, value}` for a value
  such as „bis zu 5 Fahrzeuge"; `highlight` (`recommended`, `best-value`,
  `most-popular`) on at most one plan.
- `subscriptionFreeTier` — what the app offers for free; only with
  `subscriptionMode: 'optional'`.
- `subscriptionOfferScreen.blocks` — `hero`, `features`, `comparison` (free tier vs.
  plans), `hint` (e.g. `kind: 'pricing-reason'`) and at most one `plans` block.

The same `validatePackageSubscriptionPlans()` call checks all of it, and the release
prints a summary, e.g. `🛍️ Offer screen declared — 3 features, free tier, blocks: hero →
comparison → hint → plans`.

### Consents (`consents`)

SDK 1.80 lets a package declare the consents a person agrees to — checkbox label,
dialog title, full legal text, whether it is required and who may give it (customer,
installer or both). Guides ask for them by key (a `consent` block, or `consentKeys` on
an additional-setup block), and the app reads the answers with `useConsent()`.

`enyo release` and `enyo draft-release` check them with the SDK's
`validatePackageConsents()` and abort on errors. Warnings, such as a required consent
only the installer may give, are printed and do not block. The release prints a summary,
e.g. `🔏 1 consent(s): backup-and-developer-mode v1 (required, customer+installer)`.
Consents are part of the release fingerprint, so a new consent `version` is always a
new release. Bump the version whenever the meaning of the text changes, because earlier
answers stop counting.

`enyo onboarding-sim` validates guides against the declared consents (an unknown
`consentKey` is an error), renders consent checkboxes with their legal text, and lets
you act as installer or customer, or tick consents directly as the customer would in
their own app.

### Compatibility (`compatibility`, `connectionTypes`)

The vendors and models a package declares are what enyo shows as "works with this
device" — in the Store, in onboarding and to sales. SDK 1.82 adds **connection types**
(`EnergyAppPackageConnectionTypeEnum`: `cloud`, `modbus-tcp`, `modbus-rtu`, `http`,
`mqtt`, `eebus`, `ocpp`, `dry-contact`). When several apps support the same model, the
user chooses between them by connection type. Declare them on the package
(`connectionTypes`); a vendor or model that connects differently declares its own list.
Models can also carry `unsupportedFeatures`, `verification`, `customerNote` and
`gridOperatorControlInterfaces` (§14a).

Since SDK 1.84 each entry is an `EnergyAppPackageConnectionOption` instead of a bare
type: `type`, optionally `recommended: true` (at most one per list; recommended options
are offered first), and what this connection adds on top of the model —
`requirements`, `limitations` and `unsupportedFeatures`:

```ts
connectionTypes: [
    {type: EnergyAppPackageConnectionTypeEnum.ModbusTcp, recommended: true},
    {
        type: EnergyAppPackageConnectionTypeEnum.Cloud,
        requirements: [EnergyAppModelRequirementEnum.VendorCloudAccount],
        limitations: [EnergyAppModelLimitationEnum.DelayedReadings],
    },
],
```

A package still using the old form (`connectionTypes: [EnergyAppPackageConnectionTypeEnum.ModbusTcp]`)
no longer compiles against SDK 1.84, and `enyo release` rejects it.

SDK 1.85 and 1.86 add comparison data for the Store, comparisons and sales. All of it is
optional:

- `readingIntervalSeconds` — how often fresh values arrive, on the model or per connection
  option (the option's wins; a vendor cloud is usually slower than Modbus TCP). Declare it
  whenever `DelayedReadings` is.
- `readableTemperatures` (`EnergyAppModelTemperatureEnum`: `outdoor`, `flow`, `return`,
  `room`, `domestic-hot-water`, `buffer-tank`).
- `featureNotes` / `requirementNotes` — a short qualifier per feature or requirement, one
  entry per language (e.g. `bis 60 °C`, `ISG web`); up to 60 characters, anything longer
  belongs in `customerNote`. Connection options can carry their own `requirementNotes`.
- `systemType` for inverters and batteries (`pv-inverter`, `hybrid-inverter`, `all-in-one`,
  `ac-retrofit-battery`, `plug-in-battery`).
- `featuresRequiringAccessory` (SDK 1.86) — features that only work with an extra accessory
  or controller; they show as "partially" supported. Every entry must also be in
  `features`. It replaces the model-wide `FeatureRequiresAccessory` limitation, which is
  now deprecated.

```ts
{
    modelName: 'Example HP 3',
    features: [EnergyAppModelFeatureEnum.HeatpumpSgReady, EnergyAppModelFeatureEnum.HeatpumpPowerModulation],
    featuresRequiringAccessory: [EnergyAppModelFeatureEnum.HeatpumpPowerModulation],
    featureNotes: {
        [EnergyAppModelFeatureEnum.HeatpumpPowerModulation]: [
            {language: 'de', value: 'mit WPM-Regler'},
            {language: 'en', value: 'with WPM controller'},
        ],
    },
    readableTemperatures: [EnergyAppModelTemperatureEnum.Flow, EnergyAppModelTemperatureEnum.Return],
    readingIntervalSeconds: 10,
}
```

`enyo release` and `enyo draft-release` check the list with the SDK's
`validatePackageCompatibility()` and abort on errors, such as an unknown connection type,
a bare type instead of an option object, more than one `recommended` option in a list,
a feature listed in both `features` and `unsupportedFeatures`, a
`featuresRequiringAccessory` entry missing from `features`, or a `readingIntervalSeconds`
that is not a positive number. Warnings are printed and do not block. Examples: no
connection type declared anywhere, `cloud` without the `VendorCloudAccount` requirement,
a `deviceDetection` method without a matching connection type, `DelayedReadings` without
a `readingIntervalSeconds`, a note longer than 60 characters, or the deprecated
`FeatureRequiresAccessory` limitation. The release prints a summary, e.g.
`🔌 Compatibility: 1 vendor(s), 2 model(s) · connection types: modbus-tcp, http`. The
whole list is part of the release fingerprint, so a model that gains a connection type
(or whose recommendation, reading interval or notes change) is always a new release.

### Device visuals (`sceneVisuals`, `modelImage`) (SDK ≥ 1.95, preview)

Two optional ways to show your customers their own device instead of a generic one,
both still marked experimental in the SDK:

- `sceneVisuals` on the package — renderings for the enyo house scene, one per
  appliance type (`Heatpump`, `Storage`, `Inverter`, `Charger`), optionally limited to
  vendors and models from `compatibility` via `match`, with a `default` and an optional
  `winter` image, an `anchor` and `renderKit: 'enyo-scene-v1'`. An appliance can also
  name one at runtime in `metadata.sceneVisualName`.
- `modelImage` on a compatibility model — a front view for onboarding and the Store
  (`{file, renderKit: 'enyo-model-v1'}`).

```ts
files: [
    definePublicFile({name: 'acme-hp', path: './assets/scene/acme-hp.webp'}),
    definePublicFile({name: 'acme-hp3-front', path: './assets/models/acme-hp3-front.webp'}),
],
compatibility: [{vendorName: 'Acme', models: [{
    modelName: 'HP 3',
    features: [EnergyAppModelFeatureEnum.HeatpumpSgReady],
    modelImage: {file: 'acme-hp3-front', renderKit: 'enyo-model-v1'},
}]}],
sceneVisuals: [{
    name: 'acme-hp',
    applianceType: EnyoApplianceTypeEnum.Heatpump,
    match: [{vendorName: 'Acme'}],
    images: {default: 'acme-hp'},
    anchor: {x: 107, y: 270},
    renderKit: 'enyo-scene-v1',
}],
```

Every image is a public file from `files`, uploaded on release like any other.
`enyo release` and `enyo draft-release` check the declarations with the SDK's
`validatePackageSceneVisuals()` and `validatePackageModelImages()` and abort on errors:
a file not declared in `files` or not WebP, an unknown render kit, a scene visual for a
type without a spot in the scene, a duplicate or non-kebab-case name, a `match` naming
a vendor or model missing from `compatibility` or matched twice, or a negative anchor.
The CLI does not measure the image files yet (size, transparency, anchor inside the
image), because the render kits are not final. Both declarations are part of the
release fingerprint, so a new rendering or a moved anchor is always a new release.

## Signing releases

The enyo Box verifies who built an app: each release can carry a signature by your
developer org's own key, certified by enyo. **Signing is optional for now and will
become mandatory**; until then an unsigned release goes out as before, and the CLI
prints one line saying so.

### 1. Create a key

```bash
enyo keys create --name laptop-anna --api-key <API KEY>
```

The CLI generates a P-256 key on your machine and sends enyo only a certificate
request signed by that key. The key never leaves your machine; back it up yourself.
It is written to `~/.enyo/signing/<registry host>/<name>.key.pem` (file `0600`,
directory `0700`), or to `--key <path>`. The command prints the key's fingerprint
(RFC 7638 thumbprint).

- **First key of your org:** enyo confirms it out of band. An operator contacts your
  org and compares the fingerprint, so keep it at hand.
- **Further keys:** when a certified key of your org is already on this machine, it
  co-signs the request automatically and no extra check is needed.

### 2. Fetch the certificate

```bash
enyo keys list --api-key <API KEY>
```

Shows your org's keys and open requests. For every issued request whose key is on
this machine, it stores `<name>.cert.pem` and `<name>.chain.pem` next to the key.
`enyo keys fetch --api-key <API KEY>` stores them without the overview;
`enyo keys fetch <requestId> … [--key <path>]` for one request.

### 3. Release

`enyo release` signs automatically. It uses, in this order:

1. `--signing-key <path>`;
2. the environment variable `ENYO_SIGNING_KEY` (a path);
3. the single key with a valid certificate in `~/.enyo/signing/<registry host>/`. With
   several, name one with `--signing-key`.

The certificate and chain are the `.cert.pem` / `.chain.pem` files next to the key, or
`ENYO_SIGNING_CERT` / `ENYO_SIGNING_CHAIN` (paths).

#### In CI (e.g. GitHub Actions): one secret

Create a key just for CI (`enyo keys create --name ci …`, then `enyo keys fetch …`) and
export it as one PEM with key, certificate and chain into a secret:

```bash
enyo keys export ci | gh secret set ENYO_SIGNING_KEY
rm ~/.enyo/signing/<registry host>/ci.*        # the secret is the only copy now
```

`ENYO_SIGNING_KEY` may hold that PEM itself, so the workflow needs no files:

```yaml
- run: enyo release --api-key "${{ secrets.ENYO_API_KEY }}"
  env:
    ENYO_SIGNING_KEY: ${{ secrets.ENYO_SIGNING_KEY }}
```

`--signing-key <file>` also takes such an exported file.

The CLI refuses to sign with an expired certificate or with one that belongs to a
different key. `--no-sign` releases unsigned.

What is signed is a manifest of the release: package, org, version number, channel,
the SHA-256 of the uploaded bundle and the SHA-256 of every file in it. The Box checks
it on download and before every start.

### Revoke a key

```bash
enyo keys revoke <keyId> --reason "laptop lost" --api-key <API KEY>
```

Only releases signed with that key are affected.

## Draft releases

Try a build on one enyo Box before you release it to everyone. **Only internal
developer orgs** may do this for now; the registry refuses other API keys.

```bash
npx rsbuild build
enyo draft-release --device <serial> --api-key <API KEY> [--debug [minutes]] [--logs] [--out [file]]
```

The CLI validates and packs the package exactly like `enyo release`, but asks for no
release notes, skips the unchanged check and uploads no logo. The draft goes to that
one box only and installs there as if it were the latest version — also when the app
is not installed on the box yet (it then waits for its configuration like any fresh
install). Nothing changes in the store or on any other box.

- **Version.** A draft carries the released version it builds on plus a counter, shown
  as `v42-draft.3`. It uses up no version number, so your releases keep counting
  without gaps.
- **Replaced by the next release.** The next regular release is higher than the
  draft's base version, so the box updates to it like every other box, and the draft
  is gone.
- **Crash fallback.** If the box has to reinstall the app — after a crash, or when its
  files are missing — it reinstalls the released version, not the draft.
- **Channel.** The draft runs on the channel the app is installed on at the box
  (production otherwise).

`--debug` keeps the app's debug lines on the box for that many minutes (60 when no
value is given) without changing the box's own log level, so they also reach the log
view. The box ends the window by itself, and a regular release that replaces the draft
ends it too. `--logs` streams the app's logs live from the box — opened before the
install starts, so the install and the first lines of the app are part of it — until
you press Ctrl+C. `--out` also appends them to a file (and implies `--logs`) — handy
when you want to read them later or hand them to a coding agent. Without a path it
writes `.enyo-logs/<serial>-<package>.log`; the CLI puts a `.gitignore` into
`.enyo-logs`, so the logs never end up in your repo. The file has one line per event
with the full ISO timestamp and the level as a word (`2026-11-12T10:00:00.000Z WARN  …`),
and each run starts with a `STREAM` line, so several runs in one file stay apart.

The CLI waits up to ten minutes for the box to report the draft and prints the
result, e.g. `✅ v42-draft.3 running on <serial>`.

Both also work on their own, for whatever version runs on the box:

```bash
enyo logs --device <serial> --api-key <API KEY> [--out [file]]
enyo debug-log --device <serial> --api-key <API KEY> [--minutes <1–1440> | --off]
```

With several `*.package.ts` files, pick the package with `-f <file>`.

## Device simulators

Your developer org's own device simulators — the scripted Modbus TCP / HTTP
devices you pick when you start a simulation — can be kept next to your app and
pushed with the same API key `enyo release` takes. Describe each one in a
`*.simulator.ts` (default export) or `*.simulator.json` file:

```ts
// fronius.simulator.ts
export default {
    name: 'Fronius Symo GEN24',      // unique per developer org — a push replaces the simulator of this name
    vendor: 'Fronius',
    model: 'Symo GEN24',
    description: 'Hybrid inverter, SunSpec over Modbus TCP',
    protocol: 'modbus-tcp',          // or 'http', 'ocpp', 'eebus'
    unitId: 1,                       // Modbus unit id, 1–247 (optional, default 1)
    hostname: 'fronius-symo',        // host name it answers under, one lower-case DNS label (optional, derived from name)
    script: './simulators/fronius.js', // .js / .mjs, at most 256 KB, relative to this file
};
```

```bash
enyo simulator push --api-key <API KEY>                  # every *.simulator.ts / *.simulator.json here
enyo simulator push --api-key <API KEY> -f fronius.simulator.ts
enyo simulator list --api-key <API KEY>
enyo simulator pull "Fronius Symo GEN24" --api-key <API KEY> [--out fronius.js] [--force]
enyo simulator delete "Fronius Symo GEN24" --api-key <API KEY>
```

A push packs each manifest with its script into a bundle (`simulator.json` and
the script, tar.gz — packed with the system `tar`, like `enyo release`) and
uploads it; the runtime keeps it in S3. It replaces the simulator in place:
fields you leave out are cleared, a push that changes nothing changes nothing,
and simulations that are already running keep the script they started with. `--simulation-runtime <url>` points
the commands at another runtime (default `https://runtime-mac-mini-01.enyo.energy`);
`--developer-org-id <id>` makes them refuse to act unless the API key belongs to
that org — useful in CI, where a dev key must never end up in prod.

`push` also takes `--upload-token <token>` instead of `--api-key`: a one-time
token an AI agent gets from the simulation runtime's MCP tool
`create_simulator_upload_token`, which answers the complete command to run. It
pushes one simulator (name it with `-f` when the folder holds several) and is
used up by a push that succeeds.

The script's API (`enyoSimulation.modbusTcp()`, `.httpApi()`, `.ocpp()`,
`.eebus()`, …) is documented in the simulation runtime; an EEBUS example is the
Vaillant heat pump in `enyo-energy/simulation-runtime` under `simulators/`.

## Onboarding v2 simulator
Walk your app's onboarding v2 guides in a browser, without a device:

```bash
npx rsbuild build   # or pass --build
enyo onboarding-sim
```

The command loads your built bundle (`dist/index.js`) against a **mock SDK**: every
`use*()` call answers empty — no appliances, no storage, no network — and `useFetch()`
is blocked unless you pass `--allow-network`. Your app still runs for real, so the
guides it returns and the handlers it registers are the ones a device would get.

Two things are *not* empty, because they are what an installer reads off the screen
and types into a device — a guide that shows an empty box for them cannot be walked:

- **OCPP connection details** (`useOcpp().getAvailableConnectionDetails()`) come back
  as a cloud/local pair in the shape the hub sends:
  `wss://api.enyo-energy.de/ocpp/<deviceSlug>/<packageSlug>` and
  `ws://<hub ip>/ocpp/<packageSlug>`.
- **Three devices on the simulated LAN** (`useNetworkDevices()`), from `192.168.178.42`,
  each with a MAC, open ports and access already granted, findable by the same ids the
  host hands your dynamic handler. They are detected through different channels
  (`mdns`, `modbus`, `eebus`), so a `device-select` block's `detectedAt` filter has
  something to narrow.
- **Three EEBUS peers**, one of which announces no device type — the case a
  `deviceTypes` filter has to exclude rather than wave through.

When your app answers `null` for a dynamic block, the simulator falls back the way
the cloud does: an `ocpp-url` slot gets the host-built URL, a `device-ip` slot gets
the run's device address — and stays empty when the run has no device, exactly as in
a `device-not-found` run. The UI labels which of the two filled the slot.

It then serves a local UI on <http://localhost:4600> that lists your guides by start
variant (`device-not-found`, `device-found-config`, `manual-setup`, `maintenance`,
`offline-reconnect`) and lets you walk any of them:

- **Choices, actions, inputs** — no hardware answers here, so you pick the outcome you
  want to walk. That is how a single guide is checked down each of its branches.
- **Dynamic blocks** call your `registerDynamicValueHandler`, and the UI says whether
  the value came from your app or was left unresolved.
- **Additional-setup blocks** call your `registerAdditionalSetupHandler` with the
  fields you filled in, and route on the verdict exactly as the device does —
  anything that is not a declared outcome falls back to the reserved `failed` branch.
- **Picker blocks** (`device-select`, `eebus-device-select`, `zigbee-pairing`,
  `appliance-select`) render their list on step entry, filtered by `detectedAt` /
  `deviceTypes` / `manufacturerNames` and `modelIds` / `applianceTypes`, and call your
  `registerDeviceSelectHandler` / `registerEebusDeviceSelectHandler` /
  `registerZigbeePairingHandler` / `registerApplianceSelectHandler` with what was
  picked. The appliance ids you answer with bind the run, which is what fills
  `applianceId` for the dynamic and setup requests that follow. The host's rules are
  the simulator's: exactly one match and `autoSelectSingleMatch` left on highlights that
  candidate but still shows the screen (confirming it calls the handler with
  `autoSelected: true`), and nothing your handler does re-routes the flow — a
  rejection, a timeout and an empty answer all take the positive branch with no
  appliance.
- **`appliance-select`** (SDK ≥ 1.82) lists the appliances already on the simulated
  site: a heat pump, a wallbox, a battery and a meter, all owned by other apps (so
  `includeOwnAppliances` changes nothing). Your handler gets the picked appliance and
  answers with the ids of the appliances it linked to it, e.g. a relay. The pick is
  recorded as the block's input value. Without a handler the run still takes
  `selected`, as on a device.
- **Connection types** (SDK ≥ 1.82): when the package declares any, the library offers a
  connection type to start runs with. The app gets it as `connectionType` on every
  request of the run (dynamic, additional setup, validation and all pickers). A guide
  that declares `connectionType` fixes it for its runs and is marked when it would not
  be offered for the type you picked. A `start-variant` hand-off continues in the guide
  for the run's connection type, else in one that covers every type.
- **`offline-reconnect` runs** carry the appliance their guide names and no device, and
  both pickers are handed that `applianceId` — answer with the same id to re-bind the
  appliance rather than leaving the customer a duplicate.
- Every guide is checked with the SDK's own validators, and the answer's `null` vs `[]`
  distinction is called out — an empty array retires every guide the host cached.
- The right-hand panel streams your app's console output and every SDK call it made.
- **Manual setup guide (pre-app onboarding)**: a package that declares an `onboardingGuide` gets it
  listed in its own section below the start variants — apart from the runtime guides,
  because the host never offers it. Its card carries the same errors `enyo release`
  would refuse it for, and it walks like any other guide, so you can check each branch. The definition is read once at start; restart the
  simulator after editing the guide („Reload app" only re-runs the bundle).
- **Basket → PDF**: „Add to basket" keeps a copy of the screen as it looks right now,
  typed values included. Collect screens from any guide, reorder them, add a note per
  page, then „Print PDF" lays them out on A4 — one screen per page, with the guide,
  step and note — and opens the browser's print dialog; pick „Save as PDF" there. The
  basket lives in the browser tab and survives a page refresh and „Reload app".

Options:

| Option | Meaning |
| --- | --- |
| `--port <port>` | Port for the UI (default `4600`) |
| `--entry <file>` | Bundle entry point, if it is not `dist/index.js` |
| `--build` | Run `npx rsbuild build` first |
| `--allow-network` | Let the app use the real network |
| `--print` | Print the guides the app returned and exit |
| `-f, --file <file>` | Package config to read. Its directory becomes the app root, so you can point at an app in another project |

Note that `vendorId` and `modelIds` on a guide are enyo's to attach, not yours: the
SDK's validator warns when a guide sets them, and the simulator shows that warning on
the guide card.

`example/onboarding-sim-fixture` is a runnable app with one guide per start variant —
`cd` into it and run `enyo onboarding-sim` to see what the simulator does.

The simulator previews *your app's* guides and handler logic. The screens an installer
sees are rendered by the enyo app, not by this UI.
