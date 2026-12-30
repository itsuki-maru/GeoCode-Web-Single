// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import { expect, it } from "vitest";
import { frontendArchive, verifySource } from "../build-sources";

it("rejects missing or substituted input before packaging FFmpeg sources", () => {
  const bytes = Buffer.from("source");
  const item = {
    name: "example",
    filename: "example.tar.gz",
    url: "https://example.com",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
  };
  expect(verifySource(item, bytes)).toBe(bytes);
  expect(() => verifySource(item, bytes.subarray(1))).toThrow(/mismatch/);
  expect(() => verifySource(item, Buffer.from("Source"))).toThrow(/mismatch/);
});

it("ships the frontend build inputs for this edition without the backend or local settings", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const archive = unzipSync(frontendArchive(root, "test notices"));
  const paths = Object.keys(archive);
  for (const path of paths) {
    expect(path).toMatch(
      /^(?:src_frontend\/|src\/templates\/[^/]+\.html$|README\.md$|LICENSE$|template-third-party-licenses\.txt$)/,
    );
    expect(path).not.toMatch(
      /(?:^|\/)(?:\.git|\.env|node_modules|dist|coverage|target|__tests__)|\.(?:rs|sql|toml|pem|key|zip)$/i,
    );
  }
  expect(strFromU8(archive["src_frontend/template-scripts/.npmrc"]!)).toBe(
    "legacy-peer-deps=true\n",
  );
  expect(strFromU8(archive.LICENSE!)).toContain("MIT License");
  for (const path of [
    "src_frontend/frontend/public/licenses.html",
    "src_frontend/frontend-mobile/src/views/MapViewMobile.vue",
    "src_frontend/frontend-admin/package-lock.json",
    "src_frontend/template-scripts/src/entries/mov-ffmpeg.ts",
    "src_frontend/template-scripts/build-sources.ts",
    "src_frontend/template-scripts/licenses/ffmpeg-sources.json",
    "src_frontend/scripts/assemble-frontends.sh",
    "src/templates/map.html",
  ]) {
    expect(Buffer.from(archive[path]!).equals(readFileSync(resolve(root, path))), path).toBe(true);
  }
});
