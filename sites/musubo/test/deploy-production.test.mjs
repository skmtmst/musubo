import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "../build.mjs";
import { validateInstalledState } from "../deploy-preview.mjs";
import {
  deploymentPaths,
  expectedApexFiles,
  expectedRootNames,
  flatPublicFiles,
  legacyApexFiles,
  legacyPublicFiles,
  legacyRootNames,
  payloadTarEnvironment,
  publicFiles,
  relativeTarget,
  remoteInstall,
  validateProductionHtml,
  validateRemoteState,
} from "../deploy-production.mjs";

const checksums = publicFiles
  .map((file, index) => `${String(index).padStart(64, "0")}  ${file}`)
  .join("\n");

test("production deploy program is valid bash and scoped to the apex", () => {
  const script = remoteInstall(
    "20261005083000-123456789abc",
    "fixtureuser",
    checksums,
  );
  execFileSync("bash", ["-n"], { input: script });
  assert.equal(relativeTarget, "musubo.jp/public_html");
  assert.equal(
    deploymentPaths("fixtureuser").target,
    "/home/fixtureuser/musubo.jp/public_html",
  );
  assert.match(script, /\.musubo-production-site-deploy\.lock/);
  assert.match(script, /musubo-site-backups\/production-/);
  assert.match(script, /trap finish EXIT/);
  assert.match(script, /readlink -f/);
  assert.match(script, /before\.tar\.gz/);
  assert.match(script, /sha256sum -c/);
  assert.match(script, /rmdir "\$lock"/);
  assert.match(script, /failed-output/);
  assert.match(script, /\/before\/privacy\/index\.html/);
  assert.match(script, /--exclude='\.\/stg\.musubo\.jp'/);
  assert.doesNotMatch(script, /復元用バックアップ: \$backup/);
  assert.match(script, /内部パスはログへ出していません/);
  assert.doesNotMatch(script, /rsync --delete|rm -|wrangler|\.env/);
  assert.ok(script.indexOf("tar -czf") < script.indexOf("started=1"));
  assert.match(script, /started=1\nmkdir -p [^\n]*\/assets\/home3d'[^\n]*\ninstall -m 644 '[^']+\/payload\//);
  assert.equal(legacyPublicFiles.length, 11);
  assert.equal(flatPublicFiles.length, 18);
  assert.equal(publicFiles.length, 25);
  assert.ok(legacyPublicFiles.every((file) => publicFiles.includes(file)));
  assert.ok(!publicFiles.includes(".user.ini"));
  assert.ok(!publicFiles.includes("default_page.png"));
});

test("only the audited apex inventory is accepted", () => {
  const state = {
    rootNames: expectedRootNames.join("\n"),
    apexFiles: expectedApexFiles.join("\n"),
    symlinks: "",
  };
  assert.equal(validateRemoteState(state), publicFiles);
  // The live site before the redesign is accepted once, so the first deploy can add files.
  assert.equal(
    validateRemoteState({
      rootNames: legacyRootNames.join("\n"),
      apexFiles: legacyApexFiles.join("\n"),
      symlinks: "",
    }),
    legacyPublicFiles,
  );
  // A half-migrated mix of the two inventories is not.
  assert.throws(
    () =>
      validateRemoteState({
        rootNames: legacyRootNames.join("\n"),
        apexFiles: [...legacyApexFiles, "assets/og.png"].join("\n"),
        symlinks: "",
      }),
    /想定外/,
  );
  assert.throws(
    () => validateRemoteState({ ...state, rootNames: `${state.rootNames}\nmanual.txt` }),
    /想定外/,
  );
  assert.throws(
    () => validateRemoteState({ ...state, apexFiles: state.apexFiles.replace("index.html", "") }),
    /想定外/,
  );
  assert.throws(
    () => validateRemoteState({ ...state, symlinks: "privacy/index.html" }),
    /シンボリックリンク/,
  );
});

test("production markers are required and staging markers fail closed", () => {
  const legal = "<p>施行日：2026-12-25</p><p>28日後に削除</p>";
  assert.doesNotThrow(() =>
    validateProductionHtml("privacy/index.html", legal, {
      effectiveDate: true,
      retention: true,
    }),
  );
  assert.throws(
    () =>
      validateProductionHtml("privacy/index.html", "施行日：2026-10-04", {
        effectiveDate: true,
      }),
    /新しい法務文面/,
  );
  assert.throws(
    () =>
      validateProductionHtml("privacy/index.html", "施行日：2026-12-25", {
        retention: true,
      }),
    /新しい削除期限/,
  );
  // Only the 404 page may be noindex.
  assert.doesNotThrow(() => validateProductionHtml("404.html", '<meta name="robots" content="noindex,nofollow">'));
  assert.throws(() => validateProductionHtml("404.html", "確認用サイト"), /staging用/);
  for (const marker of ["noindex", "確認用サイト", "stg.musubo.jp"])
    assert.throws(
      () => validateProductionHtml("index.html", marker),
      /staging用/,
    );
});

test("invalid users, release IDs and checksum lists fail closed", () => {
  assert.throws(() => deploymentPaths("../escape"), /MUSUBO_XSERVER_USER/);
  assert.throws(() => deploymentPaths("user;echo unsafe"), /MUSUBO_XSERVER_USER/);
  assert.throws(() => deploymentPaths(), /MUSUBO_XSERVER_USER/);
  assert.throws(
    () => remoteInstall("../../escape", "fixtureuser", checksums),
    /Invalid/,
  );
  assert.throws(
    () => remoteInstall("20261005083000-123456789abc", "fixtureuser", "bad"),
    /ハッシュ/,
  );
});

test("payload tar disables macOS AppleDouble metadata", () => {
  const env = payloadTarEnvironment({ KEEP: "yes", COPYFILE_DISABLE: "0" });
  assert.equal(env.KEEP, "yes");
  assert.equal(env.COPYFILE_DISABLE, "1");
});

test("first redesign deploy from the legacy inventory restores exactly the old files on failure", () => {
  const legacySums = legacyPublicFiles
    .map((file, index) => `${String(index).padStart(64, "0")}  ${file}`)
    .join("\n");
  const script = remoteInstall("20261013083000-123456789abc", "fixtureuser", legacySums, legacyPublicFiles);
  execFileSync("bash", ["-n"], { input: script });
  // Before-state checks use the legacy inventory (no 404.html yet).
  assert.match(script, /'\.htaccess\|\.user\.ini\|assets\|contact\|/);
  assert.doesNotMatch(script, /\/before\/404\.html/);
  // Added files are moved aside, never deleted.
  assert.match(script, /mv '\/home\/fixtureuser\/musubo\.jp\/public_html\/404\.html'/);
  assert.match(script, /failed-added\/assets\/og\.png/);
  assert.doesNotMatch(script, /rm -|--delete/);
  assert.throws(
    () => remoteInstall("20261013083000-123456789abc", "fixtureuser", legacySums, [...legacyPublicFiles]),
    /ファイル一覧/,
  );
  assert.throws(
    () => remoteInstall("20261013083000-123456789abc", "fixtureuser", checksums, legacyPublicFiles),
    /ハッシュ/,
  );
});

test("the deploy lists send exactly the files both builds produce", async () => {
  for (const production of [false, true]) {
    const output = join(await mkdtemp(join(tmpdir(), "musubo-inventory-")), "public");
    await build({ production, output });
    const entries = await readdir(output, { recursive: true, withFileTypes: true });
    const built = entries
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath ?? entry.path, entry.name).slice(output.length + 1));
    assert.deepEqual(built.sort(), [...publicFiles].sort());
  }
});

test("the site served before the 3D top page is accepted and gains only the 3D files", () => {
  const served = [...flatPublicFiles, ".user.ini", "default_page.png"];
  const roots = [...new Set(served.map((file) => file.split("/")[0]))];
  assert.equal(
    validateRemoteState({ rootNames: [...roots, "stg.musubo.jp"].join("\n"), apexFiles: served.join("\n"), symlinks: "" }),
    flatPublicFiles,
  );
  assert.equal(
    validateInstalledState({ rootNames: roots.join("\n"), files: served.join("\n"), symlinks: "" }),
    flatPublicFiles,
  );
  const sums = flatPublicFiles.map((file, index) => `${String(index).padStart(64, "0")}  ${file}`).join("\n");
  const script = remoteInstall("20261229083000-123456789abc", "fixtureuser", sums, flatPublicFiles);
  execFileSync("bash", ["-n"], { input: script });
  assert.match(script, /failed-added\/assets\/home3d\/home3d\.js/);
  assert.doesNotMatch(script, /failed-added\/404\.html/);
  // A file left inside a nested folder is noticed, not silently kept.
  assert.throws(
    () => validateRemoteState({
      rootNames: expectedRootNames.join("\n"),
      apexFiles: [...expectedApexFiles, "assets/home3d/old.js"].join("\n"),
      symlinks: "",
    }),
    /想定外/,
  );
});
