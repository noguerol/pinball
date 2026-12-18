// Regression tests for the model-management paths in src/commands.ts.
import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const piTuiEntry = realpathSync(require.resolve("@earendil-works/pi-tui"));
const jitiUrl = pathToFileURL(join(dirname(piTuiEntry), "..", "..", "..", "jiti", "lib", "jiti.mjs")).href;
const { createJiti } = await import(jitiUrl);
const jiti = createJiti(import.meta.url, { moduleCache: false, tryNative: false });
const { handlePinballCommand } = await jiti.import("../src/commands.ts");

const theme = { fg: (c, t) => `<${c}>${t}</>`, bold: (t) => `*${t}*`, cursor: "→ " };
let pass = 0, fail = 0;
const check = (name, cond, detail = "") => {
  if (cond) { pass++; console.log("  ok  ", name); }
  else { fail++; console.log("  FAIL", name, detail ? `:: ${detail}` : ""); }
};
const DOWN = "\u001b[B";
const ENTER = "\r";

function makeRuntime(models) {
  const config = {
    enabled: true, maxRetries: 3, cooldownMs: 60000, notifyOnBounce: true,
    models: models.map((m) => ({ ...m })),
  };
  let saves = 0;
  return {
    config,
    get saves() { return saves; },
    getConfig: () => config,
    saveConfig: (cfg) => { if (cfg) Object.assign(config, cfg); saves++; },
    state: { retryCount: 0, consecutiveFailures: 0, failures: new Map(), bounceLog: [] },
    getOriginalModel: () => null,
    resetState: () => {},
    updateStatus: () => {},
  };
}

function makeCtx(availableModels = [], autoFirst = null) {
  const queue = [];
  const notifications = [];
  let first = true;
  const ctx = {
    mode: "tui", hasUI: true, model: { provider: "anthropic", id: "claude" },
    modelRegistry: {
      getAvailable: () => availableModels,
      find: (p, id) => availableModels.find((m) => m.provider === p && m.id === id),
    },
    ui: {
      theme,
      notify: (msg) => notifications.push(msg),
      custom: (factory) => new Promise((resolve) => {
        const component = factory(null, theme, {}, resolve);
        if (first && autoFirst) { first = false; autoFirst(component); }
        else queue.push(component);
      }),
    },
    notifications,
  };
  const press = async (...keys) => {
    let component;
    for (let i = 0; i < 200 && !component; i++) {
      component = queue.shift();
      if (!component) await new Promise((r) => setTimeout(r, 2));
    }
    if (!component) throw new Error("no UI component was opened");
    for (const key of keys) component.handleInput(key);
    component.render(80); // old crash surfaced on render after input
    return component;
  };
  return { ctx, press };
}

const available = [
  { provider: "anthropic", id: "claude", name: "Claude", reasoning: false },
  { provider: "openai", id: "gpt", name: "GPT", reasoning: false },
  { provider: "zai", id: "glm", name: "GLM", reasoning: true },
];

// --- config menu action item triggers even with a single-value item ---
{
  const rt = makeRuntime([]);
  let doneValue;
  const { ctx } = makeCtx(undefined, (comp) => {
    // config menu: toggle, cooldown, retries, notify, models (index 4)
    for (let i = 0; i < 4; i++) comp.handleInput(DOWN);
    comp.handleInput(ENTER);
    comp.render(80); // crashed previously with non-string currentValue
  });
  const p = handlePinballCommand("config", {}, ctx, rt);
  // with zero models, listModels only notifies and returns
  await p;
  check("config 'Models' action lists empty models without crashing", ctx.notifications.some((n) => n.includes("No models")), JSON.stringify(ctx.notifications));
}

// --- add model through /pinball config -> Add model ---
{
  const rt = makeRuntime([{ provider: "anthropic", id: "claude" }]);
  const { ctx, press } = makeCtx(available, (comp) => {
    // add is index 5
    for (let i = 0; i < 5; i++) comp.handleInput(DOWN);
    comp.handleInput(ENTER);
    comp.render(80);
  });
  const p = handlePinballCommand("config", {}, ctx, rt);
  await press(DOWN, ENTER); // provider picker: openai
  await press(ENTER);       // model picker: gpt
  await p;
  check("add persists new model", rt.config.models.some((m) => m.provider === "openai" && m.id === "gpt"), JSON.stringify(rt.config.models));
  check("add saves config", rt.saves >= 1, String(rt.saves));
}

// --- remove model via /pinball remove ---
{
  const rt = makeRuntime([
    { provider: "anthropic", id: "claude" },
    { provider: "openai", id: "gpt" },
  ]);
  const { ctx, press } = makeCtx(available);
  const p = handlePinballCommand("remove", {}, ctx, rt);
  await press(DOWN, ENTER); // second model
  await p;
  check("remove deletes selected model", rt.config.models.length === 1 && rt.config.models[0].id === "claude", JSON.stringify(rt.config.models));
  check("remove saves config", rt.saves >= 1, String(rt.saves));
}

// --- reorder via /pinball list ---
{
  const rt = makeRuntime([
    { provider: "anthropic", id: "claude" },
    { provider: "openai", id: "gpt" },
  ]);
  const { ctx, press } = makeCtx(available);
  const p = handlePinballCommand("list", {}, ctx, rt);
  await press(ENTER);          // select claude (idx 0)
  await press(ENTER);          // action 0 = move down
  await press(DOWN, DOWN, ENTER); // Back
  await p;
  check("reorder swaps models", rt.config.models[0].id === "gpt" && rt.config.models[1].id === "claude", JSON.stringify(rt.config.models));
}

// --- replace via /pinball list ---
{
  const rt = makeRuntime([
    { provider: "anthropic", id: "claude" },
    { provider: "openai", id: "gpt" },
  ]);
  const { ctx, press } = makeCtx(available);
  const p = handlePinballCommand("list", {}, ctx, rt);
  await press(ENTER);             // select claude
  await press(DOWN, DOWN, ENTER); // action 2 = replace
  await press(DOWN, DOWN, ENTER); // provider picker -> zai
  await press(ENTER);             // model picker -> glm
  await press(DOWN, DOWN, ENTER); // Back
  await p;
  check("replace swaps model in place", rt.config.models[0].provider === "zai" && rt.config.models[0].id === "glm", JSON.stringify(rt.config.models));
}

// --- remove via /pinball list ---
{
  const rt = makeRuntime([
    { provider: "anthropic", id: "claude" },
    { provider: "openai", id: "gpt" },
  ]);
  const { ctx, press } = makeCtx(available);
  const p = handlePinballCommand("list", {}, ctx, rt);
  await press(DOWN, ENTER);       // select gpt (idx 1)
  // actions for idx 1 of 2: up(0), top(1), replace(2), remove(3)
  await press(DOWN, DOWN, DOWN, ENTER);
  await press(DOWN, ENTER);       // after removal: claude(0), Back(1) -> Back
  await p;
  check("remove via list deletes selected model", rt.config.models.length === 1 && rt.config.models[0].id === "claude", JSON.stringify(rt.config.models));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
