import {validatePackageModelImages, validatePackageSceneVisuals} from '@enyo-energy/energy-app-sdk';
import type {
    EnergyAppPackageDefinition,
    PackageModelImagesSource,
    PackageModelImagesValidationResult,
    PackageSceneVisualsSource,
    PackageSceneVisualsValidationResult
} from '@enyo-energy/energy-app-sdk';
import {CLIError} from './error-handler.js';

/**
 * A package's device renderings (SDK ≥ 1.95, both still marked experimental):
 *
 * - `sceneVisuals` — the app's devices in the enyo house scene, instead of the
 *   generic heat pump, battery, inverter or wallbox.
 * - `modelImage` on a compatibility model — a front view for onboarding and the
 *   Store's compatibility list.
 *
 * Both only name files from `EnergyAppPackageDefinition.files`; the images are
 * uploaded by `preparePublicFiles()` / `uploadPublicFiles()` like every other
 * public file, and the declarations ride in the spread config, so the
 * definition hash covers them. A visual pointing at a missing file would show
 * as a broken image to customers, so it must fail here, before the release is
 * created.
 *
 * The CLI does not measure the image files yet (size, transparency, anchor
 * inside the image): the SDK's render kits are still a preview. It passes no
 * `images` option, so only the declarations are checked.
 */

/**
 * Run the SDK's scene visual and model image validators and abort the release
 * on blocking errors. Warnings are printed and never block.
 *
 * Both validators run before either result is reported, so one release run
 * lists every problem. The checks live in the SDK on purpose, same as
 * `validateCompatibilityDeclaration()`: the CLI must not re-implement or relax
 * them.
 *
 * @param config - The package definition being released.
 * @param validators - The validators to run; only replaced in tests.
 * @throws {CLIError} If the scene visuals or model images have blocking errors.
 */
export const validateVisualsDeclaration = (
    config: EnergyAppPackageDefinition,
    validators: {
        sceneVisuals?: (source: PackageSceneVisualsSource) => PackageSceneVisualsValidationResult;
        modelImages?: (source: PackageModelImagesSource) => PackageModelImagesValidationResult;
    } = {}
): void => {
    const scene = (validators.sceneVisuals ?? ((source) => validatePackageSceneVisuals(source)))(config);
    const models = (validators.modelImages ?? ((source) => validatePackageModelImages(source)))(config);

    for (const warning of scene.warnings) {
        console.log(`⚠️ Scene visuals: ${warning}`);
    }
    for (const warning of models.warnings) {
        console.log(`⚠️ Model images: ${warning}`);
    }

    const errors = [
        ...scene.errors.map(error => `Scene visuals: ${error}`),
        ...models.errors.map(error => `Model images: ${error}`)
    ];
    if (errors.length > 0) {
        console.error(`❌ Device visuals validation failed with ${errors.length} error(s):`);
        for (const error of errors) {
            console.error(`   • ${error}`);
        }
        throw new CLIError('Scene visuals or model images are invalid. Aborting release.');
    }
};

/**
 * The release summary line for the device renderings, e.g.
 * `2 scene visual(s) (Heatpump, Storage) · 3 model image(s)`.
 *
 * @param config - The package definition being released.
 * @returns The line without the leading icon, or `undefined` when the package declares neither.
 */
export const describeVisuals = (config: EnergyAppPackageDefinition): string | undefined => {
    const visuals = config.sceneVisuals ?? [];
    const modelImages = (config.compatibility ?? [])
        .flatMap(vendor => vendor.models ?? [])
        .filter(model => model.modelImage !== undefined).length;

    const parts: string[] = [];
    if (visuals.length > 0) {
        const types = [...new Set(visuals.map(visual => visual.applianceType))];
        parts.push(`${visuals.length} scene visual(s) (${types.join(', ')})`);
    }
    if (modelImages > 0) {
        parts.push(`${modelImages} model image(s)`);
    }
    return parts.length > 0 ? parts.join(' · ') : undefined;
};
