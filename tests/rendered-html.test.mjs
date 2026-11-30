import assert from "node:assert/strict";
import test from "node:test";
import { createBuiltWorker } from "./helpers/built-worker.mjs";

const developmentPreviewMeta =
  /<meta(?=[^>]*\bname=["']codex-preview["'])(?=[^>]*\bcontent=["']development["'])[^>]*>/i;

test("production Worker renders homepage and analysis without preview metadata", async () => {
  const mf = createBuiltWorker();
  try {
    for (const path of ["/", "/analysis"]) {
      const response=await mf.dispatchFetch("http://localhost"+path);
      assert.equal(response.status,200);
      assert.match(response.headers.get("content-type")??"",/^text\/html\b/i);
      const html=await response.text();
      assert.match(html,/連薪總署/);
      assert.doesNotMatch(html,developmentPreviewMeta);
    }
  } finally { await mf.dispose(); }
});
