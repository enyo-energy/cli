import {getEffectiveConnectionTypes, validatePackageCompatibility} from '@enyo-energy/energy-app-sdk';
import type {
    EnergyAppPackageConnectionOption,
    EnergyAppPackageConnectionTypeEnum,
    EnergyAppPackageDefinition,
    PackageCompatibilitySource,
    PackageCompatibilityValidationResult
} from '@enyo-energy/energy-app-sdk';
import {CLIError} from './error-handler.js';

/**
 * The vendors and models a package declares (`EnergyAppPackageDefinition.compatibility`),
 * together with the connection types (SDK ≥ 1.82) they are reached through.
 * Since SDK 1.84 each entry of `connectionTypes` is an
 * `EnergyAppPackageConnectionOption` (`{type, recommended?, requirements?,
 * limitations?, unsupportedFeatures?}`) instead of a bare type.
 *
 * enyo publishes this list as the answer to "does this app work with my
 * device?" — in the Store, in onboarding, and to sales. Two packages for the
 * same model are told apart by their connection types. The list leaves the
 * developer's machine only through the release, inside the spread config, so a
 * duplicate vendor, an unknown feature or an unknown connection type must fail
 * here, before the bundle is built and the release-note prompt answered.
 */

/**
 * Run the SDK's compatibility validator and abort the release on blocking
 * errors. Warnings — such as no connection type declared anywhere — are
 * printed and never block.
 *
 * The checks live in the SDK on purpose, same as
 * `validateConsentsDeclaration()`: the CLI must not re-implement or relax them,
 * so the CLI and the API can never disagree.
 *
 * @param config - The package definition being released.
 * @param validate - The validator to run; only replaced in tests.
 * @throws {CLIError} If the compatibility declaration has blocking errors.
 */
export const validateCompatibilityDeclaration = (
    config: EnergyAppPackageDefinition,
    validate: (definition: PackageCompatibilitySource) => PackageCompatibilityValidationResult =
        (definition) => validatePackageCompatibility(definition)
): void => {
    const result = validate(config);

    for (const warning of result.warnings) {
        console.log(`⚠️ Compatibility: ${warning}`);
    }

    if (!result.ok) {
        console.error(`❌ Compatibility validation failed with ${result.errors.length} error(s):`);
        for (const error of result.errors) {
            console.error(`   • ${error}`);
        }
        throw new CLIError('Compatibility declaration is invalid. Aborting release.');
    }
};

/**
 * Every connection type the package declares anywhere — on the package, a
 * vendor or a model — in first-seen order. What the user can choose between
 * when enyo offers the app (once per connection option).
 *
 * Reads the `type` of each `EnergyAppPackageConnectionOption`. Entries that are
 * not objects (a bare type string as before SDK 1.84) are skipped, the same way
 * `getEffectiveConnectionTypes()` skips them; the validator reports them.
 *
 * @param config - The package definition, or just its compatibility and connection types.
 */
export const declaredConnectionTypes = (
    config: Pick<EnergyAppPackageDefinition, 'compatibility'> & Partial<Pick<EnergyAppPackageDefinition, 'connectionTypes'>>
): EnergyAppPackageConnectionTypeEnum[] => {
    const seen = new Set<EnergyAppPackageConnectionTypeEnum>();
    const add = (options: EnergyAppPackageConnectionOption[]) => options.forEach(option => seen.add(option.type));
    add(getEffectiveConnectionTypes(config));
    for (const vendor of config.compatibility ?? []) {
        add(getEffectiveConnectionTypes(config, vendor));
        for (const model of vendor.models ?? []) {
            add(getEffectiveConnectionTypes(config, vendor, model));
        }
    }
    return [...seen];
};

/**
 * The release summary line for the compatibility list, e.g.
 * `2 vendor(s), 5 model(s) · connection types: modbus-tcp, http`.
 *
 * @param config - The package definition being released.
 * @returns The line without the leading icon, or `undefined` when the package declares no vendor.
 */
export const describeCompatibility = (config: EnergyAppPackageDefinition): string | undefined => {
    const vendors = config.compatibility ?? [];
    if (vendors.length === 0) {
        return undefined;
    }
    const models = vendors.reduce((count, vendor) => count + (vendor.models?.length ?? 0), 0);
    const types = declaredConnectionTypes(config);
    return `${vendors.length} vendor(s), ${models} model(s) · ` +
        (types.length > 0 ? `connection types: ${types.join(', ')}` : 'no connection type declared');
};
