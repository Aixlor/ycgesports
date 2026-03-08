const fs = require("fs");
const path = require("path");

const appRoot = path.resolve(__dirname, "..");
const projectRoot = path.resolve(appRoot, "..");
const outputRoot = path.join(appRoot, "web");

const fileNames = ["ycg.html", "index.html", "about.html", "roster.html", "shop.html", "social.html"];
const dirNames = ["css", "js", "images"];

function ensureCleanDir(targetDir) {
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });
}

function copyFile(fileName) {
  const src = path.join(projectRoot, fileName);
  const dest = path.join(outputRoot, fileName);
  if (!fs.existsSync(src)) return;
  fs.copyFileSync(src, dest);
}

function copyDir(dirName) {
  const src = path.join(projectRoot, dirName);
  const dest = path.join(outputRoot, dirName);
  if (!fs.existsSync(src)) return;
  fs.cpSync(src, dest, { recursive: true, force: true });
}

ensureCleanDir(outputRoot);
fileNames.forEach(copyFile);
dirNames.forEach(copyDir);

console.log("Prepared web assets in:", outputRoot);
