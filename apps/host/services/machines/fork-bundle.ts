import { bundleManifestSource } from "./remote-bundle.ts";

/**
 * This branch installs only bridge bundles built from itself. Without a local manifest for a platform
 * (remote-bundles/, from `bun run build:remote <platform>`) the upstream code falls back to the published
 * upstream release, whose bridge lacks this branch's routes and may not match this server at all: the
 * remote-v60 release registers in the folder bridges used before main moved them to ~/.ovis/bridges
 * (#6484) at the same bundle version, so on a PC that still ran an older bridge it started nothing and
 * logged nothing ("Bridge did not start"). A manifest named with OVIS_BUNDLE_MANIFEST, local or HTTPS, is
 * an explicit choice and is used as is.
 */
export async function refusePublishedBundle(platform: string, options: { directory?: string; manifest?: string } = {}): Promise<void> {
  const configured = options.manifest ?? process.env["OVIS_BUNDLE_MANIFEST"];
  if (configured) return;
  const source = await bundleManifestSource(platform, options.directory ? { directory: options.directory } : {});
  if (!/^https?:\/\//.test(source)) return;
  throw new Error(`This web server has no bridge bundle of its own for ${platform}, and this branch does not install the published upstream release. On this web server run bun run build:remote ${platform}, then update the bridge again.`);
}
