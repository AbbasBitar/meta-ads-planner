import { mkdir, copyFile, rm } from "node:fs/promises";

await rm("dist", { recursive: true, force: true });
await mkdir("dist/src", { recursive: true });

for (const file of ["index.html", "app.js", "styles.css", "theme.js"]) {
  await copyFile(file, `dist/${file}`);
}

await copyFile("src/intake.js", "dist/src/intake.js");
await copyFile("src/tracker.js", "dist/src/tracker.js");
await copyFile("src/topology.js", "dist/src/topology.js");
await copyFile("src/ai-client.js", "dist/src/ai-client.js");

console.log("ChatGPT campaign prompt app copied to dist/");
