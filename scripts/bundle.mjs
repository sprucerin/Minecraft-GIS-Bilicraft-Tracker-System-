import {build} from "esbuild";
import {readFileSync, readdirSync, writeFileSync} from "node:fs";
import {join} from "node:path";

const result = await build({
  entryPoints: { server: "server.ts", deploy: "server/deploy.ts", "statistics-worker": "server/statisticsWorker.ts" },
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node24",
  outdir: "dist",
  outExtension: { ".js": ".cjs" },
  external: ["vite"],
  legalComments: "eof",
  minify: false,
  metafile: true
});

// Include licenses for the packages present in the backend bundle and UI.
const packages = new Set(["react","react-dom","scheduler","lucide-react","vite","ol","mediabunny","rbush","quickselect","d3-force","d3-dispatch","d3-quadtree","d3-timer"].map(name=>"node_modules/"+name));
for (const path of Object.keys(result.metafile.inputs)) {
  const match=path.replaceAll("\\","/").match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
  if (match) packages.add(match[1]);
}
const notices = [];
for (const dir of [...packages].sort()) {
  const info = JSON.parse(readFileSync(join(dir,"package.json"),"utf8"));
  const file = readdirSync(dir).find(f=>/^licen[cs]e(\.txt|\.md)?$/i.test(f));
  let content = file ? readFileSync(join(dir,file),"utf8") : String(info.license);
  if (!file && info.name==="cookie-signature") {
    content=readFileSync(join(dir,"Readme.md"),"utf8").split("## License").at(-1);
  }
  if (info.name==="vite") content=content.split("# Licenses of bundled dependencies")[0];
  notices.push(info.name+" "+info.version+"\n\n"+content.trim());
  if (content===info.license) console.warn("License identifier only", info.name);
}
writeFileSync("dist/THIRD-PARTY-NOTICES.txt", notices.join("\n\n"+"-".repeat(72)+"\n\n")+"\n");
