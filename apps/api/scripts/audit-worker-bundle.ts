import { readdirSync, readFileSync, writeFileSync } from "node:fs";

interface BundleInput {
  imports?: Array<{ path: string; external?: boolean }>;
}
interface BundleMetadata {
  inputs: Record<string, BundleInput>;
  outputs: Record<string, {
    inputs?: Record<string, { bytesInOutput: number }>;
    imports?: Array<{ path: string; external?: boolean }>;
  }>;
}

const metafile = new URL("../dist/worker/bundle-meta.json", import.meta.url);
const metadata = JSON.parse(readFileSync(metafile, "utf8")) as BundleMetadata;
const emitted = new Map<string, number>();
const external = new Set<string>();
for (const [path, output] of Object.entries(metadata.outputs)) {
  if (!path.endsWith(".js")) continue;
  for (const [input, { bytesInOutput }] of Object.entries(output.inputs ?? {})) {
    if (bytesInOutput > 0) emitted.set(input, (emitted.get(input) ?? 0) + bytesInOutput);
  }
  for (const imported of output.imports ?? []) if (imported.external) external.add(imported.path);
}
const forbidden = ["@node-rs/argon2", "sharp", "fontkit", "@ffprobe-installer/ffprobe"];
const forbiddenPackages = forbidden.flatMap((name) => {
  const inputs = [...emitted.keys()].filter((path) => path.includes(`/node_modules/${name}/`));
  return inputs.length ? [{ name, inputs: inputs.length, emittedBytes: inputs.reduce((sum, path) => sum + (emitted.get(path) ?? 0), 0) }] : [];
});
const forbiddenNativeImport = /^node:(?:fs|child_process|dns|http|https|net|tls)(?:\/|$)/;
const nativeServiceModules = [...emitted.keys()].flatMap((path) => {
  if (!path.includes("/packages/services/src/")) return [];
  const imports = [...new Set((metadata.inputs[path]?.imports ?? [])
    .map((entry) => entry.path)
    .filter((name) => forbiddenNativeImport.test(name) && external.has(name)))];
  return imports.length ? [{ path, imports }] : [];
});
const obsoleteModules = [...emitted.keys()].filter((path) =>
  path.includes("/apps/worker/") || /@prisma\/client\/runtime\/(?:binary|library)/.test(path));
// `client.ts` clears Prisma's debug history with `clearLogs()`. That only frees a failed query's
// error if it is the same module instance the adapter logs to, so both must resolve to one emitted copy.
const debugModule = /\/@prisma\/debug\/dist\/index\.m?js$/;
const importsOf = (path: string | undefined) => (path ? metadata.inputs[path]?.imports ?? [] : []).map((entry) => entry.path);
const inputMatching = (pattern: RegExp) => Object.keys(metadata.inputs).find((path) => pattern.test(path));
const clientDebug = importsOf(inputMatching(/\/packages\/db\/src\/client\.ts$/)).filter((path) => debugModule.test(path));
const adapterUtils = importsOf(inputMatching(/\/@prisma\/adapter-pg\/dist\/index\.m?js$/))
  .filter((path) => /\/@prisma\/driver-adapter-utils\/dist\/index\.m?js$/.test(path));
const adapterDebug = [...new Set(adapterUtils.flatMap((path) => importsOf(path).filter((imported) => debugModule.test(imported))))];
const emittedDebug = [...emitted.keys()].filter((path) => debugModule.test(path));
const prismaDebug = { clientDebug, adapterDebug, emittedDebug };
const prismaDebugShared = clientDebug.length === 1 && adapterDebug.length === 1 && clientDebug[0] === adapterDebug[0]
  && emittedDebug.length === 1 && emittedDebug[0] === clientDebug[0];
// Prisma decodes the same ~22 MB parameter graph for every client. `patches/@prisma%2Fclient` rebinds each decoder to
// one that caches it, so a decoder the bundle holds without that rebinding (a lost patch, a new Prisma) fails here.
const bundle = readdirSync(new URL("../dist/worker/", import.meta.url), { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".js")).map((path) => readFileSync(new URL(`../dist/worker/${path}`, import.meta.url), "utf8")).join("\n");
const graphDecoders = [...bundle.matchAll(/function ([\w$]+)\(([\w$]+)\)\s*\{\s*return new [\w$]+\(\2\)\.deserialize\(\);?\s*\}/g)].map(([, name]) => name!);
const uncachedGraphDecoders = graphDecoders.filter((name) => {
  const escaped = name.replaceAll("$", "\\$");
  return !new RegExp(`narriflowDecodeParamGraph\\w*\\s*=\\s*${escaped};\\s*${escaped}\\s*=\\s*(?:/\\*[^*]*\\*/\\s*)?(?:__name\\()?\\(?\\w+\\)?\\s*=>`).test(bundle);
});
const prismaGraphShared = graphDecoders.length > 0 && uncachedGraphDecoders.length === 0;
const passed = forbiddenPackages.length === 0 && nativeServiceModules.length === 0 && obsoleteModules.length === 0 && prismaDebugShared && prismaGraphShared;
const report = { passed, forbiddenPackages, nativeServiceModules, obsoleteModules, prismaDebugShared, prismaDebug, prismaGraphShared, graphDecoders, uncachedGraphDecoders };
const reportIndex = process.argv.indexOf("--report");
if (reportIndex >= 0) {
  const reportPath = process.argv[reportIndex + 1];
  if (!reportPath) throw new Error("--report requires an output path");
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
}
console.warn(JSON.stringify({ level: passed ? "info" : "error", message: "worker_bundle_import_audit", ...report }));
if (!passed) process.exitCode = 1;
