// Loads the page's pure scripts into one sandbox, as the browser does with
// classic <script> tags, and returns its top-level bindings by name.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const STATIC = path.join(__dirname, "..", "..", "static");
const SCRIPTS = ["geo.js", "grid.js", "autofit.js", "core.js"];

function load(names) {
  const context = vm.createContext({ atob, console });
  for (const file of SCRIPTS) {
    vm.runInContext(fs.readFileSync(path.join(STATIC, file), "utf8"), context, { filename: file });
  }
  // Top-level const and function bindings share the sandbox's global scope.
  return vm.runInContext(`({ ${names.join(", ")} })`, context);
}

module.exports = { load };
