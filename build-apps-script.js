const fs = require("node:fs");
const path = require("node:path");

const root = __dirname;
const outputDirectory = path.join(root, "apps-script");
const htmlPath = path.join(root, "index.html");
const stylesPath = path.join(root, "styles.css");
const appPath = path.join(root, "app.js");

let html = fs.readFileSync(htmlPath, "utf8");
const styles = fs.readFileSync(stylesPath, "utf8");
const app = fs.readFileSync(appPath, "utf8");

const stylesheetTag = '    <link rel="stylesheet" href="styles.css">';
const scriptTag = '    <script src="app.js" defer></script>';
if (!html.includes(stylesheetTag) || !html.includes(scriptTag)) {
  throw new Error("Could not find the stylesheet and application script tags in index.html.");
}

html = html.replace(stylesheetTag, `    <style>\n${styles}\n    </style>`);
html = html.replace(scriptTag, "");
html = html.replace("  </body>", `    <script>\n${app}\n    </script>\n  </body>`);

fs.mkdirSync(outputDirectory, { recursive: true });
fs.writeFileSync(path.join(outputDirectory, "Index.html"), html);
console.log("Built apps-script/Index.html from index.html, styles.css, and app.js.");
